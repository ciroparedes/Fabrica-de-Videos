import { OFFICE_ARCHITECTURE } from './office-layout.js';
import { drawOfficePavilion, drawPavilionEntrance, drawPavilionSign } from './office-pavilion.js';
import { compareMontageDepth, queueMontageWorkbench, drawMontageShell, drawMontageCornerSign, drawMontageVestibule } from './montage-workbench.js';
/**
 * B. MOTOR VISUAL DE LA FÁBRICA (FactoryVisualEngine)
 *
 * Opera el lienzo infinito interactivo Canvas 2D High-DPI con:
 *  - Pan libre (mouse / táctil / teclado WASD y flechas)
 *  - Zoom suave centrado en cursor (0.22x .. 2.4x)
 *  - LOD adaptativo automático en 3 niveles
 *  - Selección de oficina, auto-enfoque a oficina activa, vista panorámica y seguimiento de material
 *  - Pausa visual sin detener el pipeline real ni consumir CPU en segundo plano
 */

import { ASSEMBLY_CONSOLE, DELIVERY_VIDEO_FILE, DOCK_PORTS, OFFICE_STATES, isOfficeWorking } from './catalog.js';
import { EVENT_TYPES } from './events.js';
import {
  computeLod,
  getCampusIsoBounds,
  getMontageDoorway,
  getOfficeEntrance,
  getOfficeDispatchModule,
  getAssemblyPanelBounds,
  getAssemblySiteBounds,
  getAssemblySlot,
  isoToScreen,
  isoToWorld,
  pointInOfficeWorld,
  screenToIso,
  worldToIso,
} from './iso-math.js';
import {
  drawAssemblyChassis,
  drawAssemblyFoundation,
  drawCampusFurniture,
  drawInstalledOfficeLight,
  drawOfficeEntranceLight,
  drawOfficeShellBack,
  drawOfficeShellFront,
  getTowerReceiverAperture,
} from './office-blueprints.js';
import { FactoryEntitySystem, getLocalLaunchStrength } from './entities.js';
import { AssemblyInputs } from './assembly-inputs.js';
import { drawOfficeActivity } from './office-activity.js';
import { getOfficeDetail } from './office-detail.js';
import { drawPlazaLandmarks } from './plaza-landmarks.js';
import { drawFallbackRamp, drawOfficeFasciaName, drawOfficeModule, getOfficeLighting, getOfficePresentation } from './office-module.js';
import { drawOfficeFurniture, drawPavilionDispatchModule } from './office-furniture.js';
import { drawTowerConsole } from './tower-console.js';
import { drawCapturedReceiverPacket, drawReceiverPacket, isReceiverApproach, RECEIVER_CAPTURE_SEC } from './receiver-packet.js';
import { drawCompletedOfficeParticles, drawLivePlazaConduits, drawStaticPlazaConduits, getRecommendedNextOfficeId } from './plaza-conduits.js';
import { createPlazaFloorPattern, drawPlazaFloor, drawPlazaServiceCovers } from './plaza-floor.js';

const MIN_ZOOM = 0.14;
const MAX_ZOOM = 4;
const RECEIVER_SLOTS = DOCK_PORTS.map(port => getAssemblySlot(port));
const LEFT_INLET_X = RECEIVER_SLOTS.find(slot => slot.edge === 'left').inletX;
const RIGHT_INLET_X = RECEIVER_SLOTS.find(slot => slot.edge === 'right').inletX;

function preparePlazaDetails() {
  const { minX, minY, width, height } = getCampusIsoBounds();
  const bitmap = document.createElement('canvas');
  const scale = 1.5;
  bitmap.width = Math.ceil(width * scale);
  bitmap.height = Math.ceil(height * scale);
  const ctx = bitmap.getContext('2d');
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);
  drawPlazaServiceCovers(ctx);
  drawStaticPlazaConduits(ctx);
  return { bitmap, x: minX, y: minY, width, height };
}

function renderOfficeArtwork(source, width, height, dimmed = false) {
  const bitmap = document.createElement('canvas');
  bitmap.width = width;
  bitmap.height = height;
  const ctx = bitmap.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  if (dimmed) {
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = '#070f1c75';
    ctx.fillRect(0, 0, width, height);
  }
  return bitmap;
}

function prepareOfficeArtwork(image) {
  const { naturalWidth, naturalHeight } = image;
  const normalOverview = renderOfficeArtwork(image, Math.round(naturalWidth / 3.2), Math.round(naturalHeight / 3.2));
  return {
    normal: image,
    normalOverview,
    dimmed: renderOfficeArtwork(image, naturalWidth, naturalHeight, true),
    dimmedOverview: renderOfficeArtwork(normalOverview, normalOverview.width, normalOverview.height, true),
  };
}

