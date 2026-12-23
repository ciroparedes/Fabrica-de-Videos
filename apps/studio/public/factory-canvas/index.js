/**
 * Punto de entrada del Lienzo Infinito Isométrico (Fábrica Autónoma de Videos).
 *
 * Ensambla los tres motores conceptuales:
 *  - A. OrchestratorEngine (orchestrator.js)
 *  - B. FactoryVisualEngine (factory-renderer.js)
 *  - C. AssemblyPanelEngine (assembly-panel.js)
 *
 * Registra window.FabricaFactoryCanvas para integrarse sin modificar el modo
 * script clásico de app.js (preservando compatibilidad con vm.runInContext).
 */

import { OrchestratorEngine } from './orchestrator.js';
import { LivePipelineAdapter } from './live-adapter.js';
import { FactoryVisualEngine } from './factory-renderer.js';
import { AssemblyPanelEngine } from './assembly-panel.js';
import { ASSEMBLY_DOCK, DELIVERY_VIDEO_FILE } from './catalog.js';

function mountFactoryCanvas() {
  const root = document.getElementById('factory-canvas-workspace');
  const canvas = document.getElementById('factory-iso-canvas');
  if (!root || !canvas) return null;

  const orchestrator = new OrchestratorEngine();
  const liveAdapter = new LivePipelineAdapter(orchestrator);

  let onNavigateToBentoStageCb = null;
  let onRetryRealActionCb = null;

  // Referencias de controles flotantes
  const pauseVisBtn = root.querySelector('#fc-pause-visual-btn');
  const panoramaBtn = root.querySelector('#fc-cam-panorama-btn');
  const focusActiveBtn = root.querySelector('#fc-cam-active-btn');
  const followMatBtn = root.querySelector('#fc-cam-follow-btn');
  const zoomInBtn = root.querySelector('#fc-cam-zoom-in-btn');
  const zoomOutBtn = root.querySelector('#fc-cam-zoom-out-btn');
  const camHudLabel = root.querySelector('#fc-cam-hud-label');
  const officeSelect = root.querySelector('#fc-office-select');
  const focusAssemblyBtn = root.querySelector('#fc-expand-assembly-btn');
  const dockPanel = root.querySelector('#fc-preview-stage');
  const deliveryVideoFile = root.querySelector('#fc-delivery-video-file');
  const deliveryFileActivate = root.querySelector('#fc-delivery-file-activate');
  const deliveryFileDownload = root.querySelector('#fc-delivery-file-download');
  dockPanel.style.width = `${ASSEMBLY_DOCK.width}px`;
  deliveryVideoFile.style.width = `${DELIVERY_VIDEO_FILE.width}px`;
  const menu = root.querySelector('#fc-canvas-menu');
  const menuTrigger = menu.querySelector('summary');
  const legendDisclosure = root.querySelector('#fc-legend-disclosure');
  const toolbar = root.querySelector('#fc-canvas-tools');
  const worldSurface = root.querySelector('.fc-world-surface');
  const officePopover = root.querySelector('#fc-office-popover');
  const officePopHandle = root.querySelector('#fc-office-pop-handle');
  const officePopDockBtn = root.querySelector('#fc-office-pop-dock-btn');

  // Panel de estación acoplable abajo (por defecto) o desacoplable y arrastrable
  const OFFICE_PANEL_STORAGE_KEY = 'fabrica_office_panel_mode';
  let officePanelMode = 'docked';
  try {
    const saved = window.localStorage?.getItem(OFFICE_PANEL_STORAGE_KEY);
    if (saved === 'floating' || saved === 'docked') officePanelMode = saved;
  } catch { /* sin storage */ }
  let floatingPos = null;
  let dragState = null;

  function applyFloatingPosition(x, y) {
    if (!officePopover || !worldSurface) return;
    const pad = 14;
    const maxW = worldSurface.clientWidth || window.innerWidth;
    const maxH = worldSurface.clientHeight || window.innerHeight;
    const cardW = officePopover.offsetWidth || 266;
    const cardH = officePopover.offsetHeight || 160;
    const clampedX = Math.max(pad, Math.min(maxW - cardW - pad, x));
    const clampedY = Math.max(pad, Math.min(maxH - cardH - pad, y));
    floatingPos = { x: clampedX, y: clampedY };
    officePopover.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0)`;
  }

  function syncOfficePanelLayout(nextMode = officePanelMode) {
    officePanelMode = nextMode === 'floating' ? 'floating' : 'docked';
    try { window.localStorage?.setItem(OFFICE_PANEL_STORAGE_KEY, officePanelMode); } catch { /* noop */ }
    if (!officePopover) return;
    officePopover.dataset.layout = officePanelMode;
    if (officePopDockBtn) {
      const label = officePanelMode === 'docked' ? 'Desacoplar tarjeta' : 'Acoplar abajo';
      officePopDockBtn.setAttribute('aria-label', label);
      officePopDockBtn.title = label;
    }
    if (officePanelMode === 'docked') {
      officePopover.style.transform = '';
    } else {
      const maxW = worldSurface?.clientWidth || window.innerWidth;
      const cardW = officePopover.offsetWidth || 266;
      const target = floatingPos || { x: maxW - cardW - 16, y: 16 };
      applyFloatingPosition(target.x, target.y);
    }
  }

  officePopDockBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    syncOfficePanelLayout(officePanelMode === 'docked' ? 'floating' : 'docked');
  });

  officePopHandle?.addEventListener('pointerdown', (event) => {
    if (officePanelMode !== 'floating' || !officePopover || event.target.closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    const maxW = worldSurface?.clientWidth || window.innerWidth;
    const startPos = floatingPos || { x: maxW - (officePopover.offsetWidth || 266) - 16, y: 16 };
    dragState = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: startPos.x,
      originY: startPos.y,
    };
    officePopover.classList.add('is-dragging');
    officePopHandle.setPointerCapture?.(event.pointerId);
  });

  officePopHandle?.addEventListener('pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    applyFloatingPosition(
      dragState.originX + (event.clientX - dragState.startClientX),
      dragState.originY + (event.clientY - dragState.startClientY),
    );
  });

  const endOfficePopoverDrag = (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    dragState = null;
    officePopover?.classList.remove('is-dragging');
    officePopHandle?.releasePointerCapture?.(event.pointerId);
  };
  officePopHandle?.addEventListener('pointerup', endOfficePopoverDrag);
  officePopHandle?.addEventListener('pointercancel', endOfficePopoverDrag);

  window.addEventListener('resize', () => {
    if (officePanelMode === 'floating' && floatingPos && officePopover && !officePopover.hidden) {
      applyFloatingPosition(floatingPos.x, floatingPos.y);
    }
  });
  syncOfficePanelLayout(officePanelMode);

  if (!('focusGroup' in HTMLElement.prototype)) {
    const tools = [...toolbar.querySelectorAll('button')];
    const setStop = target => tools.forEach(button => { button.tabIndex = button === target ? 0 : -1; });
    setStop(tools[0]);
    toolbar.addEventListener('focusin', event => {
      if (tools.includes(event.target)) setStop(event.target);
    });
    toolbar.addEventListener('keydown', event => {
      const index = tools.indexOf(event.target);
      const rtl = getComputedStyle(toolbar).direction === 'rtl';
      const move = event.key === 'ArrowRight' ? (rtl ? -1 : 1) : event.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tools.length - 1
        : move ? (index + tools.length + move) % tools.length : null;
      if (index < 0 || next === null) return;
      event.preventDefault();
      tools[next].focus();
    });
  }

  function closeMenu(restoreFocus = false) {
    if (legendDisclosure?.open) legendDisclosure.open = false;
    if (!menu.open) return;
    menu.open = false;
    if (restoreFocus) menuTrigger.focus();
  }

  menu.addEventListener('toggle', () => {
    if (!menu.open) return;
    if (legendDisclosure?.open) legendDisclosure.open = false;
  });
  legendDisclosure?.addEventListener('toggle', () => {
    if (legendDisclosure.open && menu.open) menu.open = false;
  });
  document.addEventListener('pointerdown', event => {
    if (root.hidden) return;
    if (menu.open && !menu.contains(event.target)) menu.open = false;
    if (legendDisclosure?.open && !legendDisclosure.contains(event.target)) legendDisclosure.open = false;
    if (deliveryInspectionRequested && !deliveryVideoFile.contains(event.target)) {
      closeDeliveryInspection();
    }
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMenu(true);
  });
  legendDisclosure?.addEventListener('keydown', event => {
    if (event.key === 'Escape' && legendDisclosure.open) {
      legendDisclosure.open = false;
      legendDisclosure.querySelector('summary')?.focus();
    }
  });

  let renderer = null;
  let lastAssemblyTransform = null;
  let lastFileTransform = null;
  let deliveryInspectionRequested = false;

  function setDeliveryFileInspected(inspected) {
    if (deliveryFileDownload.hidden === !inspected) return;
    if (!inspected && document.activeElement === deliveryFileDownload && !deliveryVideoFile.hidden) {
      deliveryFileActivate.focus({ preventScroll: true });
    }
    deliveryFileDownload.hidden = !inspected;
    deliveryVideoFile.toggleAttribute('data-inspected', inspected);
    const label = inspected ? 'Reproducir archivo de video' : 'Acercar archivo de video';
    deliveryFileActivate.setAttribute('aria-label', label);
    deliveryFileActivate.title = label;
  }

  function closeDeliveryInspection() {
    deliveryInspectionRequested = false;
    setDeliveryFileInspected(false);
  }

  function positionDelivery(delivery, zoom, viewWidth, viewHeight) {
    const videoUrl = orchestrator.previewState.videoUrl;
    if (!delivery || !videoUrl || assembly.isDeliveringVideo) {
      deliveryVideoFile.hidden = true;
      closeDeliveryInspection();
      return;
    }

    const { offsetX, offsetY, width, height } = DELIVERY_VIDEO_FILE;
    const x = delivery.x + offsetX * zoom;
    const y = delivery.y + offsetY * zoom;
    const visible = x < viewWidth && x + width * zoom > 0 && y < viewHeight && y + height * zoom > 0;
    deliveryVideoFile.hidden = !visible;
    if (!visible) {
      closeDeliveryInspection();
      return;
    }

    const fileTransform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${zoom.toFixed(6)})`;
    if (lastFileTransform !== fileTransform) {
      deliveryVideoFile.style.transform = fileTransform;
      lastFileTransform = fileTransform;
    }
    const inspected = deliveryInspectionRequested && renderer.isDeliveryFocused;
    if (inspected && deliveryFileDownload.getAttribute('href') !== videoUrl) {
      deliveryFileDownload.setAttribute('href', videoUrl);
    }
    setDeliveryFileInspected(inspected);
  }

  const assembly = new AssemblyPanelEngine(root, orchestrator, {
    hasDeliveryPackets: () => Boolean(renderer?.hasDeliveryPackets),
    hasOfficeDelivery: (officeId) => Boolean(renderer?.entities.localDispatchOfficeIds().has(officeId)),
    onFocusOffice: (officeId) => {
      if (officeId) renderer?.focusOffice(officeId);
    },
    onCloseOfficePopover: () => {
      renderer?.selectOffice(null);
    },
    onOpenBentoStage: (stageKey) => {
      closeMenu(true);
      if (typeof onNavigateToBentoStageCb === 'function') {
        onNavigateToBentoStageCb(stageKey);
      }
    },
    onRetryAction: (action, officeId) => {
      closeMenu(true);
      if (typeof onRetryRealActionCb === 'function') {
        onRetryRealActionCb(action, officeId);
      }
    },
  });

  renderer = new FactoryVisualEngine(canvas, orchestrator, {
    isAssemblyDelivering: () => assembly.isDeliveringVideo,
    onSelectOffice: (officeId) => {
      assembly.setSelectedOffice(officeId);
      if (officeSelect) officeSelect.value = officeId || '';
      if (officeId && officePanelMode === 'floating') {
        const maxW = worldSurface?.clientWidth || window.innerWidth;
        const target = floatingPos || { x: maxW - (officePopover?.offsetWidth || 266) - 16, y: 16 };
        applyFloatingPosition(target.x, target.y);
      }
    },
    onMaterialLanded: (material) => {
      if (material.followed && renderer.followingMaterial) showAssembly();
      assembly.handleMaterialLanded(material);
    },
    onInputSignal: material => assembly.handleInputSignal(material),
    onTick: (dt) => {
      if (!orchestrator.visualPaused) {
        liveAdapter.step(dt, Date.now(), {
          getPendingCount: (id) => renderer?.entities.pendingCountForOffice(id) ?? 0,
        });
      }
      assembly.step(dt);
    },
    onCameraChange: ({ zoom, followingMaterial, liveMaterials, delivery, assembly: position }) => {
      const transform = `translate3d(${position.x.toFixed(2)}px, ${position.y.toFixed(2)}px, 0) scale(${zoom.toFixed(6)})`;
      if (lastAssemblyTransform !== transform) {
        lastAssemblyTransform = transform;
        dockPanel.style.transform = transform;
      }
      if (dockPanel.inert === position.visible) dockPanel.inert = !position.visible;
      positionDelivery(delivery, zoom, renderer.viewW, renderer.viewH);
      if (camHudLabel) {
        const label = `${Math.round(zoom * 100)}%`;
        if (camHudLabel.textContent !== label) camHudLabel.textContent = label;
      }
      if (followMatBtn) {
        followMatBtn.classList.toggle('is-active', followingMaterial);
        const pressed = String(followingMaterial);
        if (followMatBtn.getAttribute('aria-pressed') !== pressed) followMatBtn.setAttribute('aria-pressed', pressed);
      }
    },
  });

  function showAssembly() {
    renderer.focusAssemblyDock();
  }

  function returnToPanorama() {
    closeDeliveryInspection();
    renderer.selectOffice(null);
    renderer.fitPanorama();
  }

  focusAssemblyBtn?.addEventListener('click', showAssembly);
  function playDeliveredVideo() {
    closeDeliveryInspection();
    showAssembly();
    const video = dockPanel.querySelector('video');
    if (video) video.play().catch(() => video.focus());
  }

  deliveryFileActivate.addEventListener('click', () => {
    if (!deliveryFileDownload.hidden) {
      playDeliveredVideo();
      return;
    }
    deliveryInspectionRequested = true;
    renderer.focusDeliveryConsole();
  });
  dockPanel.addEventListener('focusin', (event) => {
    if (event.target.matches(':focus-visible')) {
      renderer.focusAssemblyDock();
    }
  });

  function setVisualPaused(paused) {
    orchestrator.setVisualPaused(paused);
    const label = paused ? 'Reanudar vista' : 'Pausar vista';
    pauseVisBtn?.setAttribute('aria-label', label);
    if (pauseVisBtn) pauseVisBtn.title = label;
    pauseVisBtn?.classList.toggle('is-paused', paused);
  }
  pauseVisBtn?.addEventListener('click', () => setVisualPaused(!orchestrator.visualPaused));

  for (const { id, name } of orchestrator.catalog) {
    officeSelect?.append(new Option(name, id));
  }
  officeSelect?.addEventListener('change', () => {
    if (officeSelect.value) renderer.focusOffice(officeSelect.value);
    else returnToPanorama();
    closeMenu(true);
  });
  panoramaBtn?.addEventListener('click', returnToPanorama);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || root.hidden) return;
    if (deliveryInspectionRequested) {
      event.preventDefault();
      closeDeliveryInspection();
      if (!deliveryVideoFile.hidden) deliveryFileActivate.focus({ preventScroll: true });
      return;
    }
    if (menu.open || legendDisclosure?.open || !renderer.selectedOfficeId) return;
    event.preventDefault();
    returnToPanorama();
  });
  focusActiveBtn?.addEventListener('click', () => { renderer.focusActiveOffice(); closeMenu(true); });
  followMatBtn?.addEventListener('click', () => {
    closeMenu(true);
    const ok = renderer.toggleFollowMaterial();
    if (!ok && renderer.entities.materials.length === 0) {
      // Si no hay materiales volando ahora mismo, enfocar la oficina activa o el muelle
      showAssembly();
    }
  });
  zoomInBtn?.addEventListener('click', () => renderer.zoomBy(1.22));
  zoomOutBtn?.addEventListener('click', () => renderer.zoomBy(0.82));

  // Pausar loop automáticamente cuando la pestaña del navegador se oculta
  document.addEventListener('visibilitychange', () => {
    if (!root.hidden) {
      renderer.setActive(document.visibilityState !== 'hidden');
    }
  });

  return {
    setActive(active) {
      renderer.setActive(Boolean(active) && document.visibilityState !== 'hidden');
      if (active) assembly.renderAll();
      else closeMenu();
    },
    syncProjectState(payload) {
      if (!payload?.project) return;
      if (orchestrator.projectMeta.id !== payload.project.id) returnToPanorama();
      liveAdapter.ingest(payload);
      assembly.renderAll();
    },
    setCallbacks({ onNavigateToBentoStage, onRetryRealAction } = {}) {
      onNavigateToBentoStageCb = onNavigateToBentoStage || null;
      onRetryRealActionCb = onRetryRealAction || null;
    },
    getOrchestrator() {
      return orchestrator;
    },
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const api = mountFactoryCanvas();
  if (api) {
    window.FabricaFactoryCanvas = api;
    window.dispatchEvent(new CustomEvent('fabrica-canvas-ready', { detail: api }));
  }
}
