/**
 * LivePipelineAdapter — Conector de SOLO LECTURA para Modo Pipeline Real.
 *
 * Traduce el payload real del servidor (/api/fabrica/projects/:id/status,
 * proyecto y episodio) a estados y diffs reales sobre OrchestratorEngine.
 *
 * Regla de integridad: JAMÁS inventa progreso ni marca una etapa como lista
 * si no existe respaldo real en el proyecto / telemetría.
 */

import { OFFICE_STATES, isOfficeWorking } from './catalog.js';

import { buildAssemblyScenes, layerSegments } from './scene-navigation.js';

function stageMapFromStatus(fabricaStatus) {
  const map = new Map();
  const list = Array.isArray(fabricaStatus?.stages) ? fabricaStatus.stages : [];
  for (const st of list) {
    const key = st?.id || st?.key;
    if (key) map.set(key, st);
  }
  return map;
}

export function deriveOfficeSnapshots({ project, fabricaStatus, voiceOffsets }) {
  const stages = stageMapFromStatus(fabricaStatus);
  const telemetry = fabricaStatus?.telemetry || {};
  const activeOp = telemetry?.activeOp || null;
  const activeOps = telemetry?.activeOps && typeof telemetry.activeOps === 'object' ? telemetry.activeOps : {};
  const activeStage = activeOp?.stage || '';
  const opForStage = (st) => activeOps[st] || (activeStage === st ? activeOp : null);
  const overview = fabricaStatus?.episodeOverview || {};

  const cuts=(overview.sequences||[]).map(({startMs,endMs,intent},index)=>({
    id:String(index+1),startSec:startMs/1000,endSec:endMs/1000,title:intent,
  }));
  const editorial={cuts,audioSummary:{sfxCount:overview.tracks||0}};
  const beats=cuts;
  const flow = fabricaStatus?.flow || {};
  const render = fabricaStatus?.render || {};
  const stats = project?.stats || {};

  const scriptText = String(project?.scriptText || '').trim();
  const wordCount = Number(stats.wordCount || (scriptText ? scriptText.split(/\s+/).filter(Boolean).length : 0));
  const sceneCount = Number(stats.sceneCount || flow.scenes?.length || 0);
  const bpScenes = Array.isArray(project?.blueprint?.escenas) ? project.blueprint.escenas : [];
  const bpFlowCount = bpScenes.length ? bpScenes.filter(sc => sc && sc.needsFlow !== false).length : null;
  const flowRequiredCount = Array.isArray(flow.scenes)
    ? flow.scenes.filter(sc => sc && sc.needsFlow !== false).length
    : Number.isFinite(Number(stats.flowSceneCount))
      ? Number(stats.flowSceneCount)
      : bpFlowCount !== null
        ? bpFlowCount
        : sceneCount;
  const visualSceneCount = Number.isFinite(Number(stats.visualSceneCount))
    ? Number(stats.visualSceneCount)
    : Math.max(0, sceneCount - flowRequiredCount);
  const flowClipCount = Array.isArray(flow.scenes) && flow.scenes.length
    ? flow.scenes.filter(scene => scene && scene.needsFlow !== false && (scene.status === 'ready' || scene.synced)).length
    : Number(stats.syncedSceneCount || 0);
  const syncedSceneCount = Number(stats.syncedSceneCount || flowClipCount);
  const voiceStage = stages.get('voice');

  const flowStage = stages.get('flow');
  const montageStage = stages.get('montage');

  const creative=fabricaStatus?.delivery==='creative';

  const voiceReady =
    voiceStage?.status === 'ready' ||
    Boolean(project?.masterWavFileName && sceneCount > 0 && !project?.localDirty);
  const storyReady=Boolean(overview.hasTimeline || overview.animaticUrl || overview.opening || stages.get('direction')?.status==='ready');
  const optional=storyReady && overview.presenter===false;
  const flowReady =
    flowStage?.status === 'ready' ||
    (flowRequiredCount > 0
      ? flowClipCount >= flowRequiredCount
      : Boolean(voiceReady && storyReady && visualSceneCount > 0));
  const montageReady =
    montageStage?.status === 'ready' ||
    Boolean(project?.sessionMeta?.finalVideo?.fileName || stats.previewVideoUrl);
  const directionReady=stages.get('production')?.status==='ready';
  const assetItems=overview.assetItems||[];
  const sceneFiles=overview.sceneFiles||[];
  const assetsReady=directionReady && (overview.hasTimeline || cuts.length>0);
  const renderReady=Boolean(!project?.localDirty && render.status==='ready' && render.url);
  const preview=fabricaStatus?.preview;
  const creativeCut=!project?.localDirty && !renderReady && preview?.status==='ready' && preview.url ? preview : null;
  const deliverables=renderReady || creativeCut ? overview.deliverables||{} : {};
  const steps = Array.isArray(telemetry.steps) ? telemetry.steps : [];
  const stepsByStage = (stageKey) =>
    steps
      .filter((s) => s && s.stage === stageKey)
      .slice(-6)
      .map((s) => ({
        id: s.stepKey || s.label || String(s.at),
        label: s.label || s.stepKey || stageKey,
        status: ['error', 'failed', 'interrupted'].includes(s.status) ? 'error' : 'done',
        at: s.at || Date.now(),
      }));

  // 1. Historia y Guion (Etapa 0 Investigación + Guion maestro)
  const researchSnap = fabricaStatus?.research || null;
  const researchAudit = creative ? null : fabricaStatus?.stageAudits?.research;
  const storyScriptSnap = (() => {
    const resOp = opForStage('research');
    if (resOp) {
      return {
        state: OFFICE_STATES.ACTIVE,
        progress: 0.55,
        detail: resOp.detail || resOp.label || 'Investigando tema, fuentes y redactando guion (Etapa 0)',
        activeWorkers: 4,
        materialCount: Number(researchSnap?.sourcesCount || 0),
        tasks: [
          ...stepsByStage('research'),
          { id: 'research.active', label: resOp.label || 'Investigación y guion en curso', status: 'running' },
        ],
      };
    }
    if (researchSnap?.present && researchAudit?.applicable && researchAudit.status === 'fail') {
      return {
        state: OFFICE_STATES.ERROR,
        progress: 0.8,
        detail: `Gate 0 rechazó el borrador (intento ${researchAudit.attempt || 1}/${researchAudit.maxAttempts || 2})`,
        activeWorkers: 2,
        materialCount: Number(researchSnap.sourcesCount || 1),
        tasks: [
          ...stepsByStage('research'),
          { id: 'research.gate0.fail', label: researchAudit.summary || 'Ajustes requeridos por Subcerebro 1', status: 'error' },
        ],
      };
    }
    if (researchSnap?.present && (researchSnap.status === 'drafting' || (researchAudit?.applicable && !researchAudit.passed))) {
      return {
        state: OFFICE_STATES.ACTIVE,
        progress: 0.78,
        detail: creative ? 'Preparando guion para el corte creativo' : `Borrador listo · ${researchSnap.sourcesCount || 0} fuentes · ${researchSnap.wordCount || wordCount} pal · esperando Gate 0`,
        activeWorkers: 3,
        materialCount: Number(researchSnap.sourcesCount || 1),
        tasks: [
          ...stepsByStage('research'),
          { id: 'research.draft', label: creative ? 'Guion en preparación' : `Borrador guardado (${researchSnap.wordCount || wordCount} pal · pendiente Gate 0)`, status: 'running' },
        ],
      };
    }
    if (!scriptText) {
      return {
        state: OFFICE_STATES.IDLE,
        progress: 0,
        detail: 'Sin investigación ni guion redactado aún',
        activeWorkers: 1,
        materialCount: 0,
        tasks: [],
      };
    }
    if (project?.localDirty) {
      return {
        state: OFFICE_STATES.ACTIVE,
        progress: 0.65,
        detail: `Editando guion (${wordCount} palabras sin sellar)`,
        activeWorkers: 3,
        materialCount: 0,
        tasks: [{ id: 'script.edit', label: `Guion en edición (${wordCount} pal.)`, status: 'running' }],
      };
    }
    if (researchSnap?.present) {
      const srcCount = Number(researchSnap.sourcesCount || 0);
      const estSec = Math.round(Number(researchSnap.estimatedDurationSec || 0));
      const dedupLabel = creative ? 'Guion creativo' : researchSnap.dedupVerdict === 'clear' ? 'Tema inédito' : 'Ángulo verificado';
      const isStale = researchSnap.status === 'stale';
      return {
        state: OFFICE_STATES.COMPLETED,
        progress: 1,
        detail: `${dedupLabel} · ${srcCount} fuentes · ${wordCount} pal${estSec ? ` (~${estSec}s)` : ''}${isStale ? ' · editado en 1. Voz' : ''}`,
        activeWorkers: 3,
        materialCount: Math.max(2, srcCount),
        tasks: [
          ...stepsByStage('research'),
          { id: 'research.pillar', label: `Pilar: ${researchSnap.pillar || 'editorial'} · ${srcCount} fuentes`, status: 'done' },
          { id: 'script.sealed', label: `${wordCount} palabras${estSec ? ` (~${estSec}s)` : ''} listas para 1. Voz`, status: 'done' },
        ],
      };
    }
    return {
      state: OFFICE_STATES.COMPLETED,
      progress: 1,
      detail: `Guion sellado · ${wordCount} palabras`,
      activeWorkers: 3,
      materialCount: 1,
      tasks: [{ id: 'script.sealed', label: `${wordCount} palabras listas`, status: 'done' }],
    };
  })();

  // 2. Voz y Audio
  const voiceAudioSnap = (() => {
    const voiceOp = opForStage('voice');
    if (voiceOp) {
      return {
        state: OFFICE_STATES.ACTIVE,
        progress: 0.55,
        detail: voiceOp.detail || voiceOp.label || 'Generando voz maestra 1.0x y segmentos',
        activeWorkers: 4,
        materialCount: 0,
        tasks: [...stepsByStage('voice'), { id: 'voice.active', label: voiceOp.label || 'Locución en proceso', status: 'running' }],
      };
    }
    if (voiceStage?.status === 'error') {
      return {
        state: OFFICE_STATES.ERROR,
        progress: 0.25,
        detail: voiceStage.detail || 'Error en generación de voz',
        activeWorkers: 2,
        materialCount: 0,
        retryAction: 'refresh',
        tasks: stepsByStage('voice'),
      };
    }
    if (voiceReady) {
      const sfxCount = Number(editorial?.audioSummary?.sfxCount || 0);
      const dur = Number(fabricaStatus?.voiceTiming?.durationSec || stats.durationSec || 0);
      return {
        state: OFFICE_STATES.COMPLETED,
        progress: 1,
        detail: `Master 1.0x · ${dur.toFixed(1)}s · ${sceneCount} escenas${sfxCount ? ` + ${sfxCount} SFX` : ''}`,
        activeWorkers: Math.min(5, Math.max(3, Math.ceil(sceneCount / 2))),
        materialCount: sceneCount,
        tasks: stepsByStage('voice').length
          ? stepsByStage('voice')
          : [{ id: 'voice.ready', label: `WAV maestro ${dur.toFixed(1)}s`, status: 'done' }],
      };
    }
    return {
      state: OFFICE_STATES.IDLE,
      progress: 0,
      detail: 'Esperando guion sellado para generar voz 1.0x',
      activeWorkers: 2,
      materialCount: 0,
      tasks: [],
    };
  })();

  function snapshot(key,ready,detail,count=0){
    const op=opForStage(key);
    const failed=!op&&['error','failed'].includes(stages.get(key)?.status || (key==='render'?render.status:null));
    const state=failed?OFFICE_STATES.ERROR:op?OFFICE_STATES.ACTIVE:ready?OFFICE_STATES.COMPLETED:OFFICE_STATES.IDLE;
    return {state,progress:ready?1:0,activeWorkers:op?1:0,detail:op?.detail||op?.label||(failed?render.message:null)||detail,materialCount:count,tasks:stepsByStage(key),retryAction:failed?'render':undefined};
  }
  const storyDetail = overview.animaticUrl ? 'Animático aprobado · ' + overview.style
    : overview.opening ? 'Apertura ' + overview.opening + ' · ' + overview.style : storyReady?'Dirección · '+overview.style:'Dirección creativa';
  const visualStorySnap=snapshot('direction',storyReady,storyDetail,storyReady?1:0);
  // 4. Generación Flow
  const flowGenSnap = (() => {
    const ratio = flowRequiredCount > 0 ? flowClipCount / flowRequiredCount : 0;
    const rejectedScenes = Array.isArray(flow.scenes)
      ? flow.scenes.filter(scene => scene.status === 'missing_video')
      : [];
    const needsReview = flowStage?.status === 'error' || rejectedScenes.length > 0;
    const flowOp = opForStage('flow');
    if (flowOp || (!needsReview && flowRequiredCount > 0 && flowClipCount > 0 && flowClipCount < flowRequiredCount)) {
      return {
        state: OFFICE_STATES.ACTIVE,
        progress: Math.max(0.15, ratio),
        detail: (flowOp && (flowOp.detail || flowOp.label)) || `Sincronizando clips Flow (${flowClipCount}/${flowRequiredCount})`,
        activeWorkers: Math.min(6, Math.max(3, Math.ceil(Math.max(1, flowRequiredCount) / 1.5))),
        materialCount: flowClipCount,
        tasks: [
          ...stepsByStage('flow'),
          { id: 'flow.progress', label: `${flowClipCount}/${flowRequiredCount} escenas validadas`, status: 'running' },
        ],
      };
    }
    if (needsReview) {
      const missingDetail = rejectedScenes.map(scene =>
        scene.missingReason ? `Escena ${scene.scene}: ${scene.missingReason}` : `Escena ${scene.scene} sin toma`
      ).join(' · ');
      return {
        state: OFFICE_STATES.ERROR,
        progress: ratio,
        detail: flowStage?.detail || missingDetail || 'Fallo en toma Flow o gate fonético',
        activeWorkers: 3,
        materialCount: flowClipCount,
        retryAction: 'refresh',
        tasks: stepsByStage('flow'),
      };
    }
    if (flowReady) {
      const doneDetail =
        flowRequiredCount === 0
          ? '0/0 clips Flow requeridos (100% Modo: visual)'
          : visualSceneCount > 0
            ? `${flowClipCount}/${flowRequiredCount} clips de Ciro validados con wav2vec2 (${visualSceneCount} visual ahorrados)`
            : `${flowClipCount}/${flowRequiredCount} clips de Ciro validados con wav2vec2`;
      return {
        state: OFFICE_STATES.COMPLETED,
        progress: 1,
        detail: doneDetail,
        activeWorkers: Math.min(6, Math.max(3, Math.ceil(Math.max(1, flowRequiredCount) / 1.5))),
        materialCount: flowClipCount,
        tasks: stepsByStage('flow').length
          ? stepsByStage('flow')
          : [{ id: 'flow.ready', label: flowRequiredCount === 0 ? '0 clips requeridos (100% visual)' : `${flowClipCount} tomas aprobadas`, status: 'done' }],
      };
    }
    return {
      state: OFFICE_STATES.IDLE,
      progress: 0,
      detail: 'Esperando historia visual para lanzar oleadas Flow',
      activeWorkers: 2,
      materialCount: 0,
      tasks: [],
    };
  })();

  // 5. Montaje y Edición
  const montageSnap = (() => {
    const montageOp = opForStage('montage');
    if (montageOp) {
      return {
        state: OFFICE_STATES.ACTIVE,
        progress: 0.6,
        detail: montageOp.detail || montageOp.label || 'Uniendo tomas Flow sobre audio continuo 1.0x',
        activeWorkers: 4,
        materialCount: 0,
        tasks: stepsByStage('montage'),
      };
    }
    if (montageStage?.status === 'error') {
      return {
        state: OFFICE_STATES.ERROR,
        progress: 0.25,
        detail: montageStage.detail || 'Error al ensamblar raw.mp4',
        activeWorkers: 2,
        materialCount: 0,
        retryAction: 'refresh',
        tasks: stepsByStage('montage'),
      };
    }
    if (montageReady) {
      return {
        state: OFFICE_STATES.COMPLETED,
        progress: 1,
        detail: 'Montaje base raw.mp4 sincronizado a 1.0x',
        activeWorkers: 3,
        materialCount: 1,
        tasks: stepsByStage('montage').length
          ? stepsByStage('montage')
          : [{ id: 'montage.ready', label: 'raw.mp4 ensamblado', status: 'done' }],
      };
    }
    return {
      state: OFFICE_STATES.IDLE,
      progress: 0,
      detail: 'En espera de clips Flow completos',
      activeWorkers: 2,
      materialCount: 0,
      tasks: [],
    };
  })();

  const directionSnap=snapshot('production',directionReady,directionReady?(cuts.length?cuts.length+' secuencias':'Composición continua'):'En espera de composición',cuts.length);
  const assetsSnap=snapshot('assets',assetsReady,overview.tracks?overview.tracks+' pistas de sonido':'Recursos del episodio',assetItems.length);
  const reviewing=opForStage('review');
  const ready=renderReady || Boolean(creativeCut);
  const message=renderReady ? 'Listo para publicación' : creativeCut?.label || (creative ? 'Preparando corte creativo' : 'Revisión audiovisual pendiente');
  const renderQaSnap=snapshot(reviewing?'review':'render',ready,message,ready?1:0);
  const scenes = buildAssemblyScenes({ cuts, beats, voiceOffsets });
  const durationSec = Number(editorial?.durationSec || fabricaStatus?.voiceTiming?.durationSec ||
    stats.durationSec || scenes.at(-1)?.endSec || 0);

  return {
    offices: {
      story_script: storyScriptSnap,
      voice_audio: voiceAudioSnap,
      visual_story: visualStorySnap,
      flow_gen: optional?snapshot("flow",false,"Sin presentador"):flowGenSnap,
      montage_edit: optional?snapshot("montage",false,"Sin presentador"):montageSnap,
      direction: directionSnap,
      assets_remotion: assetsSnap,
      render_qa: renderQaSnap,
    },
    meta: {
      id: project?.id || null,
      name: project?.name || 'Proyecto sin nombre',
      durationSec,
      scenes,
      wordCount,
      sceneCount,
      syncedSceneCount,
      beatsCount: beats.length,
      cutsCount: cuts.length,
      assetsCount: assetItems.length,
      sfxCount: Number(editorial?.audioSummary?.sfxCount || 0),
    },
    derived: {
      scriptText,
      wordCount,
      research: researchSnap,
      sceneCount,
      syncedSceneCount,
      voiceReady,
      storyReady,
      flowReady,
      montageReady,
      directionReady,
      assetsReady,
      renderReady,
      renderUrl:renderReady ? render.url : null,
      creativeCut,
      animaticUrl: overview.animaticUrl || null,
      beats,
      scenes,
      voiceOffsets,
      durationSec,
      cuts,
      assetItems,
      sceneFiles,
      editorial,
      deliverables,
      flowScenes: Array.isArray(flow.scenes) ? flow.scenes : [],
      project,
    },
  };
}

