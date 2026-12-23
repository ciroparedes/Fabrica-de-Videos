/**
 * C. MOTOR DE ENSAMBLAJE AUDIOVISUAL (AssemblyPanelEngine)
 *
 * Sincroniza la estación de ensamblaje con el EventBus
 * compartido del orquestador y con los aterrizajes reales de materiales
 * provenientes del lienzo isométrico.
 *
 * Tres niveles:
 *  1. Cabecera de estado, fase y progreso real
 *  2. Previsualización progresiva y acciones de entrega
 *  3. Leyenda fija de las capas de la escena
 */

import { OFFICE_STATES, TIMELINE_TRACKS, getDockPortForOffice, isOfficeWorking } from './catalog.js';
import { EVENT_TYPES } from './events.js';
import { EncodingPreview } from './encoding-preview.js';
import { AssemblyNavigator } from './assembly-navigator.js';
import { STATION_ORDER, STATION_STEP_NUMBER, getRecommendedNextOfficeId } from './plaza-conduits.js';

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const STATE_LABELS = {
  [OFFICE_STATES.IDLE]: 'En espera',
  [OFFICE_STATES.ACTIVE]: 'Trabajando',
  [OFFICE_STATES.FINALIZING]: 'Finalizando',
  [OFFICE_STATES.COMPLETED]: 'Completada',
  [OFFICE_STATES.ERROR]: 'Requiere revisión',
};

const PILLAR_LABELS = {
  'dev-automatizacion': 'Dev & Agentes',
  'modelos-bigtech': 'Modelos & Big Tech',
  'empresas-tech': 'Empresas Tech',
  'ia-vida-trabajo': 'IA en Vida y Trabajo',
  'curiosidades-ia': 'Curiosidades IA',
};

const SYNC_STAGES = ['flow_gen', 'montage_edit', 'assets_remotion', 'direction'];
const LEGEND_LABELS = {
  text: 'Texto', audio: 'Voz y audio', video: 'Video', graphics: 'Gráficos', transitions: 'Cortes',
};

export class AssemblyPanelEngine {
  constructor(rootEl, orchestrator, {
    hasDeliveryPackets = () => false,
    hasOfficeDelivery = () => false,
    onOpenBentoStage = null,
    onRetryAction = null,
    onFocusOffice = null,
    onCloseOfficePopover = null,
  } = {}) {
    this.root = rootEl;
    this.orchestrator = orchestrator;
    this.hasDeliveryPackets = hasDeliveryPackets;
    this.hasOfficeDelivery = hasOfficeDelivery;
    this.onOpenBentoStage = onOpenBentoStage;
    this.onRetryAction = onRetryAction;
    this.onFocusOffice = onFocusOffice;
    this.onCloseOfficePopover = onCloseOfficePopover;

    this.selectedOfficeId = null;
    this._lastPreviewKey = '';
    this._lastTowerCardKey = '';
    this._lastDeliverableKey = '';
    this._trackPulses = new Map();
    this._encoder = null;
    this._observedRender = false;
    this._reducedMotion = rootEl.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
    this._unsubs = [];

    this._queryDom();
    this.navigator = new AssemblyNavigator(this.root, { onChange: moment => this._syncMoment(moment) });
    this._bindDomEvents();
    this._bindOrchestratorEvents();
    this.renderAll();
  }

