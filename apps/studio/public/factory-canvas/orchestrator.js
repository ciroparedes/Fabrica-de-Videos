/**
 * A. MOTOR DE ORQUESTACIÓN (OrchestratorEngine)
 *
 * Controla la topología DAG configurable de oficinas, sus 5 estados animados,
 * las dependencias secuenciales y paralelas (fan-out / fan-in), los pases de
 * posta de supervisores y los segmentos de timeline.
 *
 * 100 % puro en JS (sin dependencia del DOM) para facilitar pruebas unitarias.
 */

import {
  OFFICES_CATALOG,
  OFFICE_STATES,
  TIMELINE_TRACKS,
  findCorridor,
  isOfficeWorking,
} from './catalog.js';
import { EVENT_TYPES, FactoryEventBus } from './events.js';

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

export class OrchestratorEngine {
  constructor({ catalog = OFFICES_CATALOG, eventBus = new FactoryEventBus() } = {}) {
    this.catalog = catalog.map((item) => ({ ...item }));
    this.eventBus = eventBus;
    this.visualPaused = false;
    this.projectMeta = {
      id: null,
      name: 'Sin proyecto activo',
      durationSec: 0,
      scenes: [],
      phaseLabel: 'En espera',
    };
    this.previewState = {
      kind: 'empty', // 'empty' | 'script' | 'audio' | 'storyboard' | 'clips' | 'montage' | 'final'
      title: 'Esperando inicio de producción',
      subtitle: 'Las estaciones aún no producen materiales.',
      scriptExcerpt: '',
      audioUrl: null,
      videoUrl: null,
      coverUrl: null,
      coverStatus: 'missing',
      beats: [],
      assets: [],
      flowClips: [],
      tiktokMdUrl: null,
      stillAudit: null,
    };
    this.completedDeliverable = null;
    this.handoffs = []; // pases de posta activos/recientes
    this.timeline = new Map();
    this.offices = new Map();
    this._resetStructures();
  }

  _resetStructures() {
    this.offices.clear();
    for (const spec of this.catalog) {
      this.offices.set(spec.id, {
        id: spec.id,
        spec,
        state: OFFICE_STATES.IDLE,
        prevState: OFFICE_STATES.IDLE,
        stateChangedAt: Date.now(),
        progress: 0, // 0..1
        activeWorkers: spec.baseWorkers,
        emittedCount: 0,
        deliveryRevision: 0,
        statusDetail: 'En espera de activación',
        currentTaskLabel: '',
        errorMessage: '',
        retryAction: null,
        completedTasks: 0,
        totalTasks: 0,
        tasks: [],
        artifacts: [],
        satisfiedDeps: new Set(),
      });
    }

    this.timeline.clear();
    for (const track of TIMELINE_TRACKS) {
      this.timeline.set(track.id, []);
    }
    this.handoffs = [];
    this.completedDeliverable = null;
  }

  getDependencies(officeId) {
    const node = this.offices.get(officeId);
    if (!node) return [];
    return Array.isArray(node.spec.dependsOn) ? node.spec.dependsOn : [];
  }

  getDependents(officeId) {
    const out = [];
    for (const spec of this.catalog) {
      const deps = this.getDependencies(spec.id);
      if (deps.includes(officeId)) {
        out.push(spec.id);
      }
    }
    return out;
  }

  areDependenciesSatisfied(officeId) {
    const deps = this.getDependencies(officeId);
    if (deps.length === 0) return true;
    return deps.every((depId) => {
      const dep = this.offices.get(depId);
      return dep && dep.state === OFFICE_STATES.COMPLETED;
    });
  }

  resetProject({ id = null, name = 'Sin proyecto activo' } = {}) {
    this._resetStructures();
    this.previewState = {
      kind: 'empty',
      title: 'Sincronizando proyecto real',
      subtitle: 'Conectado al estado real del proyecto.',
      scriptExcerpt: '',
      audioUrl: null,
      videoUrl: null,
      coverUrl: null,
      coverStatus: 'missing',
      beats: [],
      assets: [],
      flowClips: [],
      tiktokMdUrl: null,
      stillAudit: null,
    };
    this.projectMeta = { id, name, scenes: [], durationSec: 0, phaseLabel: 'En espera' };
    this.eventBus.emit(EVENT_TYPES.STATE_RESET, { payload: { projectMeta: this.projectMeta } });
  }