function buildRealTimelineTracks(derived) {
  const {
    sceneCount,
    syncedSceneCount,
    voiceReady,
    storyReady,
    flowReady,
    montageReady,
    directionReady,
    renderReady,
    beats,
    assetItems,
    editorial,
    flowScenes,
  } = derived;

  const { scenes, voiceOffsets, durationSec, cuts: timedCuts } = derived;
  if (scenes.length && durationSec > 0) {
    const readySources = new Set(flowScenes
      .filter(scene => scene.status === 'ready' || scene.synced)
      .map(scene => Number(scene.scene)));
    const video = layerSegments(scenes, 'video', durationSec, {
      status: scene => renderReady || montageReady ? 'done'
        : storyReady || readySources.has(scene.voiceSceneNum) ? 'provisional' : 'pending',
    });
    const voices = voiceOffsets.map(voice => ({
      id: `voz:${voice.sceneNum}`, title: `Voz ${voice.sceneNum}`,
      startSec: voice.startSec, endSec: voice.endSec,
    }));
    const audio = voices.length ? layerSegments(voices, 'audio', durationSec, {
      status: voiceReady ? 'done' : 'pending',
    }) : [{
      id: 'voice', label: 'Voz del proyecto', status: voiceReady ? 'done' : 'pending',
      startPct: 0, widthPct: 100,
    }];
    const text = layerSegments(scenes, 'text', durationSec, {
      status: renderReady || directionReady ? 'done' : derived.wordCount > 0 ? 'provisional' : 'pending',
    });
    const graphics = [{
      id: 'assets', label: assetItems.length ? `${assetItems.length} recursos del proyecto` : 'Recursos del proyecto',
      status: assetItems.length ? directionReady ? 'done' : 'provisional' : 'pending',
      startPct: 0, widthPct: 100,
    }];
    const transitions = timedCuts.length ? layerSegments(scenes, 'transitions', durationSec, {
      status: renderReady || directionReady ? 'done' : 'provisional',
    }) : [];
    return { video, audio, text, graphics, transitions };
  }

  const totalSlots = Math.max(sceneCount || beats.length || 6, 1);
  const slotWidth = Math.max(4, Math.floor((96 / totalSlots) * 10) / 10);

  // 1. Pista Video
  const videoSegs = [];
  for (let i = 0; i < totalSlots; i++) {
    const flowSc = flowScenes[i];
    const hasFlow = Boolean(flowSc?.status === 'ready' || flowSc?.synced || i < syncedSceneCount);
    const status = renderReady || montageReady
      ? 'done'
      : hasFlow || storyReady
        ? 'provisional'
        : 'pending';
    const label = renderReady
      ? `E${i + 1}`
      : montageReady
        ? `R${i + 1}`
        : hasFlow
          ? `F${i + 1}`
          : storyReady
            ? `B${i + 1}`
            : `E${i + 1}`;
    videoSegs.push({
      id: `vid_${i + 1}`,
      label,
      status,
      startPct: Number((i * (98 / totalSlots) + 0.5).toFixed(2)),
      widthPct: Math.max(3, Number((slotWidth - 0.8).toFixed(2))),
    });
  }

  // 2. Pista Audio (Voz master 1.0x + conteo real de SFX sin solapar etiquetas)
  const sfxCount = Number(editorial?.audioSummary?.sfxCount || 0);
  const audioSegs = [
    {
      id: 'aud_voice_master',
      label: voiceReady
        ? `Voz Ciro 1.0x (${Number(editorial?.durationSec || 0).toFixed(1)}s)${sfxCount ? ` · ${sfxCount} SFX` : ''}`
        : 'Voz Ciro 1.0x pendiente',
      status: voiceReady ? 'done' : 'pending',
      startPct: 0.5,
      widthPct: 98,
    },
  ];

  // 3. Pista Investigación / Guion / Subtítulos
  const textSlots = Math.max(beats.length || totalSlots, 1);
  const textSegs = [];
  if (!beats.length && derived.research?.present) {
    const r = derived.research;
    const estSec = Math.round(Number(r.estimatedDurationSec || 0));
    textSegs.push({
      id: 'txt_stage0',
      label: `Etapa 0 · ${derived.wordCount} pal${estSec ? ` (~${estSec}s)` : ''} · ${r.sourcesCount || 0} fuentes`,
      status: r.status === 'ready' ? 'done' : 'provisional',
      startPct: 1,
      widthPct: 97,
    });
  } else {
    for (let i = 0; i < Math.min(textSlots, 12); i++) {
      const beat = beats[i];
      textSegs.push({
        id: `txt_${i + 1}`,
        label: beat?.title ? beat.title.slice(0, 18) : `Bloque ${i + 1}`,
        status: renderReady || directionReady ? 'done' : derived.wordCount > 0 ? 'provisional' : 'pending',
        startPct: Number((i * (98 / Math.min(textSlots, 12)) + 0.5).toFixed(2)),
        widthPct: Math.max(4, Number((96 / Math.min(textSlots, 12) - 1).toFixed(2))),
      });
    }
  }

  // 4. Pista de gráficos
  const gfxSegs = [];
  if (assetItems.length > 0) {
    const shown = Math.min(assetItems.length, 10);
    for (let i = 0; i < shown; i++) {
      const item = assetItems[i];
      gfxSegs.push({
        id: `gfx_${i + 1}`,
        label: item?.name || `Asset ${i + 1}`,
        status: renderReady || directionReady ? 'done' : 'provisional',
        startPct: Number((i * (96 / shown) + 1).toFixed(2)),
        widthPct: Math.max(5, Number((92 / shown - 1.2).toFixed(2))),
      });
    }
  } else {
    gfxSegs.push({
      id: 'gfx_pending',
      label: 'Recursos y capas de animación pendientes',
      status: 'pending',
      startPct: 1,
      widthPct: 96,
    });
  }

  // 5. Pista Dirección y Cortes
  const cuts = Array.isArray(editorial?.cuts) ? editorial.cuts : [];
  const dirSegs = [];
  if (cuts.length > 0) {
    const shown = Math.min(cuts.length, 12);
    for (let i = 0; i < shown; i++) {
      const c = cuts[i];
      dirSegs.push({
        id: `dir_${i + 1}`,
        label: c?.mode || c?.surface || `Corte ${i + 1}`,
        status: renderReady ? 'done' : directionReady ? 'done' : 'provisional',
        startPct: Number((i * (98 / shown) + 0.5).toFixed(2)),
        widthPct: Math.max(4, Number((96 / shown - 1).toFixed(2))),
      });
    }
  } else {
    dirSegs.push({
      id: 'dir_pending',
      label: directionReady ? 'Composición continua' : 'Cortes editoriales pendientes',
      status: directionReady ? 'done' : 'pending',
      startPct: 1,
      widthPct: 96,
    });
  }

  return {
    video: videoSegs,
    audio: audioSegs,
    text: textSegs,
    graphics: gfxSegs,
    transitions: dirSegs,
  };
}

