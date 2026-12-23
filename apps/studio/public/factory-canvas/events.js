/**
 * Bus de eventos tipados compartido entre:
 *  - A. Motor de Orquestación (orchestrator.js)
 *  - B. Motor Visual de la Fábrica (factory-renderer.js)
 *  - C. Motor de Ensamblaje Audiovisual (assembly-panel.js)
 */

export const EVENT_TYPES = Object.freeze({
  STAGE_ACTIVATED: 'stage_activated',
  TASK_STARTED: 'task_started',
  TASK_PROGRESS: 'task_progress',
  ASSET_CREATED: 'asset_created',
  TASK_COMPLETED: 'task_completed',
  STAGE_COMPLETED: 'stage_completed',
  STAGE_FAILED: 'stage_failed',
  TIMELINE_UPDATED: 'timeline_updated',
  VIDEO_RENDER_COMPLETED: 'video_render_completed',
  STATE_RESET: 'state_reset',
});

const VALID_TYPES = new Set(Object.values(EVENT_TYPES));

export function createFactoryEvent(type, { officeId = null, payload = {}, timestamp = Date.now() } = {}) {
  if (!VALID_TYPES.has(type)) {
    throw new Error(`Evento de fábrica desconocido: ${type}`);
  }
  return {
    type,
    source: 'live',
    officeId: officeId || null,
    timestamp,
    payload: payload && typeof payload === 'object' ? { ...payload } : {},
  };
}

export class FactoryEventBus {
  constructor({ maxHistory = 160 } = {}) {
    this._listeners = new Map();
    this._wildcard = new Set();
    this._history = [];
    this._maxHistory = maxHistory;
  }

  on(type, handler) {
    if (typeof handler !== 'function') return () => {};
    if (type === '*') {
      this._wildcard.add(handler);
      return () => this._wildcard.delete(handler);
    }
    if (!this._listeners.has(type)) {
      this._listeners.set(type, new Set());
    }
    const set = this._listeners.get(type);
    set.add(handler);
    return () => set.delete(handler);
  }

  emit(typeOrEvent, options) {
    const evt =
      typeof typeOrEvent === 'string'
        ? createFactoryEvent(typeOrEvent, options)
        : createFactoryEvent(typeOrEvent.type, typeOrEvent);

    this._history.push(evt);
    if (this._history.length > this._maxHistory) {
      this._history.splice(0, this._history.length - this._maxHistory);
    }

    const specific = this._listeners.get(evt.type);
    if (specific) {
      for (const fn of specific) {
        fn(evt);
      }
    }
    for (const fn of this._wildcard) {
      fn(evt);
    }
    return evt;
  }

  getHistory(limit = 40) {
    if (limit <= 0) return [];
    return this._history.slice(-limit);
  }

  clearHistory() {
    this._history.length = 0;
  }
}