export class FactoryVisualEngine {
  constructor(canvas, orchestrator, {
    onSelectOffice = null, onMaterialLanded = null, onInputSignal = null, onCameraChange = null, onTick = null,
    isAssemblyDelivering = () => false,
  } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.floorPattern = createPlazaFloorPattern(this.ctx);
    this.plazaDetails = preparePlazaDetails();
    this.assemblyFoundation = new Image();
    // Recurso gráfico opcional omitido en la edición pública.
    this.assemblyChassis = new Image();
    // Recurso gráfico opcional omitido en la edición pública.
    this.officeModule = null;
    const officeModule = new Image();
    officeModule.addEventListener('load', () => { this.officeModule = prepareOfficeArtwork(officeModule); }, { once: true });
    // Recurso gráfico opcional omitido en la edición pública.
    this.orchestrator = orchestrator;
    this.onSelectOffice = onSelectOffice;
    this.onCameraChange = onCameraChange;
    this.onTick = onTick;
    this.isAssemblyDelivering = isAssemblyDelivering;
    this._towerStarted = false;

    this.inputs = new AssemblyInputs(onInputSignal);
    this.entities = new FactoryEntitySystem(orchestrator, {
      onMaterialLanded: material => {
        this.inputs.receive(material);
        onMaterialLanded?.(material);
      },
    });

    this.camera = { x: 240, y: 500, zoom: 0.68 };
    this.targetCamera = { x: 240, y: 500, zoom: 0.68 };
    this.viewW = 900;
    this.viewH = 600;
    this.dpr = 1;
    this._cameraPreset = 'panorama';
    this._cameraFocusMove = null;
    this._motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

    this.selectedOfficeId = null;
    this.hoveredOfficeId = null;
    this.followingMaterial = false;
    this.active = false;
    this._rafId = null;
    this._lastFrameMs = 0;
    this._timeSec = 0;
    this._deliveredVideoUrl = null;
    this._deliveryCelebrationStart = 0;

    this._dragging = false;
    this._dragMoved = false;
    this._dragStartX = 0;
    this._dragStartY = 0;
    this._camStartX = 0;
    this._camStartY = 0;
    this._pressedKeys = new Set();
    this._touches = new Map();
    this._pinch = null;

    this._unsubs = [];
    this._bindEvents();
    this._bindOrchestratorEvents();
    this._initResizeObserver();
  }

  _bindOrchestratorEvents() {
    const bus = this.orchestrator.eventBus;

    this._unsubs.push(
      bus.on(EVENT_TYPES.STATE_RESET, () => {
        this._towerStarted = false;
        this.entities.reset();
        this.inputs.reset();
      }),
      bus.on(EVENT_TYPES.STAGE_ACTIVATED, (evt) => {
        this._towerStarted = true;
        this.entities.dispatchCrews();
        if (evt.payload?.fromOfficeId && evt.officeId) {
          this.entities.spawnSupervisorHandoff(evt.payload.fromOfficeId, evt.officeId);
        }
      }),
      bus.on(EVENT_TYPES.ASSET_CREATED, (evt) => {
        if (evt.officeId && !this.orchestrator.completedDeliverable) {
          this.entities.spawnMaterialBurst(evt.officeId, {
            count: evt.payload?.count || 3,
            materialKind: evt.payload?.materialKind,
            targetTrack: evt.payload?.targetTrack,
            meta: evt.payload?.meta,
          });
        }
      }),
    );
  }

  get hasDeliveryPackets() {
    return this.entities.hasPendingDeliveries || this.inputs.hasTransfers;
  }

  isTowerWorking(offices) {
    const processing = offices.some(({ state }) => isOfficeWorking(state));
    if (processing) this._towerStarted = true;

    const transfers = !this._motionQuery.matches && this.hasDeliveryPackets;
    if (this.orchestrator.previewState.kind === 'final') {
      if (this._towerStarted && (transfers || this.isAssemblyDelivering())) return true;
      this._towerStarted = processing;
      return processing;
    }

    return processing || transfers || (this._towerStarted && !offices.some(({ state }) => state === OFFICE_STATES.ERROR));
  }