  setVisualPaused(paused) {
    this.visualPaused = Boolean(paused);
  }

  setProjectMeta(patch) {
    this.projectMeta = { ...this.projectMeta, ...patch };
  }

  setPreviewState(patch) {
    this.previewState = { ...this.previewState, ...patch };
  }

  /**
   * Permite registrar dinámicamente una oficina nueva en tiempo de ejecución.
   */
  registerOffice(officeSpec) {
    if (!officeSpec || !officeSpec.id) {
      throw new Error('La oficina requiere un id válido.');
    }
    if (this.offices.has(officeSpec.id)) {
      throw new Error(`La oficina ${officeSpec.id} ya existe.`);
    }
    const normalized = {
      baseWorkers: 3,
      maxWorkers: 5,
      wallZ: 56,
      gw: 3.6,
      gh: 3.0,
      dependsOn: [],
      accent: '#38bdf8',
      floorTint: '#121826',
      materialType: 'remotion_asset',
      targetTrack: 'graphics',
      ...officeSpec,
    };
    this.catalog.push(normalized);
    this.offices.set(normalized.id, {
      id: normalized.id,
      spec: normalized,
      state: OFFICE_STATES.IDLE,
      prevState: OFFICE_STATES.IDLE,
      stateChangedAt: Date.now(),
      progress: 0,
      activeWorkers: normalized.baseWorkers,
      emittedCount: 0,
      deliveryRevision: 0,
      statusDetail: 'En espera de activación',
      currentTaskLabel: '',
      errorMessage: '',
      retryAction: null,
      completedTasks: 0,
      totalTasks: 0,
      tasks: [],
      artifacts: [],
      satisfiedDeps: new Set(),
    });
    return normalized;
  }