  _queryDom() {

    // Nivel 1: Cabecera y Progreso
    this.phaseLabel = this.root.querySelector('#fc-assembly-phase-label');
    this.progressPct = this.root.querySelector('#fc-assembly-progress-pct');
    this.progressBar = this.root.querySelector('#fc-assembly-progress-bar');
    this.stationTrack = this.root.querySelector('#fc-station-track');
    if (this.stationTrack) {
      this.stationTrack.innerHTML = STATION_ORDER.map((officeId) => {
        const office = this.orchestrator.offices.get(officeId);
        const step = STATION_STEP_NUMBER[officeId] || '00';
        const name = office?.spec?.shortName || office?.spec?.name || officeId;
        const tip = `${step} ${name} · En espera`;
        return `<button type="button" class="fc-station-seg" data-station-office="${officeId}" data-tooltip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"></button>`;
      }).join('');
    }

    // Nivel 2: Previsualización y Entrega Final
    this.previewStage = this.root.querySelector('#fc-preview-stage');
    this.previewAudio = this.root.querySelector('#fc-preview-audio-slot');
    this.deliverableCard = this.root.querySelector('#fc-deliverable-card');

    this.legend = this.root.querySelector('#fc-layer-legend');
    this.legendScene = this.root.querySelector('#fc-legend-scene');
    this.legend.innerHTML = Object.entries(LEGEND_LABELS).map(([trackId, label]) => {
      const track = TIMELINE_TRACKS.find(item => item.id === trackId);
      return `
        <li data-track-row="${trackId}" style="--track-accent:${track.accent}">
          <button type="button" aria-pressed="false" title="${escapeHtml(track.label)}">
            <i aria-hidden="true"></i>
            <span>${label}</span>
            <span class="fc-layer-state">En espera</span>
          </button>
        </li>`;
    }).join('');

    this.officeActions = this.root.querySelector('#fc-office-actions');
    this.officeActionStatus = this.root.querySelector('#fc-office-action-status');
    this.openOfficeButton = this.root.querySelector('#fc-open-office-bento-btn');
    this.retryOfficeButton = this.root.querySelector('#fc-retry-office-btn');

    // Tarjeta flotante anclada a la oficina seleccionada en el lienzo
    this.officePopover = this.root.querySelector('#fc-office-popover');
    this.officePopStep = this.root.querySelector('#fc-office-pop-step');
    this.officePopName = this.root.querySelector('#fc-office-pop-name');
    this.officePopBadge = this.root.querySelector('#fc-office-pop-badge');
    this.officePopPct = this.root.querySelector('#fc-office-pop-pct');
    this.officePopDetail = this.root.querySelector('#fc-office-pop-detail');
    this.officePopBentoBtn = this.root.querySelector('#fc-office-pop-bento-btn');
    this.officePopRetryBtn = this.root.querySelector('#fc-office-pop-retry-btn');
    this.officePopCloseBtn = this.root.querySelector('#fc-office-pop-close');
  }