  _initResizeObserver() {
    const resize = () => {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      this.viewW = Math.round(rect.width);
      this.viewH = Math.round(rect.height);
      this.dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = Math.round(this.viewW * this.dpr);
      this.canvas.height = Math.round(this.viewH * this.dpr);
      if (this._cameraPreset === 'panorama') this.fitPanorama({ instant: true });
      if (this._cameraPreset === 'assembly') this.focusAssemblyDock();
      if (this._cameraPreset === 'delivery') this.focusDeliveryConsole({ instant: true });
    };
    this._resize = resize;
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(resize);
      this._ro.observe(this.canvas);
    }
    window.addEventListener('resize', resize);
    resize();
  }

  _bindEvents() {
    const pinchGeometry = () => {
      const [a, b] = this._touches.values();
      const rect = this.canvas.getBoundingClientRect();
      return { x: (a.x + b.x) / 2 - rect.left, y: (a.y + b.y) / 2 - rect.top, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    };
    this._onPointerDown = (e) => {
      if (e.pointerType === 'touch') {
        this._touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.canvas.setPointerCapture?.(e.pointerId);
        if (this._touches.size === 2) {
          this._cancelCameraFocus();
          const { x, y, distance } = pinchGeometry();
          this._pinch = { distance, zoom: this.targetCamera.zoom, anchor: screenToIso(x, y, this.targetCamera, this.viewW, this.viewH) };
          this._dragging = false;
          this._cameraPreset = null;
          this.followingMaterial = false;
          this.entities.clearFollowMaterial();
          return;
        }
      }
      if (!e.isPrimary || (e.button !== 0 && e.pointerType === 'mouse')) return;
      this._cancelCameraFocus();
      this.canvas.setAttribute('data-pointer-focus', '');
      this.canvas.focus({ preventScroll: true });
      this.canvas.setPointerCapture?.(e.pointerId);
      this._dragging = true;
      this._dragMoved = false;
      this._dragStartX = e.clientX;
      this._dragStartY = e.clientY;
      this._camStartX = this.targetCamera.x;
      this._camStartY = this.targetCamera.y;
      this.followingMaterial = false;
      this.entities.clearFollowMaterial();
      this.canvas.style.cursor = 'grabbing';
    };

    this._onPointerMove = (e) => {
      if (this.active && this._touches.has(e.pointerId)) {
        this._touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pinch) {
          if (this._touches.size < 2) return;
          const { x, y, distance } = pinchGeometry();
          const { anchor, zoom, distance: startDistance } = this._pinch;
          const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * distance / startDistance));
          this.targetCamera = { x: anchor.x - (x - this.viewW / 2) / nextZoom,
            y: anchor.y - (y - this.viewH / 2) / nextZoom, zoom: nextZoom };
          return;
        }
      }
      if (!this.active || !e.isPrimary) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this._dragging) {
        const dx = e.clientX - this._dragStartX;
        const dy = e.clientY - this._dragStartY;
        if (Math.hypot(dx, dy) <= 4 && !this._dragMoved) return;
        this._dragMoved = true;
        this._cameraPreset = null;
        this.targetCamera.x = this._camStartX - dx / this.camera.zoom;
        this.targetCamera.y = this._camStartY - dy / this.camera.zoom;
        return;
      }

      const hit = this.pickOfficeAt(sx, sy);
      this.hoveredOfficeId = hit ? hit.id : null;
      this.canvas.style.cursor = hit || this.pickMaterialAt(sx, sy) ? 'pointer' : 'grab';
    };

    this._onPointerUp = (e) => {
      this._touches.delete(e.pointerId);
      if (this._pinch) {
        if (!this._touches.size) this._pinch = null;
        return;
      }
      if (!this._dragging || !e.isPrimary) return;
      this._dragging = false;
      this.canvas.releasePointerCapture?.(e.pointerId);

      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (!this._dragMoved) {
        const material = this.pickMaterialAt(sx, sy);
        if (material && this.followMaterial(material)) return;
        const hit = this.pickOfficeAt(sx, sy);
        if (hit) this.focusOffice(hit.id);
        else this.selectOffice(null);
      }
      this.canvas.style.cursor = this.hoveredOfficeId ? 'pointer' : 'grab';
    };

    this._onPointerCancel = (e) => {
      this._touches.delete(e.pointerId);
      if (!this._touches.size) this._pinch = null;
      this._dragging = false;
      this.canvas.style.cursor = 'grab';
    };

    this._onWheel = (e) => {
      this._cancelCameraFocus();
      this._cameraPreset = null;
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const isoBefore = screenToIso(sx, sy, this.targetCamera, this.viewW, this.viewH);

      const factor = Math.exp(-e.deltaY * 0.0014);
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.targetCamera.zoom * factor));
      this.targetCamera.zoom = nextZoom;

      // Mantener fijo el punto del mundo bajo el cursor
      this.targetCamera.x = isoBefore.x - (sx - this.viewW * 0.5) / nextZoom;
      this.targetCamera.y = isoBefore.y - (sy - this.viewH * 0.5) / nextZoom;
      this.followingMaterial = false;
    };

    this._onKeyDown = (e) => {
      if (!this.active || document.activeElement !== this.canvas || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        e.preventDefault();
        this._cameraPreset = null;
        this._cancelCameraFocus();
        this._pressedKeys.add(k);
        this.followingMaterial = false;
      } else if (k === '+' || k === '=') {
        this.zoomBy(1.18);
      } else if (k === '-') {
        this.zoomBy(0.84);
      } else if (k === '0') {
        this.selectOffice(null);
        this.fitPanorama();
      }
    };

    this._onKeyUp = (e) => {
      this._pressedKeys.delete(e.key.toLowerCase());
    };

    this._onBlur = () => {
      this.canvas.removeAttribute('data-pointer-focus');
      this._pressedKeys.clear();
    };
    this.canvas.addEventListener('blur', this._onBlur);
    this.canvas.addEventListener('pointercancel', this._onPointerCancel);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
  }

  pickMaterialAt(sx, sy) {
    if (!this.entities.materials.length || this._motionQuery.matches) return null;
    const point = screenToIso(sx, sy, this.camera, this.viewW, this.viewH);
    let distance = Math.max(12, 9 / this.camera.zoom);
    let match = null;
    for (const material of this.entities.visibleMaterials()) {
      const current = Math.hypot(point.x - material.x, point.y - material.y);
      if (current < distance) {
        distance = current;
        match = material;
      }
    }
    return match;
  }

  pickOfficeAt(sx, sy) {
    const iso = screenToIso(sx, sy, this.camera, this.viewW, this.viewH);
    // Comprobar desde la oficina más cercana a cámara (mayor cx+cy) hacia atrás
    const ordered = Array.from(this.orchestrator.offices.values()).sort(
      (a, b) => b.spec.cx + b.spec.cy - (a.spec.cx + a.spec.cy),
    );
    for (const officeNode of ordered) {
      const hit = [0, 24, 48, 72, 93, 110].some(height => {
        const { gx, gy } = isoToWorld(iso.x, iso.y + height);
        return pointInOfficeWorld(gx, gy, officeNode.spec, .2);
      });
      if (hit) {
        return officeNode;
      }
    }
    return null;
  }

  selectOffice(officeId) {
    if (!officeId) this._cancelCameraFocus();
    this.selectedOfficeId = officeId || null;
    if (typeof this.onSelectOffice === 'function') {
      this.onSelectOffice(this.selectedOfficeId);
    }
  }

  zoomBy(factor) {
    this._cancelCameraFocus();
    this._cameraPreset = null;
    this.followingMaterial = false;
    this.targetCamera.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.targetCamera.zoom * factor));
  }

  fitPanorama({ instant = false } = {}) {
    this._cameraFocusMove = null;
    this._cameraPreset = 'panorama';
    this.followingMaterial = false;
    this.entities.clearFollowMaterial();
    const bounds = getCampusIsoBounds(this.orchestrator.catalog);
    const padW = Math.max(120, this.viewW - 42);
    const topPad = 18;
    const bottomPad = this.viewW < 590 ? 117 : 66;
    const padH = Math.max(140, this.viewH - topPad - bottomPad);
    const z = Math.max(MIN_ZOOM, Math.min(1.18, Math.min(padW / bounds.width, padH / bounds.height)));
    this.targetCamera = { x: bounds.centerX, y: bounds.centerY + (bottomPad - topPad) / (2 * z), zoom: z };
    if (instant) {
      this.camera = { ...this.targetCamera };
    }
  }

  focusOffice(officeId, { zoom } = {}) {
    const node = this.orchestrator.offices.get(officeId);
    if (!node) return false;
    this._cameraPreset = null;
    this.followingMaterial = false;
    this.entities.clearFollowMaterial();
    const inspect = zoom === undefined && officeId === this.selectedOfficeId;
    const desiredZoom = zoom ?? (inspect ? 3.25 : 2.1);
    const width = inspect ? 270 : 326;
    const height = inspect ? 202 : 265;
    const fitZoom = Math.max(MIN_ZOOM, Math.min(
      MAX_ZOOM, desiredZoom, (this.viewW - 36) / width, (this.viewH - 104) / height,
    ));
    const center = worldToIso(node.spec.cx, node.spec.cy, 35);
    this._moveCameraTo({ ...center, zoom: fitZoom });
    this.selectOffice(officeId);
    return true;
  }

  _moveCameraTo(target, instant = false) {
    this.targetCamera = target;
    const start = this.camera;
    const offsetX = (start.x - target.x) * start.zoom;
    const offsetY = (start.y - target.y) * start.zoom;
    const scale = Math.log(target.zoom / start.zoom);
    const travel = Math.hypot(offsetX, offsetY) / Math.max(this.viewW, this.viewH);
    this._cameraFocusMove = instant || this._motionQuery.matches ? null : {
      offsetX, offsetY, startZoom: start.zoom, scale,
      duration: Math.min(1.14, .62 + .23 * travel + .16 * Math.abs(scale)),
      elapsed: 0,
    };
    if (!this._cameraFocusMove) Object.assign(this.camera, target);
  }

  _cancelCameraFocus() {
    if (!this._cameraFocusMove) return;
    this._cameraFocusMove = null;
    this.targetCamera = { ...this.camera };
  }

  focusActiveOffice() {
    const summary = this.orchestrator.getSummary();
    if (summary.activeOfficeIds.length > 0) {
      return this.focusOffice(summary.activeOfficeIds[0], { zoom: 1.45 });
    }
    if (!this._motionQuery.matches) {
      const [sender] = this.entities.pendingDeliveryOfficeIds();
      if (sender) return this.focusOffice(sender, { zoom: 1.45 });
    }
    // Si todo está completado o en espera, enfocar la última completada o la primera
    const list = Array.from(this.orchestrator.offices.values());
    const lastDone = [...list].reverse().find((o) => o.state === OFFICE_STATES.COMPLETED);
    if (lastDone) return this.focusOffice(lastDone.id, { zoom: 1.32 });
    if (list[0]) return this.focusOffice(list[0].id, { zoom: 1.32 });
    return false;
  }

  focusAssemblyDock() {
    this._cameraPreset = 'assembly';
    this.followingMaterial = false;
    this.entities.clearFollowMaterial();
    this.selectOffice(null);
    const { x, y, width, height } = getAssemblySiteBounds();
    const compact = this.viewW < 590;
    const clearance = compact ? 180 : 110;
    const zoom = Math.max(MIN_ZOOM, Math.min(
      1.3,
      (this.viewW - 44) / width,
      (this.viewH - clearance) / height,
    ));
    this.targetCamera = {
      x: x + width / 2,
      y: y + height * .5 + 8,
      zoom,
    };
  }

  get isDeliveryFocused() {
    return this._cameraPreset === 'delivery' && !this._cameraFocusMove;
  }

  focusDeliveryConsole({ instant = false } = {}) {
    this._cameraPreset = 'delivery';
    this.followingMaterial = false;
    this.entities.clearFollowMaterial();
    this.selectOffice(null);
    const { x, y } = ASSEMBLY_CONSOLE;
    const { offsetY, height } = DELIVERY_VIDEO_FILE;
    const zoom = Math.max(MIN_ZOOM, Math.min(2.8, (this.viewW - 32) / 222, (this.viewH - 64) / 137));
    this._moveCameraTo({ x, y: y + (offsetY + height / 2) * .62, zoom }, instant);
  }

  toggleFollowMaterial() {
    if (this.followingMaterial) {
      this.followingMaterial = false;
      this.entities.clearFollowMaterial();
      return false;
    }
    const material = this.entities.pickMaterialToFollow();
    return material ? this.followMaterial(material) : false;
  }

  followMaterial(material) {
    if (this._motionQuery.matches) return false;
    this.entities.followMaterial(material);
    this._cameraPreset = null;
    this.selectOffice(null);
    this.followingMaterial = true;
    this.targetCamera.zoom = Math.max(1.25, Math.min(1.65, this.targetCamera.zoom));
    return true;
  }

  setActive(active) {
    const next = Boolean(active);
    if (this.active === next) return;
    this.active = next;
    if (next) {
      this._resize?.();
      this._lastFrameMs = performance.now();
      this._scheduleLoop();
    } else {
      this._pressedKeys.clear();
      if (this._rafId !== null) cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  _scheduleLoop() {
    if (!this.active) return;
    this._rafId = requestAnimationFrame((now) => {
      this._rafId = null;
      if (!this.active) return;
      const rawDt = (now - this._lastFrameMs) / 1000;
      this._lastFrameMs = now;
      const dt = Math.max(0, Math.min(0.06, rawDt));

      this._step(dt);
      this._render();
      this._scheduleLoop();
    });
  }

  _step(dt) {
    // Teclado pan continuo
    if (this._pressedKeys.size > 0) {
      const panSpeed = 480 / this.camera.zoom;
      if (this._pressedKeys.has('w') || this._pressedKeys.has('arrowup')) this.targetCamera.y -= panSpeed * dt;
      if (this._pressedKeys.has('s') || this._pressedKeys.has('arrowdown')) this.targetCamera.y += panSpeed * dt;
      if (this._pressedKeys.has('a') || this._pressedKeys.has('arrowleft')) this.targetCamera.x -= panSpeed * dt;
      if (this._pressedKeys.has('d') || this._pressedKeys.has('arrowright')) this.targetCamera.x += panSpeed * dt;
    }

    // Seguimiento de material en vuelo
    if (this.followingMaterial && this._motionQuery.matches) this.followingMaterial = false;
    if (this.followingMaterial) {
      const mat = this.entities.pickMaterialToFollow();
      if (mat) {
        this.targetCamera.x = mat.x;
        this.targetCamera.y = mat.y;
      } else {
        this.followingMaterial = false;
      }
    }

    this._advanceCamera(dt);

    if (!this.orchestrator.visualPaused) {
      if (!this._motionQuery.matches) this._timeSec += dt;
      this.inputs.step(dt);
      if (typeof this.onTick === 'function') {
        this.onTick(dt);
      }
      this.entities.update(dt);
    }

    if (typeof this.onCameraChange === 'function') {
      const panel = getAssemblyPanelBounds();
      const corner = isoToScreen(panel.x, panel.y, this.camera, this.viewW, this.viewH);
      const zoom = this.camera.zoom;
      let selectedAnchor = null;
      if (this.selectedOfficeId) {
        const selectedNode = this.orchestrator.offices.get(this.selectedOfficeId);
        if (selectedNode) {
          const eastIso = worldToIso(
            selectedNode.spec.cx + selectedNode.spec.gw * 0.56,
            selectedNode.spec.cy - selectedNode.spec.gh * 0.44,
            18,
          );
          const westIso = worldToIso(
            selectedNode.spec.cx - selectedNode.spec.gw * 0.56,
            selectedNode.spec.cy + selectedNode.spec.gh * 0.44,
            18,
          );
          const eastPt = isoToScreen(eastIso.x, eastIso.y, this.camera, this.viewW, this.viewH);
          const westPt = isoToScreen(westIso.x, westIso.y, this.camera, this.viewW, this.viewH);
          selectedAnchor = {
            officeId: selectedNode.id,
            x: eastPt.x,
            y: eastPt.y,
            westX: westPt.x,
            westY: westPt.y,
            viewW: this.viewW,
            viewH: this.viewH,
            visible: eastPt.x > -180 && westPt.x < this.viewW + 180 &&
              Math.min(eastPt.y, westPt.y) < this.viewH + 140 &&
              Math.max(eastPt.y, westPt.y) > -140,
          };
        }
      }
      this.onCameraChange({
        zoom,
        followingMaterial: this.followingMaterial,
        liveMaterials: this.entities.visibleMaterials().length,
        selectedAnchor,
        delivery: this.orchestrator.previewState.kind === 'final'
          ? isoToScreen(ASSEMBLY_CONSOLE.x, ASSEMBLY_CONSOLE.y, this.camera, this.viewW, this.viewH)
          : null,
        assembly: {
          ...corner,
          visible: corner.x < this.viewW && corner.y < this.viewH &&
            corner.x + panel.width * zoom > 0 && corner.y + panel.height * zoom > 0,
        },
      });
    }
  }

  _advanceCamera(dt) {
    const move = this._cameraFocusMove;
    const target = this.targetCamera;
    const reducedMotion = this._motionQuery.matches;
    if (move && !reducedMotion) {
      move.elapsed += dt;
      const t = Math.min(1, move.elapsed / move.duration);
      // El punto de enfoque se desliza en pantalla mientras cambia la escala.
      // La curva tiene velocidad y aceleración nulas al inicio y al final.
      const progress = t ** 3 * (10 + t * (6 * t - 15));
      const zoom = move.startZoom * Math.exp(move.scale * progress);
      this.camera.x = target.x + (move.offsetX / zoom) * (1 - progress);
      this.camera.y = target.y + (move.offsetY / zoom) * (1 - progress);
      this.camera.zoom = zoom;
      if (t < 1) return;
    }

    if (move) {
      this._cameraFocusMove = null;
      Object.assign(this.camera, target);
      return;
    }

    const smooth = reducedMotion ? 1 : 1 - Math.exp(-10 * dt);
    this.camera.x += (target.x - this.camera.x) * smooth;
    this.camera.y += (target.y - this.camera.y) * smooth;
    this.camera.zoom += (target.zoom - this.camera.zoom) * smooth;
  }

  _drawWirelessAirspace(ctx, lod, detail, isVisible) {
    const halfWidth = this.viewW / (2 * this.camera.zoom);
    const halfHeight = this.viewH / (2 * this.camera.zoom);
    const left = this.camera.x - halfWidth;
    const right = this.camera.x + halfWidth;
    const top = this.camera.y - halfHeight;
    if (left >= LEFT_INLET_X && right <= RIGHT_INLET_X) return;

    ctx.save();
    ctx.beginPath();
    // Each bank's exterior airspace ends at its own receiver face.
    if (left < LEFT_INLET_X) ctx.rect(left, top, Math.min(right, LEFT_INLET_X) - left, 2 * halfHeight);
    if (right > RIGHT_INLET_X) {
      const edge = Math.max(left, RIGHT_INLET_X);
      ctx.rect(edge, top, right - edge, 2 * halfHeight);
    }
    ctx.clip();
    this.entities.drawFlyingMaterials(ctx, lod, this._timeSec, { officeId: this.selectedOfficeId, detail, isVisible });
    ctx.restore();
  }

  _drawReceiverCaptures(ctx, visiblePackets, { slots, approaching }) {
    const aligned = new Map(visiblePackets.filter(isReceiverApproach).map(packet => [packet.officeId, packet]));
    for (const slot of RECEIVER_SLOTS) {
      const transfers = slots.get(slot.officeId) || [];
      const capture = transfers.findLast(transfer => transfer.age < RECEIVER_CAPTURE_SEC && transfer.material.visible);
      const incoming = aligned.get(slot.officeId);
      if (!capture && !incoming) continue;

      const aperture = getTowerReceiverAperture(slot, { transfers, approach: approaching.get(slot.officeId) ?? 0 });
      ctx.save();
      ctx.beginPath();
      // La silueta del paquete ocupa el aire y su abertura, dentro del mismo recorte.
      const left = slot.edge === 'left';
      ctx.rect(left ? slot.inletX - 46 : slot.inletX, slot.y - 24, 46, 48);
      const points = left ? aperture : aperture.toReversed();
      ctx.moveTo(points[0].x, points[0].y);
      for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.closePath();
      ctx.clip();
      if (incoming) drawReceiverPacket(ctx, incoming, { x: incoming.x, y: incoming.y });
      if (capture) drawCapturedReceiverPacket(ctx, slot, capture);
      ctx.restore();
    }
  }

  _render() {
    const ctx = this.ctx;
    if (!ctx) return;

    const lod = computeLod(this.camera.zoom);
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 1. Pavimento continuo
    drawPlazaFloor(ctx, this.floorPattern, this.camera, this.viewW, this.viewH);

    // Transformación de cámara mundial
    ctx.save();
    ctx.translate(this.viewW * 0.5, this.viewH * 0.5);
    ctx.scale(this.camera.zoom, this.camera.zoom);
    ctx.translate(-this.camera.x, -this.camera.y);

    const offices = Array.from(this.orchestrator.offices.values());
    const completedIds = new Set(
      offices.filter((o) => o.state === OFFICE_STATES.COMPLETED).map((o) => o.id),
    );

    const reducedMotion = this._motionQuery.matches;
    const departingIds = reducedMotion ? new Set() : this.entities.localDispatchOfficeIds();
    const presentedOffices = offices.map(node => getOfficePresentation(node, departingIds.has(node.id)));
    const recommendedNextId = getRecommendedNextOfficeId(this.orchestrator);
    const { bitmap, x, y, width, height } = this.plazaDetails;
    ctx.drawImage(bitmap, x, y, width, height);
    drawLivePlazaConduits(ctx, presentedOffices, {
      timeSec: this._timeSec,
      motion: !reducedMotion,
      recommendedNextId,
      selectedOfficeId: this.selectedOfficeId,
      hoveredOfficeId: this.hoveredOfficeId,
    });
    const halfWidth = this.viewW / this.camera.zoom * .5;
    const halfHeight = this.viewH / this.camera.zoom * .5;
    const isVisible = (x, y, radius) => Math.abs(x - this.camera.x) <= halfWidth + radius &&
      Math.abs(y - this.camera.y) <= halfHeight + radius;
    if (!reducedMotion) this.entities.drawFlyingShadows(ctx, isVisible);
    drawPlazaLandmarks(ctx, this._timeSec, !reducedMotion, isVisible);
    drawCampusFurniture(ctx, isVisible);
    this.entities.drawRestingRobots(ctx, lod, this._timeSec, !reducedMotion, isVisible);
    // 3. Oficinas ordenadas por profundidad isométrica (painter's algorithm)
    const sortedOffices = presentedOffices.sort(
      (a, b) => a.spec.cx + a.spec.cy - (b.spec.cx + b.spec.cy),
    );

    const visibleOffices = sortedOffices.map(node => {
      const detail = getOfficeDetail(node.spec, this.camera.zoom);
      const center = worldToIso(node.spec.cx, node.spec.cy);
      const screen = isoToScreen(center.x, center.y, this.camera, this.viewW, this.viewH);
      const margin = detail.width * .84;
      return { node, detail, visible: screen.x + margin > 0 && screen.x - margin < this.viewW &&
        screen.y + margin > 0 && screen.y - margin < this.viewH };
    }).filter(item => item.visible);

    const launching = new Map();
    const approaching = new Map();
    const visiblePackets = reducedMotion ? [] : this.entities.visibleMaterials();
    for (const material of visiblePackets) {
      const strength = getLocalLaunchStrength(material);
      if (strength > 0) {
        launching.set(material.officeId, Math.max(launching.get(material.officeId) ?? 0, strength));
      } else if (material.t > .86) {
        const inlet = material.points.at(-1);
        const proximity = 1 - Math.hypot(material.x - inlet.x, material.y - inlet.y) / 44;
        if (proximity > 0) approaching.set(material.officeId, Math.max(approaching.get(material.officeId) ?? 0, proximity));
      }
    }
    const hasShell = Boolean(this.officeModule);
    const towerDeliveries = reducedMotion ? new Set() : this.entities.pendingDeliveryOfficeIds();

    for (const { node: officeNode, detail } of visibleOffices) {
      const pavilion = Boolean(OFFICE_ARCHITECTURE[officeNode.id]);
      const isSelected = officeNode.id === this.selectedOfficeId;
      const isHovered = officeNode.id === this.hoveredOfficeId;
      // Una oficina es una región del mismo canvas, por eso el detalle se cierra aquí.
      let montageWork = null;
      if (officeNode.id === 'montage_edit') {
        montageWork = this.entities.montageVisualWork(officeNode, isSelected ? detail.activity : 0,
          this._timeSec, !reducedMotion);
      }
      const approach = this.entities.officeDoorOpening(officeNode.spec, !reducedMotion);
      const lighting = getOfficeLighting(officeNode.state);
      const isNextOffice = officeNode.id === recommendedNextId;
      drawOfficeEntranceLight(ctx, officeNode.spec, lighting.working, approach, {
        isNext: isNextOffice,
        completed: Boolean(lighting.completed),
        timeSec: this._timeSec,
        motion: !reducedMotion,
      });
      if (montageWork) {
        drawMontageShell(ctx, officeNode.spec, lighting, reducedMotion ? Infinity : this.entities.montageElapsed(this.entities.crewFor(officeNode.spec)));
      } else if (pavilion) {
        drawOfficePavilion(ctx, officeNode, lighting);
      } else if (hasShell) {
        drawOfficeModule(ctx, officeNode, this.officeModule, {
          approach, panoramic: this.camera.zoom < .95,
          timeSec: this._timeSec, motion: !reducedMotion, lighting,
        });
      } else {
        ctx.save();
        ctx.globalAlpha *= lighting.interior;
        drawOfficeShellBack(ctx, officeNode, { selected: isSelected, hovered: isHovered, lod, timeSec: this._timeSec, equipment: false });
        drawFallbackRamp(ctx, officeNode.spec, approach);
        ctx.restore();
      }
      if (lighting.working) drawInstalledOfficeLight(ctx, officeNode.spec, launching.get(officeNode.id));
      ctx.save();
      if (!montageWork && !pavilion) ctx.globalAlpha *= lighting.interior;
      const drawActivity = () => drawOfficeActivity(ctx, officeNode, {
        timeSec: this._timeSec, detail: detail.activity, fine: detail.fine, motion: !reducedMotion,
        preview: this.orchestrator.previewState, timeline: this.orchestrator.timeline,
        scenes: this.orchestrator.projectMeta.scenes, montageWork,
      });
      if (montageWork) {
        drawActivity();
        const { y, opening, end } = getMontageDoorway(officeNode.spec);
        const drawables = [{
          depth: worldToIso(end, y).y,
          box: { x: opening - .14, y: y - .19, w: end - opening + .28, d: .38 },
          draw: () => drawMontageVestibule(ctx, officeNode.spec, lighting.working, {
            state: officeNode.state,
            completed: Boolean(lighting.completed),
            isNext: isNextOffice,
            timeSec: this._timeSec,
            motion: !reducedMotion,
          }),
        }];
        const packet = reducedMotion ? null : this.entities.preparingPacket(officeNode.id);
        queueMontageWorkbench(ctx, montageWork, drawables, {
          preparation: packet?.progress ?? 0,
          drawPacket: packet && (() => this.entities.drawPreparingPacket(ctx, packet, this._timeSec)),
          launch: launching.get(officeNode.id) ?? 0,
        });
        this.entities.drawOfficeCharacters(ctx, officeNode, lod, this._timeSec, !reducedMotion, detail, false, montageWork, drawables);
        drawables.sort(compareMontageDepth);
        for (const { draw } of drawables) draw();
      } else if (pavilion) {
        drawActivity();
        const door = getOfficeEntrance(officeNode.spec).door;
        const drawables = [{
          depth: worldToIso(door.gx + .66, door.gy).y,
          box: { x: door.gx - .66, y: door.gy - .20, w: 1.32, d: .31 },
          draw: () => drawPavilionEntrance(ctx, officeNode, lighting, {
            isNext: isNextOffice,
            timeSec: this._timeSec,
            motion: !reducedMotion,
          }),
        }];
        const crew = this.entities.crewFor(officeNode.spec);
        const getOperation = () => lighting.working && !reducedMotion ? this.entities.pavilionMaterial(crew, this.entities.operationTime) : null;
        drawOfficeFurniture(ctx, officeNode, {
          timeSec: this._timeSec, detail, motion: !reducedMotion, drawables, getOperation,
          receiving: launching.get(officeNode.id) ?? 0,
        });
        this.entities.drawOfficeCharacters(ctx, officeNode, lod, this._timeSec, !reducedMotion, detail, false, null, drawables);
        const packet = reducedMotion ? null : this.entities.preparingPacket(officeNode.id);
        const prepared = packet?.progress ?? 0;
        const dispatchBox = getOfficeDispatchModule(officeNode.spec);
        const dispatchDepth = worldToIso(dispatchBox.x + dispatchBox.w, dispatchBox.y + dispatchBox.d).y;
        drawables.push({ box: dispatchBox, depth: dispatchDepth,
          draw: () => drawPavilionDispatchModule(ctx, officeNode.spec, lighting.working, prepared, launching.get(officeNode.id) ?? 0) });

        if (packet) drawables.push({ depth: dispatchDepth + .2,
          draw: () => this.entities.drawPreparingPacket(ctx, packet, this._timeSec) });
        const material = getOperation();
        if (material && material.owner == null && (material.place !== 'emitter' || (!launching.has(officeNode.id) && prepared === 0))) {
          const table = worldToIso(officeNode.spec.cx, officeNode.spec.cy);
          drawables.push({ depth: material.place === 'emitter' ? dispatchDepth + .2 : table.y + 16.5, draw: () => this.entities.drawPavilionMaterial(ctx, material, this._timeSec) });
        }
        drawables.sort(compareMontageDepth);
        for (const { draw } of drawables) draw();
      } else {
        drawOfficeFurniture(ctx, officeNode, {
          timeSec: this._timeSec, detail, motion: !reducedMotion,
          receiving: launching.get(officeNode.id) ?? 0,
          beforeEmitter: () => this.entities.drawOfficeCharacters(ctx, officeNode, lod, this._timeSec, !reducedMotion, detail, true),
        });
        drawActivity();
        this.entities.drawOfficeCharacters(ctx, officeNode, lod, this._timeSec, !reducedMotion, detail, false);
      }
      if (!hasShell && !montageWork && !pavilion) drawOfficeShellFront(ctx, officeNode, { timeSec: this._timeSec });
      ctx.restore();
      if (montageWork) {
        drawMontageCornerSign(ctx, officeNode.spec, lighting.working, {
          state: officeNode.state,
          isNext: officeNode.id === recommendedNextId,
          timeSec: this._timeSec,
          motion: !reducedMotion,
          zoom: this.camera.zoom,
        });
      }
      if (pavilion) {
        drawPavilionSign(ctx, officeNode, lighting, this._timeSec, !reducedMotion, {
          isNext: isNextOffice,
          zoom: this.camera.zoom,
        });
      } else {
        drawOfficeFasciaName(ctx, officeNode, hasShell && !montageWork, { selected: isSelected, hovered: isHovered, lighting });
      }
      if (lighting.completed) {
        drawCompletedOfficeParticles(ctx, officeNode, {
          timeSec: this._timeSec,
          motion: !reducedMotion,
        });
      }
    }
    this.entities.drawPlazaCrews(ctx, offices, lod, this._timeSec, !reducedMotion);

    if (!reducedMotion) {
      this.entities.drawWalkingSupervisors(ctx, lod, this._timeSec);
      const selected = visibleOffices.find(({ node }) => node.id === this.selectedOfficeId);
      const detail = selected?.detail.activity ?? Math.max(0, ...visibleOffices.map(({ detail }) => detail.fine));
      this._drawWirelessAirspace(ctx, lod, detail, isVisible);
    }

    const towerWorking = this.isTowerWorking(offices);
    const towerState = {
      slots: this.inputs.slots,
      approaching,
      completedIds: new Set([...completedIds].filter(officeId => !towerDeliveries.has(officeId))),
      finished: this.orchestrator.previewState.kind === 'final' && !towerWorking,
      motion: !reducedMotion,
    };
    if (this.assemblyFoundation.complete && this.assemblyFoundation.naturalWidth > 0) {
      drawAssemblyFoundation(ctx, this.assemblyFoundation);
    }
    drawAssemblyChassis(ctx, this.assemblyChassis, towerState);
    if (!reducedMotion) this._drawReceiverCaptures(ctx, visiblePackets, towerState);
    const videoUrl = towerState.finished ? this.orchestrator.previewState.videoUrl || null : null;
    if (videoUrl !== this._deliveredVideoUrl) {
      this._deliveredVideoUrl = videoUrl;
      this._deliveryCelebrationStart = this._timeSec;
    }
    const deliveryAge = videoUrl && !reducedMotion ? this._timeSec - this._deliveryCelebrationStart : null;
    if (isVisible(ASSEMBLY_CONSOLE.x, ASSEMBLY_CONSOLE.y - 30, 185)) {
      drawTowerConsole(ctx, {
        working: towerWorking,
        timeSec: this._timeSec,
        motion: !reducedMotion,
        receiving: this.inputs.hasTransfers,
        ready: Boolean(videoUrl),
        deliveryAge,
      });
      this.entities.drawControlOperators(ctx, lod, {
        working: towerWorking,
        timeSec: this._timeSec,
        motion: !reducedMotion,
        deliveryAge,
      });
    }

    ctx.restore();
    ctx.restore();
  }

  destroy() {
    this.setActive(false);
    for (const unsub of this._unsubs) unsub();
    this._ro?.disconnect();
    window.removeEventListener('resize', this._resize);
    this.canvas.removeEventListener('blur', this._onBlur);
    this.canvas.removeEventListener('pointercancel', this._onPointerCancel);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
  }
}