function buildRealPreviewState(projectId, derived) {
  const {
    project,
    scriptText,
    wordCount,
    voiceReady,
    storyReady,
    montageReady,
    renderReady,
    beats,
    assetItems,
    flowScenes,
    deliverables,
  } = derived;

  const encodedId = encodeURIComponent(projectId || '');
  const finalVideoUrl = derived.renderUrl;
  const coverUrl = deliverables?.coverAvailable ? deliverables.coverUrl || `/api/fabrica/projects/${encodedId}/file?kind=cover` : null;
  const rawVideoUrl = project?.stats?.previewVideoUrl || null;
  const audioUrl = voiceReady && project?.masterWavFileName ? `/api/audio/${encodeURIComponent(project.masterWavFileName)}` : null;

  const base = {
    scriptExcerpt: scriptText.slice(0, 320),
    research: derived.research?.present
      ? {
          present: true,
          status: derived.research.status,
          mode: derived.research.mode,
          title: derived.research.title,
          pillar: derived.research.pillar,
          thesis: derived.research.thesis,
          sourcesCount: derived.research.sourcesCount || 0,
          targetMinutes: derived.research.targetMinutes ?? null,
          estimatedDurationSec: derived.research.estimatedDurationSec ?? null,
          dedupVerdict: derived.research.dedupVerdict || null,
          keyTerms: derived.research.keyTerms || [],
        }
      : null,
    audioUrl,
    videoUrl: finalVideoUrl || rawVideoUrl || null,
    coverUrl,
    coverStatus: deliverables?.coverAvailable ? 'ready' : deliverables?.coverStatus || 'missing',
    beats: beats.slice(0, 8),
    assets: assetItems.slice(0, 8),
    flowClips: flowScenes.slice(0, 8),
    tiktokMdUrl: deliverables?.tiktokMdAvailable ? deliverables.tiktokMdUrl || `/api/fabrica/projects/${encodedId}/file?kind=tiktok-md` : null,
  };

  if (renderReady && finalVideoUrl) {
    return {
      ...base,
      kind: 'final',
      title: project?.name || 'Video final renderizado',
      subtitle: 'Listo para publicación',
    };
  }
  if (derived.creativeCut) {
    return {
      ...base,
      kind: 'preview',
      title: project?.name || 'Modo creativo',
      subtitle: derived.creativeCut.label || 'Video terminado',
      videoUrl: derived.creativeCut.url,
    };
  }
  if (derived.animaticUrl) {
    return {
      ...base,
      kind: 'animatic',
      title: 'Animático aprobado',
      subtitle: 'Voz definitiva y sonido provisional · 540 × 960',
      videoUrl: derived.animaticUrl,
    };
  }
  if (montageReady && rawVideoUrl) {
    return {
      ...base,
      kind: 'montage',
      title: 'Montaje provisional sincronizado (raw.mp4)',
      subtitle: 'Tomas de Ciro ensambladas a 1.0x · esperando postproducción final',
    };
  }
  if (flowScenes.some((s) => s?.status === 'ready' || s?.synced)) {
    return {
      ...base,
      kind: 'clips',
      title: 'Clips Flow generándose',
      subtitle: `${derived.syncedSceneCount}/${derived.sceneCount} tomas de Ciro listas`,
    };
  }
  if (storyReady && beats.length > 0) {
    return {
      ...base,
      kind: 'storyboard',
      title: 'Dirección del episodio',
      subtitle: `${beats.length} secuencias en el montaje`,
    };
  }
  if (voiceReady && audioUrl) {
    return {
      ...base,
      kind: 'audio',
      title: 'Locución maestra 1.0x lista',
      subtitle: `${derived.sceneCount} bloques de audio listos`,
    };
  }
  if (wordCount > 0) {
    if (derived.research?.present) {
      const r = derived.research;
      const estSec = Math.round(Number(r.estimatedDurationSec || 0));
      return {
        ...base,
        kind: 'script',
        title: r.title || 'Investigación y guion (Etapa 0)',
        subtitle: `${r.pillar || 'editorial'} · ${r.sourcesCount || 0} fuentes · ${wordCount} pal${estSec ? ` (~${estSec}s)` : ''} · listo para 1. Voz`,
      };
    }
    return {
      ...base,
      kind: 'script',
      title: 'Estructura narrativa detectada',
      subtitle: `${wordCount} palabras en el guion · aún sin audio ni render`,
    };
  }
  return {
    ...base,
    kind: 'empty',
    title: 'Proyecto en preparación',
    subtitle: 'Inicia Etapa 0 (Investigación) o Etapa 1 (Voz) para despertar la fábrica.',
  };
}