  _bindDomEvents() {
    this.stationTrack?.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-station-office]');
      if (btn) this.onFocusOffice?.(btn.dataset.stationOffice);
    });
    this.legend.addEventListener('click', event => {
      const row = event.target.closest('button')?.closest('[data-track-row]');
      if (row) this.navigator.trackScene(this.navigator.track === row.dataset.trackRow ? null : row.dataset.trackRow);
    });
    const openSelectedInBento = () => {
      const office = this.orchestrator.offices.get(this.selectedOfficeId);
      if (office) this.onOpenBentoStage?.(office.spec.bentoStage);
    };
    const retrySelectedOffice = () => {
      const office = this.orchestrator.offices.get(this.selectedOfficeId);
      if (office?.state === OFFICE_STATES.ERROR && office.retryAction) {
        this.onRetryAction?.(office.retryAction, office.id);
      }
    };
    this.openOfficeButton?.addEventListener('click', openSelectedInBento);
    this.retryOfficeButton?.addEventListener('click', retrySelectedOffice);
    this.officePopBentoBtn?.addEventListener('click', openSelectedInBento);
    this.officePopRetryBtn?.addEventListener('click', retrySelectedOffice);
    this.officePopCloseBtn?.addEventListener('click', () => this.onCloseOfficePopover?.());
    this.officePopover?.addEventListener('pointerdown', (event) => event.stopPropagation());
  }

  _bindOrchestratorEvents() {
    const bus = this.orchestrator.eventBus;
    this._unsubs.push(
      bus.on(EVENT_TYPES.STATE_RESET, () => {
        this.navigator.reset();
        this._momentKey = null;
        this._encoder = null;
        this._observedRender = false;
        this._trackPulses.clear();
        this._lastPreviewKey = '';
        this._lastTowerCardKey = '';
        this._lastDeliverableKey = '';
        this.renderAll();
      }),
      bus.on(EVENT_TYPES.STAGE_ACTIVATED, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.TASK_STARTED, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.TASK_PROGRESS, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.TASK_COMPLETED, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.STAGE_COMPLETED, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.STAGE_FAILED, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.TIMELINE_UPDATED, () => this._scheduleRender()),
      bus.on(EVENT_TYPES.VIDEO_RENDER_COMPLETED, () => {
        this._lastDeliverableKey = '';
        this._lastPreviewKey = '';
        this.renderAll();
      }),
    );
  }

  _scheduleRender() {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    queueMicrotask(() => {
      this._renderScheduled = false;
      this.renderHeader();
      this.renderPreview();
      this.renderDeliverable();
      this.renderLegend();
      if (this.selectedOfficeId) this.renderOfficeActions();
    });
  }

  setSelectedOffice(officeId) {
    this.selectedOfficeId = officeId || null;
    this.renderStationTrack();
    this.renderOfficeActions();
  }

  handleMaterialLanded(material) {
    this._highlightTrack(material.trackId);
    this.renderLegend();
  }

  handleInputSignal(material) {
    this.navigator.receiveMaterial(material);
    this.renderLegend();
    const first = this._encoder?.recordSignal(material);
    if (first && !this.previewStage.inert && this._reducedMotion.matches) this._encoder.draw(false);
    if (this._canAnimate()) {
      const port = getDockPortForOffice(material.officeId);
      this._encoder?.feed({ ...material, portId: port.officeId, first });
    }
  }

  _canAnimate() {
    return !this.previewStage.inert && !this._reducedMotion.matches;
  }

  get isDeliveringVideo() {
    return this.orchestrator.previewState.kind === 'final' && Boolean(this._encoder) &&
      this._observedRender;
  }

  _hasPendingDeliveryPackets() {
    return !this._reducedMotion.matches && (this.hasDeliveryPackets() || (this._canAnimate() && this._encoder.bursts.length > 0));
  }

  step(dt) {
    if (this._deliveringOfficeId && !this.hasOfficeDelivery(this._deliveringOfficeId)) this.renderOfficeActions();
    let changed = false;
    for (const [trackId, remaining] of this._trackPulses) {
      if (remaining > dt) this._trackPulses.set(trackId, remaining - dt);
      else {
        this._trackPulses.delete(trackId);
        changed = true;
      }
    }
    if (changed) this.renderLegend();
    if (!this._encoder) return;
    const animate = this._canAnimate();
    const ready = animate && this._encoder.step(dt, true);
    const final = this.orchestrator.previewState.kind === 'final';
    const checkDelivery = final && (this._encoder.deliveryTime === null ? !this._hasPendingDeliveryPackets() : !animate);
    if (ready || checkDelivery) {
      this.renderPreview();
    }
  }

  _highlightTrack(trackId) {
    this._trackPulses.set(trackId, .48);
  }

  _syncMoment({ scene, seconds, track, seek = false }) {
    if (seek) {
      const media = this.previewAudio?.querySelector('audio');
      if (media?.readyState >= 1 && Number.isFinite(media.duration)) {
        media.currentTime = Math.min(seconds, media.duration);
      }
      return;
    }
    const key = `${scene?.id || ''}|${track || ''}`;
    const changed = this._momentKey !== key;
    this._momentKey = key;
    const repaint = this._encoder?.setMoment(scene?.id, track);
    if (repaint && (this.orchestrator.visualPaused || this._reducedMotion.matches)) this._encoder.draw(false);

    if (changed) this.renderLegend();
  }

  renderAll() {
    this.renderHeader();
    this.renderPreview();
    this.renderDeliverable();
    this.renderLegend();
    this.renderOfficeActions();
  }

  renderStationTrack() {
    if (!this.stationTrack) return;
    const recommendedNextId = getRecommendedNextOfficeId(this.orchestrator);
    for (const btn of this.stationTrack.querySelectorAll('[data-station-office]')) {
      const id = btn.dataset.stationOffice;
      const office = this.orchestrator.offices.get(id);
      if (!office) continue;
      const st = office.state;
      const isDone = st === OFFICE_STATES.COMPLETED;
      const isActive = st === OFFICE_STATES.ACTIVE || st === OFFICE_STATES.FINALIZING;
      const isError = st === OFFICE_STATES.ERROR;
      const isNext = id === recommendedNextId;
      btn.classList.toggle('is-done', isDone);
      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-error', isError);
      btn.classList.toggle('is-next', isNext);
      btn.classList.toggle('is-selected', this.selectedOfficeId === id);
      const step = STATION_STEP_NUMBER[id] || '';
      const label = isNext ? 'Siguiente' : (STATE_LABELS[st] || st);
      const tooltip = `${step} ${office.spec.shortName || office.spec.name} · ${label}`.trim();
      btn.dataset.tooltip = tooltip;
      btn.setAttribute('aria-label', tooltip);
      btn.removeAttribute('title');
    }
  }

  renderHeader() {
    const summary = this.orchestrator.getSummary();
    let phaseLabel = summary.phaseLabel;
    if (summary.isCompleted && this._encoder) {
      phaseLabel = this._encoder.deliveryTime === null ? 'Integrando últimos paquetes' : 'Composición final';
    }
    if (!summary.isCompleted && summary.erroredOffices > 0) {
      const names = [...this.orchestrator.offices.values()]
        .filter(office => office.state === OFFICE_STATES.ERROR)
        .map(office => office.spec.shortName || office.spec.name);
      phaseLabel = `Revisar · ${names.join(' + ')}`;
    } else if (!summary.isCompleted && summary.activeOfficeIds.length > 1) {
      phaseLabel = summary.activeOfficeIds
        .map(id => this.orchestrator.offices.get(id)?.spec.shortName || id)
        .join(' + ');
    } else if (!summary.isCompleted && summary.activeOfficeIds.length === 0) {
      const next = this.orchestrator.offices.get(getRecommendedNextOfficeId(this.orchestrator));
      if (next) phaseLabel = `Siguiente · ${next.spec.shortName || next.spec.name}`;
    }
    const {kind,subtitle}=this.orchestrator.previewState;
    if(!summary.activeOfficeIds.length && !summary.erroredOffices &&
       (kind==='preview'||kind==='final') && subtitle)phaseLabel=subtitle;
    if (this.phaseLabel.textContent !== phaseLabel) {
      this.phaseLabel.textContent = phaseLabel;
      this.phaseLabel.title = phaseLabel;
    }
    this.progressPct.textContent = `${summary.overallProgressPct}%`;
    this.progressPct.dataset.state = summary.overallProgressPct >= 100
      ? 'done'
      : summary.activeOfficeIds.length > 0
        ? 'active'
        : 'idle';
    this.progressBar.value = summary.overallProgressPct;
    this.renderStationTrack();
  }

  renderLegend() {
    const scene = this.navigator.scene;
    const final = this.orchestrator.previewState.kind === 'final';
    const title = scene?.title || '';
    this.legendScene.hidden = !title;
    if (this.legendScene.textContent !== title) {
      this.legendScene.textContent = title;
      this.legendScene.title = title;
    }
    for (const row of this.legend.querySelectorAll('[data-track-row]')) {
      const trackId = row.dataset.trackRow;
      const segments = (this.orchestrator.timeline.get(trackId) || []).filter(segment => {
        if (!scene || !Number.isFinite(segment.meta?.startSec)) return true;
        return segment.meta.startSec < scene.endSec && segment.meta.endSec > scene.startSec;
      });
      const integrated = segments.some(segment => segment.status === 'done');
      const active = segments.some(segment => segment.status === 'provisional') ||
        [...this.orchestrator.offices.values()].some(office =>
          office.spec.targetTrack === trackId && (office.state === OFFICE_STATES.ACTIVE || office.state === OFFICE_STATES.FINALIZING));
      const awaitingDelivery = !final || (this._encoder && this._encoder.deliveryTime === null);
      const receiving = awaitingDelivery && this._trackPulses.has(trackId);
      const state = receiving ? 'Recibiendo' : integrated ? 'Integrada' : active ? 'En curso' : 'En espera';
      const label = row.querySelector('.fc-layer-state');
      if (label.textContent !== state) label.textContent = state;
      row.classList.toggle('is-receiving', receiving);
      row.classList.toggle('is-integrated', Boolean(integrated && !receiving));
      row.classList.toggle('is-active', Boolean(active && !integrated));
      row.querySelector('button').setAttribute('aria-pressed', String(this.navigator.track === trackId));
    }
  }

  renderPreview() {
    if (!this.previewStage) return;
    const p = this.orchestrator.previewState;
    const summary = this.orchestrator.getSummary();
    const final = p.kind === 'final';
    const playable = final || p.kind === 'preview' || p.kind === 'animatic';
    this.navigator.sync(this.orchestrator.projectMeta, playable && Boolean(p.videoUrl));
    const audio = this.previewAudio?.querySelector('audio')?.getAttribute('src') || null;
    const nextAudio = !playable && p.audioUrl ? p.audioUrl : null;
    if (this.previewAudio && audio !== nextAudio) {
      this.previewAudio.innerHTML = nextAudio
        ? `<audio class="fc-preview-audio" src="${escapeHtml(nextAudio)}" controls preload="metadata"></audio>`
        : '';
    }

    const showDelivery = final && this._encoder && this._observedRender;
    if (showDelivery && !this._encoder.ready) {
      if (this._encoder.deliveryTime === null && this._hasPendingDeliveryPackets()) {
        this._encoder.sync('settle', 100);
        return;
      }
      if (this._canAnimate()) {
        this._encoder.beginDelivery();
        this.renderHeader();
        this.renderLegend();
        return;
      }
    }

    if (playable) {
      const key = JSON.stringify([p.kind, p.videoUrl, p.coverUrl]);
      if (key === this._lastPreviewKey) return;
      this._lastPreviewKey = key;
      this._encoder = null;
      const poster = p.coverUrl ? ` poster="${escapeHtml(p.coverUrl)}"` : '';
      this.previewStage.innerHTML = p.videoUrl ? `
        <video class="fc-preview-video" src="${escapeHtml(p.videoUrl)}"${poster} controls playsinline preload="metadata"></video>
      ` : `<div class="fc-encoding-frame fc-delivery-unavailable">Video procesado</div>`;
      const video = this.previewStage.querySelector('video');
      if (video) this.navigator.attachVideo(video);
      this.renderHeader();
      this.renderLegend();
      return;
    }

    const firstFrame = !this._encoder;
    if (firstFrame) {
      this._lastPreviewKey = '';
      this._lastTowerCardKey = '';
      this.previewStage.innerHTML = `
        <div class="fc-encoding-frame">
          <canvas class="fc-encoding-canvas" aria-hidden="true"></canvas>
          <div class="fc-encoding-status">
            <span data-fc-encoding-status>Esperando materiales</span>
            <strong data-fc-encoding-progress></strong>
          </div>
          <div class="fc-tower-live-card" data-fc-tower-live hidden></div>
        </div>`;
      this._encoder = new EncodingPreview(
        this.previewStage.querySelector('canvas'),
        this.previewStage.querySelector('[data-fc-encoding-status]'),
        this.previewStage.querySelector('[data-fc-encoding-progress]'),
      );
      this._syncMoment({ scene: this.navigator.scene, track: this.navigator.track });
    }

    const renderState = this.orchestrator.offices.get('render_qa')?.state;
    const rendering = renderState === OFFICE_STATES.ACTIVE || renderState === OFFICE_STATES.FINALIZING;
    if (rendering) this._observedRender = true;
    const sync = SYNC_STAGES.some((id) => {
      const state = this.orchestrator.offices.get(id)?.state;
      return state === OFFICE_STATES.ACTIVE || state === OFFICE_STATES.FINALIZING || state === OFFICE_STATES.COMPLETED;
    });
    const phase = rendering ? 'render' : sync ? 'sync' : summary.overallProgressPct > 0 ? 'encode' : 'idle';
    const changed = this._encoder.sync(phase, summary.overallProgressPct);
    if (firstFrame || (changed && (this.orchestrator.visualPaused || !this._canAnimate()))) this._encoder.draw(false);
    this._renderTowerLiveCard({ final, summary });
  }

  _renderTowerLiveCard({ final, summary }) {
    const card = this.previewStage?.querySelector('[data-fc-tower-live]');
    if (!card) return;
    const hideCard = final || Boolean(this._encoder && this._encoder.deliveryTime !== null);
    if (hideCard) {
      card.hidden = true;
      return;
    }

    const p = this.orchestrator.previewState || {};
    const meta = this.orchestrator.projectMeta || {};
    const recommendedNextId = getRecommendedNextOfficeId(this.orchestrator);
    const nextOffice = recommendedNextId ? this.orchestrator.offices.get(recommendedNextId) : null;
    const activeOffice = summary.activeOfficeIds.length
      ? this.orchestrator.offices.get(summary.activeOfficeIds[0])
      : null;
    const errorOffice = [...this.orchestrator.offices.values()].find((o) => o.state === OFFICE_STATES.ERROR) || null;

    const kind = p.kind || 'empty';
    const title = (p.research?.title || p.title || meta.name || 'Proyecto en preparación').trim();
    const pillarRaw = p.research?.pillar || '';
    const pillarLabel = PILLAR_LABELS[pillarRaw] || pillarRaw;
    const wordCount = Number(meta.wordCount || 0);
    const estSec = Math.round(Number(meta.durationSec || p.research?.estimatedDurationSec || 0));
    const sourcesCount = Number(p.research?.sourcesCount || 0);
    const sceneCount = Number(meta.sceneCount || 0);
    const syncedCount = Number(meta.syncedSceneCount || 0);
    const beats = Array.isArray(p.beats) ? p.beats : [];
    const excerpt = String(p.scriptExcerpt || '').replace(/\s+/g, ' ').trim();

    const cacheKey = JSON.stringify([
      kind, title, pillarLabel, wordCount, estSec, sourcesCount, sceneCount, syncedCount,
      beats.length, excerpt.slice(0, 140), summary.completedOffices,
      recommendedNextId, activeOffice?.id, errorOffice?.id,
    ]);
    card.hidden = false;
    if (cacheKey === this._lastTowerCardKey) return;
    this._lastTowerCardKey = cacheKey;

    const stagePillMap = {
      script: { text: 'ETAPA 0 · GUION LISTO', tone: 'done' },
      audio: { text: 'ETAPA 1 · VOZ 1.0x', tone: 'done' },
      storyboard: { text: 'ETAPA 2 · HISTORIA VISUAL', tone: 'done' },
      clips: { text: 'ETAPA 3 · LAB FLOW', tone: 'active' },
      montage: { text: 'ETAPA 4 · MONTAJE BASE', tone: 'active' },
      empty: { text: 'PROYECTO NUEVO', tone: 'idle' },
    };
    const stagePill = stagePillMap[kind] || stagePillMap.empty;

    const metrics = [];
    if (wordCount > 0) metrics.push(`${wordCount} pal`);
    if (estSec > 0) metrics.push(`~${estSec}s`);
    if (sourcesCount > 0) metrics.push(`${sourcesCount} fuentes`);
    if (sceneCount > 0 && kind !== 'script') metrics.push(`${sceneCount} bloques`);
    if (beats.length > 0 && kind === 'storyboard') metrics.push(`${beats.length} actos`);

    let bodyHtml = '';
    if (kind === 'script') {
      const quote = excerpt.length > 155 ? `${excerpt.slice(0, 152)}…` : excerpt;
      bodyHtml = `
        <div class="fc-tlc-quote">
          <span class="fc-tlc-quote-label">EXTRACTO DEL GUION</span>
          <p>${escapeHtml(quote || 'Guion preparado y listo para sintetizar voz 1.0x.')}</p>
        </div>`;
    } else if (kind === 'audio') {
      const bars = [24, 52, 78, 44, 90, 62, 36, 84, 96, 54, 72, 40, 88, 66, 30, 74, 48, 28];
      bodyHtml = `
        <div class="fc-tlc-wave-card">
          <div class="fc-tlc-wave" aria-hidden="true">
            ${bars.map((h) => `<span style="height:${h}%"></span>`).join('')}
          </div>
          <span class="fc-tlc-sub">Locución maestra 1.0x · ${sceneCount || 1} bloques listos</span>
        </div>`;
    } else if (kind === 'storyboard' && beats.length > 0) {
      bodyHtml = `
        <ol class="fc-tlc-beats">
          ${beats.slice(0, 4).map((b, i) => `<li><span>0${i + 1}</span><strong>${escapeHtml(b?.title || `Acto ${i + 1}`)}</strong></li>`).join('')}
        </ol>`;
    } else if (kind === 'clips' || kind === 'montage') {
      const pct = sceneCount > 0 ? Math.min(100, Math.round((syncedCount / sceneCount) * 100)) : 50;
      bodyHtml = `
        <div class="fc-tlc-progress-box">
          <div class="fc-tlc-progress-meta">
            <span>Tomas Ciro 9:16</span>
            <strong>${syncedCount}/${sceneCount || '?'}</strong>
          </div>
          <div class="fc-tlc-bar"><span style="width:${pct}%"></span></div>
          <span class="fc-tlc-sub">${escapeHtml(p.subtitle || 'Ensamblando escenas en línea de tiempo')}</span>
        </div>`;
    } else {
      bodyHtml = `
        <div class="fc-tlc-empty">
          <p>Inicia <strong>01 Investigación</strong> o redacta tu guion en Bento para encender la línea 9:16.</p>
        </div>`;
    }

    let footerHtml = '';
    if (errorOffice) {
      footerHtml = `<div class="fc-tlc-footer is-error"><span>!</span><strong>Atención · ${escapeHtml(errorOffice.spec.shortName)}</strong></div>`;
    } else if (activeOffice) {
      footerHtml = `<div class="fc-tlc-footer is-active"><span class="fc-tlc-dot"></span><strong>En curso · ${escapeHtml(activeOffice.spec.shortName)}</strong></div>`;
    } else if (nextOffice) {
      const step = STATION_STEP_NUMBER[nextOffice.id] || '';
      footerHtml = `<div class="fc-tlc-footer is-next"><span>SIGUIENTE</span><strong>${step} ${escapeHtml(nextOffice.spec.shortName)} →</strong></div>`;
    } else {
      footerHtml = `<div class="fc-tlc-footer is-done"><span>✓</span><strong>${summary.completedOffices}/8 estaciones listas</strong></div>`;
    }

    card.innerHTML = `
      <div class="fc-tlc-top">
        <span class="fc-tlc-pill is-${stagePill.tone}">${stagePill.text}</span>
        ${pillarLabel ? `<span class="fc-tlc-pillar">${escapeHtml(pillarLabel)}</span>` : ''}
      </div>
      <h4 class="fc-tlc-title">${escapeHtml(title)}</h4>
      ${metrics.length ? `<div class="fc-tlc-metrics">${metrics.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}</div>` : ''}
      ${bodyHtml}
      ${footerHtml}
    `;
  }

  renderDeliverable() {
    if (!this.deliverableCard) return;
    const {previewState,completedDeliverable}=this.orchestrator;
    const deliv = previewState.kind==='preview' ? previewState : completedDeliverable;
    if (!deliv?.videoUrl) {
      this.deliverableCard.hidden = true;
      if (this._lastDeliverableKey) this.deliverableCard.innerHTML = '';
      this._lastDeliverableKey = '';
      return;
    }

    const key = JSON.stringify({
      url: deliv.videoUrl,
      cover: deliv.coverUrl,
      tiktokMdUrl: deliv.tiktokMdUrl,
    });
    if (key === this._lastDeliverableKey) return;
    this._lastDeliverableKey = key;

    this.deliverableCard.innerHTML = `
      <a class="btn btn-secondary btn-xs" href="${escapeHtml(deliv.videoUrl)}&amp;download=1" download>Descargar MP4</a>
      ${deliv.coverUrl ? `<a class="btn btn-secondary btn-xs" href="${escapeHtml(deliv.coverUrl)}&amp;download=1" download>Portada PNG</a>` : ''}
      ${deliv.tiktokMdUrl
        ? `<a class="btn btn-secondary btn-xs" href="${escapeHtml(deliv.tiktokMdUrl)}" download="descripcion.txt">Descripción TXT</a>`
        : ''}
      <button type="button" class="btn btn-ghost btn-xs" id="fc-open-bento-final-btn">Ver en Bento</button>
    `;
    this.deliverableCard.hidden = false;
    this.deliverableCard.querySelector('#fc-open-bento-final-btn')?.addEventListener('click', () => {
      if (typeof this.onOpenBentoStage === 'function') {
        this.onOpenBentoStage('postproduccion');
      }
    });
  }

  renderOfficeActions() {
    const office = this.orchestrator.offices.get(this.selectedOfficeId);
    const delivering = office?.state === OFFICE_STATES.COMPLETED &&
      !this._reducedMotion.matches && this.hasOfficeDelivery(office.id);
    this._deliveringOfficeId = delivering ? office.id : null;
    const recommendedNextId = getRecommendedNextOfficeId(this.orchestrator);
    const isNext = Boolean(office && office.id === recommendedNextId);
    const stateLabel = office
      ? (delivering ? 'Enviando paquetes' : isNext ? 'Siguiente paso' : (STATE_LABELS[office.state] || office.state))
      : '';
    const pct = office ? Math.round(office.progress * 100) : 0;

    if (this.officeActions) {
      this.officeActions.hidden = !office;
      if (this.openOfficeButton) this.openOfficeButton.hidden = !office;
      if (this.retryOfficeButton) {
        this.retryOfficeButton.hidden = office?.state !== OFFICE_STATES.ERROR || !office.retryAction;
      }
      if (office && this.officeActionStatus) {
        this.officeActionStatus.textContent = `${office.spec.shortName} · ${stateLabel} · ${pct}%`;
      }
    }

    if (this.officePopover) {
      this.officePopover.hidden = !office;
      if (office) {
        const tone = office.state === OFFICE_STATES.COMPLETED
          ? 'done'
          : isOfficeWorking(office.state)
            ? 'active'
            : office.state === OFFICE_STATES.ERROR
              ? 'error'
              : isNext
                ? 'next'
                : 'idle';
        this.officePopover.dataset.state = tone;
        if (this.officePopStep) this.officePopStep.textContent = STATION_STEP_NUMBER[office.id] || '00';
        if (this.officePopName) this.officePopName.textContent = office.spec.name || office.spec.shortName;
        if (this.officePopBadge) {
          this.officePopBadge.textContent = stateLabel;
          this.officePopBadge.dataset.state = tone;
        }
        if (this.officePopPct) this.officePopPct.textContent = `${pct}%`;
        if (this.officePopDetail) {
          this.officePopDetail.textContent = office.statusDetail || office.spec.subtitle || '';
        }
        if (this.officePopBentoBtn) this.officePopBentoBtn.hidden = false;
        if (this.officePopRetryBtn) {
          this.officePopRetryBtn.hidden = office.state !== OFFICE_STATES.ERROR || !office.retryAction;
        }
      }
    }
  }

  destroy() {
    for (const unsub of this._unsubs) unsub();
    this._trackPulses.clear();
  }
}