  _transitionOffice(officeId, nextState, now = Date.now()) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    if (office.state !== nextState) {
      office.prevState = office.state;
      office.state = nextState;
      office.stateChangedAt = now;
      // Invalida únicamente envíos de trabajo cancelado o fallido.
      if (nextState === OFFICE_STATES.IDLE || nextState === OFFICE_STATES.ERROR) office.deliveryRevision++;
    }
    return office;
  }

  activateStage(officeId, { fromOfficeId = null, label = '', detail = '', activeWorkers = null, force = false, timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    if (!force && !this.areDependenciesSatisfied(officeId)) {
      return null;
    }

    this._transitionOffice(officeId, OFFICE_STATES.ACTIVE, timestamp);
    if (label) office.currentTaskLabel = label;
    office.statusDetail = detail || office.spec.robotActivityLabel;
    office.errorMessage = '';
    if (typeof activeWorkers === 'number') {
      office.activeWorkers = Math.max(1, Math.min(office.spec.maxWorkers, Math.round(activeWorkers)));
    }

    const corridor = fromOfficeId ? findCorridor(fromOfficeId, officeId) : null;
    if (fromOfficeId) {
      this.handoffs.push({
        id: `ho_${fromOfficeId}_${officeId}_${timestamp}`,
        fromOfficeId,
        toOfficeId: officeId,
        corridorId: corridor?.id || null,
        startedAt: timestamp,
        status: 'in_transit',
      });
      if (this.handoffs.length > 30) {
        this.handoffs.splice(0, this.handoffs.length - 30);
      }
    }

    return this.eventBus.emit(EVENT_TYPES.STAGE_ACTIVATED, {
      officeId,
      timestamp,
      payload: {
        fromOfficeId,
        corridorId: corridor?.id || null,
        label: office.currentTaskLabel,
        detail: office.statusDetail,
        activeWorkers: office.activeWorkers,
      },
    });
  }

  startTask(officeId, { taskId = null, label = '', detail = '', totalTasks = null, activeWorkers = null, timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    if (office.state === OFFICE_STATES.IDLE || office.state === OFFICE_STATES.ERROR) {
      this._transitionOffice(officeId, OFFICE_STATES.ACTIVE, timestamp);
    }
    office.currentTaskLabel = label || office.currentTaskLabel || office.spec.robotActivityLabel;
    if (detail) office.statusDetail = detail;
    if (typeof totalTasks === 'number') office.totalTasks = Math.max(office.totalTasks, totalTasks);
    if (typeof activeWorkers === 'number') {
      office.activeWorkers = Math.max(1, Math.min(office.spec.maxWorkers, Math.round(activeWorkers)));
    }
    if (taskId) {
      const existing = office.tasks.find((t) => t.id === taskId);
      if (existing) {
        existing.status = 'running';
        existing.label = label || existing.label;
      } else {
        office.tasks.push({ id: taskId, label: label || taskId, status: 'running', at: timestamp });
      }
    }

    return this.eventBus.emit(EVENT_TYPES.TASK_STARTED, {
      officeId,
      timestamp,
      payload: {
        taskId,
        label: office.currentTaskLabel,
        detail: office.statusDetail,
        activeWorkers: office.activeWorkers,
      },
    });
  }

  updateProgress(officeId, { progress01 = 0, label = '', detail = '', activeWorkers = null, finalizing = false, completedTasks = null, totalTasks = null, timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    office.progress = clamp01(progress01);
    if (label) office.currentTaskLabel = label;
    if (detail) office.statusDetail = detail;
    if (typeof activeWorkers === 'number') {
      office.activeWorkers = Math.max(1, Math.min(office.spec.maxWorkers, Math.round(activeWorkers)));
    }
    if (typeof completedTasks === 'number') office.completedTasks = completedTasks;
    if (typeof totalTasks === 'number') office.totalTasks = totalTasks;

    if (finalizing && office.state !== OFFICE_STATES.COMPLETED && office.state !== OFFICE_STATES.ERROR) {
      this._transitionOffice(officeId, OFFICE_STATES.FINALIZING, timestamp);
    } else if (office.state === OFFICE_STATES.IDLE && office.progress > 0) {
      this._transitionOffice(officeId, OFFICE_STATES.ACTIVE, timestamp);
    }

    return this.eventBus.emit(EVENT_TYPES.TASK_PROGRESS, {
      officeId,
      timestamp,
      payload: {
        progress01: office.progress,
        label: office.currentTaskLabel,
        detail: office.statusDetail,
        activeWorkers: office.activeWorkers,
        finalizing: office.state === OFFICE_STATES.FINALIZING,
      },
    });
  }

  emitAsset(officeId, { materialKind = null, count = 1, targetTrack = null, label = '', previewUrl = null, meta = null, timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office || !isOfficeWorking(office.state)) return null;
    const resolvedKind = materialKind || office.spec.materialType;
    const resolvedTrack = targetTrack || office.spec.targetTrack;
    const safeCount = Math.max(1, Math.min(48, Math.round(Number(count) || 1)));

    office.emittedCount += safeCount;
    if (label) {
      const existing = office.artifacts.find((a) => a.label === label && a.previewUrl === previewUrl);
      if (!existing) {
        office.artifacts.push({ label, kind: resolvedKind, previewUrl: previewUrl || null, at: timestamp });
        if (office.artifacts.length > 36) office.artifacts.shift();
      }
    }

    return this.eventBus.emit(EVENT_TYPES.ASSET_CREATED, {
      officeId,
      timestamp,
      payload: {
        materialKind: resolvedKind,
        count: safeCount,
        targetTrack: resolvedTrack,
        label,
        previewUrl,
        meta,
      },
    });
  }

  completeTask(officeId, { taskId = null, label = '', timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    if (taskId) {
      const existing = office.tasks.find((t) => t.id === taskId);
      if (existing) {
        existing.status = 'done';
        existing.at = timestamp;
      } else {
        office.tasks.push({ id: taskId, label: label || taskId, status: 'done', at: timestamp });
      }
    }
    office.completedTasks += 1;
    if (office.totalTasks < office.completedTasks) {
      office.totalTasks = office.completedTasks;
    }

    return this.eventBus.emit(EVENT_TYPES.TASK_COMPLETED, {
      officeId,
      timestamp,
      payload: { taskId, label },
    });
  }

  completeStage(officeId, { detail = 'Etapa completada y validada', autoActivateDependents = false, timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;

    this._transitionOffice(officeId, OFFICE_STATES.COMPLETED, timestamp);
    office.progress = 1;
    office.statusDetail = detail;
    office.errorMessage = '';
    office.retryAction = null;

    const dependents = this.getDependents(officeId);
    const newlyReady = [];
    for (const depTargetId of dependents) {
      const target = this.offices.get(depTargetId);
      if (!target) continue;
      target.satisfiedDeps.add(officeId);
      if (target.state === OFFICE_STATES.IDLE && this.areDependenciesSatisfied(depTargetId)) {
        newlyReady.push(depTargetId);
      }
    }

    const evt = this.eventBus.emit(EVENT_TYPES.STAGE_COMPLETED, {
      officeId,
      timestamp,
      payload: {
        detail,
        dependents,
        newlyReady,
      },
    });

    if (autoActivateDependents) {
      for (const nextId of newlyReady) {
        this.activateStage(nextId, { fromOfficeId: officeId, timestamp });
      }
    }
    return evt;
  }

  failStage(officeId, { message = 'Error detectado en esta estación', retryAction = null, timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;

    this._transitionOffice(officeId, OFFICE_STATES.ERROR, timestamp);
    office.errorMessage = message;
    office.statusDetail = message;
    office.retryAction = retryAction;

    return this.eventBus.emit(EVENT_TYPES.STAGE_FAILED, {
      officeId,
      timestamp,
      payload: { message, retryAction },
    });
  }

  setOfficeIdle(officeId, { detail = 'En espera de dependencias', timestamp = Date.now() } = {}) {
    const office = this.offices.get(officeId);
    if (!office) return null;
    this._transitionOffice(officeId, OFFICE_STATES.IDLE, timestamp);
    office.progress = 0;
    office.statusDetail = detail;
    office.currentTaskLabel = '';
    office.errorMessage = '';
    office.retryAction = null;
    return office;
  }

  upsertTimelineSegment({ trackId, segmentId, label = '', status = 'pending', startPct = 0, widthPct = 15, accent = null, meta = null, officeId = null, timestamp = Date.now() }) {
    if (!this.timeline.has(trackId)) return null;
    const segments = this.timeline.get(trackId);
    const normalized = {
      id: segmentId,
      trackId,
      label,
      status: ['pending', 'provisional', 'done'].includes(status) ? status : 'pending',
      startPct: Math.max(0, Math.min(100, Number(startPct) || 0)),
      widthPct: Math.max(.01, Math.min(100, Number(widthPct) || 10)),
      accent,
      meta,
      updatedAt: timestamp,
    };

    const idx = segments.findIndex((s) => s.id === segmentId);
    if (idx >= 0) {
      segments[idx] = { ...segments[idx], ...normalized };
    } else {
      segments.push(normalized);
      segments.sort((a, b) => a.startPct - b.startPct);
    }

    return this.eventBus.emit(EVENT_TYPES.TIMELINE_UPDATED, {
      officeId,
      timestamp,
      payload: normalized,
    });
  }

  replaceTrackSegments(trackId, segments = [], { officeId = null, timestamp = Date.now() } = {}) {
    if (!this.timeline.has(trackId)) return;
    const clean = segments.map((seg) => ({
      id: seg.id,
      trackId,
      label: seg.label || '',
      status: ['pending', 'provisional', 'done'].includes(seg.status) ? seg.status : 'pending',
      startPct: Math.max(0, Math.min(100, Number(seg.startPct) || 0)),
      widthPct: Math.max(.01, Math.min(100, Number(seg.widthPct) || 10)),
      accent: seg.accent || null,
      meta: seg.meta || null,
      updatedAt: timestamp,
    }));
    this.timeline.set(trackId, clean);
    this.eventBus.emit(EVENT_TYPES.TIMELINE_UPDATED, {
      officeId,
      timestamp,
      payload: { trackId, replaced: true, count: clean.length },
    });
  }

  completeVideoRender({ videoUrl = null, coverUrl = null, coverStatus = 'ready', durationSec = 0, title = '', tiktokMdUrl = null, timestamp = Date.now() } = {}) {
    this.completedDeliverable = {
      videoUrl,
      coverUrl,
      coverStatus,
      durationSec,
      title: title || this.projectMeta.name,
      tiktokMdUrl,
      completedAt: timestamp,
    };
    this.setPreviewState({
      kind: 'final',
      title: title || this.projectMeta.name,
      subtitle: `Video terminado · ${Number(durationSec || 0).toFixed(1)}s · 1080×1920`,
      videoUrl,
      coverUrl,
      coverStatus,
      tiktokMdUrl,
    });
    return this.eventBus.emit(EVENT_TYPES.VIDEO_RENDER_COMPLETED, {
      officeId: 'render_qa',
      timestamp,
      payload: this.completedDeliverable,
    });
  }

  getSummary() {
    let completed = 0;
    let active = 0;
    let finalizing = 0;
    let errored = 0;
    let progressSum = 0;
    const activeOfficeIds = [];

    for (const office of this.offices.values()) {
      progressSum += office.progress;
      if (office.state === OFFICE_STATES.COMPLETED) completed += 1;
      else if (office.state === OFFICE_STATES.ACTIVE) {
        active += 1;
        activeOfficeIds.push(office.id);
      } else if (office.state === OFFICE_STATES.FINALIZING) {
        finalizing += 1;
        activeOfficeIds.push(office.id);
      } else if (office.state === OFFICE_STATES.ERROR) {
        errored += 1;
        activeOfficeIds.push(office.id);
      }
    }

    const total = this.offices.size || 1;
    const finishedVideo = this.previewState.kind === 'preview' && !activeOfficeIds.length && Boolean(this.previewState.videoUrl);
    const isCompleted = finishedVideo || Boolean(this.completedDeliverable);
    const overallProgressPct = isCompleted ? 100 : Math.round((progressSum / total) * 100);
    let phaseLabel = 'En espera';
    if (finishedVideo) {
      phaseLabel = 'Video terminado';
    } else if (this.completedDeliverable) {
      phaseLabel = 'Video entregado';
    } else if (errored > 0) {
      phaseLabel = 'Intervención requerida';
    } else if (activeOfficeIds.length > 0) {
      const names = activeOfficeIds.map((id) => this.offices.get(id)?.spec.shortName || id);
      phaseLabel = names.length > 1 ? `Paralelo: ${names.join(' + ')}` : names[0];
    } else if (completed > 0) {
      phaseLabel = `${completed}/${total} estaciones listas`;
    }

    return {
      totalOffices: total,
      completedOffices: completed,
      activeOffices: active,
      finalizingOffices: finalizing,
      erroredOffices: errored,
      pendingOffices: Math.max(0, total - completed - active - finalizing - errored),
      overallProgressPct,
      activeOfficeIds,
      phaseLabel,
      isCompleted,
    };
  }

  getSnapshot() {
    return {
      visualPaused: this.visualPaused,
      projectMeta: { ...this.projectMeta },
      summary: this.getSummary(),
      previewState: { ...this.previewState },
      completedDeliverable: this.completedDeliverable ? { ...this.completedDeliverable } : null,
      offices: Array.from(this.offices.values()).map((o) => ({
        ...o,
        satisfiedDeps: Array.from(o.satisfiedDeps),
        tasks: [...o.tasks],
        artifacts: [...o.artifacts],
      })),
      timeline: Object.fromEntries(
        Array.from(this.timeline.entries()).map(([k, v]) => [k, v.map((s) => ({ ...s }))]),
      ),
    };
  }
}