export class LivePipelineAdapter {
  constructor(orchestrator) {
    this.orchestrator = orchestrator;
    this._lastProjectId = null;
    this._prevStates = new Map();
    this._prevRenderReady = false;
    this._readySources = new Set();
    this._liveBurstTimers = new Map();
  }

  reset() {
    this._lastProjectId = null;
    this._prevStates.clear();
    this._prevRenderReady = false;
    this._readySources = new Set();
    this._liveBurstTimers.clear();
  }

  /**
   * Alimenta tandas rápidas y densas de paquetes (hasta 3 grupos de 9 paquetes = 27
   * piezas listas por ciclo) mientras una oficina real está trabajando, sin superar
   * el tope de la bandeja (<= 3 sin despegar) para que al terminar se despeje en ~3s.
   */
  step(dtSec, now = Date.now(), { getPendingCount = null } = {}) {
    if (this.orchestrator.visualPaused) return;
    const clampedDt = Math.max(0, Math.min(0.25, Number(dtSec) || 0));
    if (clampedDt <= 0) return;

    for (const office of this.orchestrator.offices.values()) {
      if (!isOfficeWorking(office.state)) {
        this._liveBurstTimers.delete(office.id);
        continue;
      }
      const intervalSec = office.state === OFFICE_STATES.FINALIZING ? 0.5 : 0.28;
      const maxTrayQueue = office.state === OFFICE_STATES.FINALIZING ? 2 : 4;
      const prevElapsed = this._liveBurstTimers.get(office.id);
      const nextElapsed = prevElapsed === undefined ? intervalSec : prevElapsed + clampedDt;
      if (nextElapsed >= intervalSec) {
        // Mantiene la bandeja llena (hasta 4 tandas × 9 paquetes = 36 paquetes por oleada) sin acumular cola infinita
        const queuedOnTray = typeof getPendingCount === 'function' ? Number(getPendingCount(office.id) || 0) : 0;
        const slotsFree = Math.max(0, maxTrayQueue - queuedOnTray);
        if (slotsFree <= 0) {
          this._liveBurstTimers.set(office.id, intervalSec * 0.65);
          continue;
        }
        this._liveBurstTimers.set(office.id, 0);
        this.orchestrator.emitAsset(office.id, {
          count: Math.min(3, slotsFree),
          label: office.statusDetail || office.spec.shortName,
          timestamp: now,
        });
      } else {
        this._liveBurstTimers.set(office.id, nextElapsed);
      }
    }
  }

  /**
   * Ingesta estado real de solo lectura desde el dashboard Studio.
   */
  ingest({ project, fabricaStatus = null, documentsStatus = null, voiceOffsets = [], timestamp = Date.now() } = {}) {
    if (!project || !project.id) return null;

    const isInitialProjectLoad = this._lastProjectId !== project.id;
    if (isInitialProjectLoad) {
      this.reset();
      this._lastProjectId = project.id;
      this.orchestrator.resetProject({ id: project.id, name: project.name || 'Proyecto' });
    }

    const { offices, meta, derived } = deriveOfficeSnapshots({
      project,
      fabricaStatus,
      documentsStatus,
      voiceOffsets,
    });
    this.orchestrator.setProjectMeta(meta);
    if (!derived.renderReady) {
      this._prevRenderReady = false;
      this.orchestrator.completedDeliverable = null;
    }

    const readySources = new Set(derived.flowScenes
      .filter(scene => scene.status === 'ready' || scene.synced)
      .map(scene => Number(scene.scene)).filter(Number.isFinite));
    const newlyReady = [...readySources].filter(number => !this._readySources?.has(number));
    this._readySources = readySources;

    const officeOrder = [
      'story_script',
      'voice_audio',
      'visual_story',
      'flow_gen',
      'montage_edit',
      'direction',
      'assets_remotion',
      'render_qa',
    ];

    for (const officeId of officeOrder) {
      const snap = offices[officeId];
      const prev = this._prevStates.get(officeId);
      const office = this.orchestrator.offices.get(officeId);
      if (!office || !snap) continue;

      office.tasks = Array.isArray(snap.tasks) ? snap.tasks : [];

      if (snap.state === OFFICE_STATES.IDLE) {
        this.orchestrator.setOfficeIdle(officeId, { detail: snap.detail, timestamp });
      } else if (snap.state === OFFICE_STATES.ERROR) {
        if (
          !prev ||
          prev.state !== OFFICE_STATES.ERROR ||
          prev.detail !== snap.detail ||
          prev.retryAction !== (snap.retryAction || null)
        ) {
          this.orchestrator.failStage(officeId, {
            message: snap.detail,
            retryAction: snap.retryAction || null,
            timestamp,
          });
        }
      } else if (isOfficeWorking(snap.state)) {
        const deps = this.orchestrator.getDependencies(officeId);
        const fromOfficeId =
          prev?.state === OFFICE_STATES.IDLE
            ? deps.find((id) => offices[id]?.state === OFFICE_STATES.COMPLETED) || null
            : null;
        if (!isOfficeWorking(office.state) ||
          (office.state === OFFICE_STATES.FINALIZING && snap.state === OFFICE_STATES.ACTIVE)) {
          this.orchestrator.activateStage(officeId, {
            fromOfficeId,
            detail: snap.detail,
            activeWorkers: snap.activeWorkers,
            force: true,
            timestamp,
          });
        }
        this.orchestrator.updateProgress(officeId, {
          progress01: snap.progress,
          detail: snap.detail,
          activeWorkers: snap.activeWorkers,
          finalizing: snap.state === OFFICE_STATES.FINALIZING,
          timestamp,
        });
      }

      // Emite las piezas nuevas observadas desde la lectura anterior antes de cerrar la etapa.
      // El inventario histórico solo se refleja en la línea de tiempo.
      const wasWorking = isOfficeWorking(prev?.state);
      const newMaterials = snap.materialCount - (prev?.materialCount || 0);
      const canDeliver = isOfficeWorking(snap.state) || (wasWorking && snap.state === OFFICE_STATES.COMPLETED);
      if (prev && canDeliver && newMaterials > 0) {
        const maxBatch = snap.state === OFFICE_STATES.COMPLETED ? 2 : 6;
        const tagged = officeId === 'flow_gen' ? newlyReady.slice(0, Math.min(maxBatch, newMaterials))
          .map(number => meta.scenes.find(scene => scene.voiceSceneNum === number)).filter(Boolean) : [];
        for (const scene of tagged) {
          this.orchestrator.emitAsset(officeId, {
            count: 1, label: snap.detail, meta: { sceneId: scene.id }, timestamp,
          });
        }
        const remaining = Math.min(maxBatch, newMaterials) - tagged.length;
        if (remaining > 0) this.orchestrator.emitAsset(officeId, { count: remaining, label: snap.detail, timestamp });
      }

      if (snap.state === OFFICE_STATES.COMPLETED) {
        if (!prev || prev.state !== OFFICE_STATES.COMPLETED) {
          this.orchestrator.updateProgress(officeId, {
            progress01: 1,
            detail: snap.detail,
            activeWorkers: snap.activeWorkers,
            timestamp,
          });
          this.orchestrator.completeStage(officeId, {
            detail: snap.detail,
            autoActivateDependents: false,
            timestamp,
          });
        } else {
          office.statusDetail = snap.detail;
          office.activeWorkers = snap.activeWorkers;
        }
      }

      this._prevStates.set(officeId, {
        state: snap.state,
        detail: snap.detail,
        retryAction: snap.retryAction || null,
        materialCount: snap.materialCount,
      });
    }

    // Actualizar las 5 pistas reales de timeline
    const tracks = buildRealTimelineTracks(derived);
    for (const [trackId, segs] of Object.entries(tracks)) {
      this.orchestrator.replaceTrackSegments(trackId, segs, { timestamp });
    }

    // Actualizar previsualización progresiva honesta
    const preview = buildRealPreviewState(project.id, derived);
    this.orchestrator.setPreviewState(preview);

    // Emitir entrega final real solo cuando el MP4 final existe
    if (derived.renderReady && (!this._prevRenderReady || isInitialProjectLoad ||
        this.orchestrator.completedDeliverable?.videoUrl !== preview.videoUrl)) {
      this._prevRenderReady = true;
      this.orchestrator.completeVideoRender({
        videoUrl: preview.videoUrl,
        coverUrl: preview.coverUrl,
        coverStatus: preview.coverStatus,
        durationSec: meta.durationSec,
        title: meta.name,
        tiktokMdUrl: preview.tiktokMdUrl,
        timestamp,
      });
    }

    return this.orchestrator.getSnapshot();
  }
}
