const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const validateVoicePair = require('./lib/voice-pair.cjs');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const { masterVoicePcmBroadcast } = require('./lib/voice-mastering.cjs');
const voiceAlignment = require('./lib/voice-alignment.cjs');
const { applyBrandPronunciation } = require('./lib/brand-pronunciation.cjs');
const fabrica = require('../../packages/core/config.cjs');
const { handleFabricaRequest } = require('../../packages/core/http.cjs');
const productionCore = require('../../packages/core/projects.cjs');
const fileLock = require('../../packages/core/file-lock.cjs');
const projectTelemetry = require('../../packages/core/telemetry.cjs');
function parseRange(value, size) {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || !size || !match[1] && !match[2]) return false;
  let start, end;
  if (!match[1]) { const suffix = Number(match[2]); if (!Number.isSafeInteger(suffix) || suffix <= 0) return false; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] ? Number(match[2]) : size - 1; }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return false;
  return { start, end: Math.min(end, size - 1) };
}

// Load .env if present
const envPath = path.join(fabrica.root, '.env');
if (!process.env.VOZ_CIRO_DISABLE_DOTENV && fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

const PORT = process.env.PORT || 3456;
const HOST = process.env.HOST || '127.0.0.1';
function getDefaultGeminiApiKey() {
  return String(process.env.GEMINI_API_KEY || '').trim();
}
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUBLIC_DIR_REAL = fs.existsSync(PUBLIC_DIR) ? fs.realpathSync(PUBLIC_DIR) : path.resolve(PUBLIC_DIR);
const DATA_DIR = process.env.VOZ_CIRO_DATA_DIR || fabrica.studioData;
const VOICE_DIR = process.env.VOZ_CIRO_VOICE_DIR || fabrica.voiceRoot;
const CACHE_DIR = path.join(DATA_DIR, 'segment_cache');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

fs.mkdirSync(VOICE_DIR, {recursive: true});
const LOCAL_VOICES_FILE = path.join(VOICE_DIR, 'voices.json');
if (!fs.existsSync(LOCAL_VOICES_FILE)) {
  fs.writeFileSync(LOCAL_VOICES_FILE, JSON.stringify([], null, 2), 'utf8');
}

const VOICE_REGISTERS_SPEC = [
  {
    key: 'normal',
    label: '1. Normal (Locutor Humano Natural 1.0x)',
    displayName: 'Voz Ciro - Normal',
    micTip: 'A 15 cm del micrófono. Tono informativo, firme, claro y fluido.',
    defaultStyleEn: '',
    script:
      'Hoy analizamos cómo la inteligencia artificial está transformando por completo la tecnología y la seguridad digital en todo el mundo. ¿Realmente estamos preparados para lo que viene en los próximos años? Cuando revisamos los últimos resultados y comparamos cada modelo con precisión, descubrimos avances extraordinarios que antes parecían imposibles. La clave está en entender los datos, cuestionar cada detalle y tomar decisiones inteligentes a tiempo.',
  },
  {
    key: 'susurrando',
    label: '2. Susurrando (Íntimo / Reflexivo)',
    displayName: 'Voz Ciro - Susurrando',
    micTip: 'A 8-10 cm del micrófono (ligeramente de lado para no soplar la cápsula). Susurro real y tenso.',
    defaultStyleEn: 'Speak in a quiet, intimate, tense whisper close to the microphone while preserving natural vocal identity.',
    script:
      'Escúchame con mucha atención y no hagas ningún ruido ahora mismo... nadie puede enterarse de lo que acabamos de descubrir aquí adentro. Si damos un solo paso en falso, todo el sistema se activará antes de que logremos salir. Quédate muy cerca de mí, respira despacio... y espera mi señal para cruzar esa puerta.',
  },
  {
    key: 'triste',
    label: '3. Triste (Melancólico / Reflexivo)',
    displayName: 'Voz Ciro - Triste',
    micTip: 'A 12-15 cm del micrófono. Voz quebrada, pausada, con un suspiro natural de dolor.',
    defaultStyleEn: 'Speak in a somber, reflective, melancholic tone with gentle measured pauses while preserving natural vocal identity.',
    script:
      'A veces cuesta demasiado aceptar que todo terminó de esta manera... te juro que intenté cambiar el destino hasta el último segundo, pero ya no quedaba nada por hacer. Duele mirar atrás, recordar cada promesa que hicimos y sentir este vacío tan profundo. Ojalá el tiempo nos hubiera dado una oportunidad más para despedirnos.',
  },
  {
    key: 'alegre',
    label: '4. Alegre (Entusiasta / Cercano)',
    displayName: 'Voz Ciro - Alegre',
    micTip: 'A 15 cm del micrófono. Sonríe físicamente mientras hablas; energía alta y luminosa.',
    defaultStyleEn: 'Speak with warm, upbeat, smiling enthusiasm and bright conversational energy while preserving natural vocal identity.',
    script:
      '¡Qué increíble noticia acabamos de recibir hoy! Por fin logramos superar todas las metas que nos propusimos desde el primer día y el resultado quedó espectacular. ¿Te imaginas todo lo que vamos a construir a partir de este momento? Es emocionante ver cómo cada esfuerzo vale la pena cuando trabajas con tanta pasión, alegría y ganas de seguir creciendo.',
  },
  {
    key: 'riendo',
    label: '5. Riendo (Cómplice / Ameno)',
    displayName: 'Voz Ciro - Riendo',
    micTip: 'A 15-18 cm del micrófono. Empieza con una risa real y habla como contando algo muy gracioso.',
    defaultStyleEn: 'Speak with amused, lighthearted, playful laughter in the voice while preserving natural vocal identity.',
    script:
      '¡Jajaja! ¿En serio pensaron que nos íbamos a creer esa historia tan absurda? ¡No puedo dejar de reírme cada vez que recuerdo la cara que pusieron cuando descubrimos el truco! Jaja, te digo la verdad, fue el momento más divertido de toda la semana y todavía me da risa contarlo.',
  },
  {
    key: 'gritando',
    label: '6. Gritando (Enérgico / Firme)',
    displayName: 'Voz Ciro - Gritando',
    micTip: 'Aléjate a 25-30 cm del micrófono para no saturar. Proyecta desde el abdomen con fuerza e indignación.',
    defaultStyleEn: 'Speak with forceful, urgent, high-projection intensity from the diaphragm while preserving natural vocal identity.',
    script:
      '¡Basta ya de tantas mentiras y excusas! ¡Sabías perfectamente el peligro que corríamos y aun así decidiste ocultarlo hasta el final! ¡Traicionaste la confianza de todo nuestro equipo y destruiste años enteros de sacrificio en un solo segundo! ¡Ahora vas a tener que responder por cada una de tus decisiones!',
  },
];

const VOICE_REGISTER_KEY_RE = /^(normal|susurrando|triste|alegre|riendo|gritando)$/;
const ALLOWED_VOICE_REGISTER_KEYS = new Set(VOICE_REGISTERS_SPEC.map((r) => r.key));
const PROTECTED_STUDIO_DATA_FILES = new Set([
  'projects.json',
  'projects.json.lock',
  'voices_registry.json',
  'consent_saved.wav',
]);

function resolveActiveStudioWorkspaceRoots() {
  const resolvedDataDir = path.resolve(DATA_DIR);
  const repoRoot = path.resolve(fabrica.root);
  const defaultRepoProjectsRoot = path.join(repoRoot, 'projects');
  const cfgProjectsRoot = path.resolve(productionCore.cfg?.projectsRoot || fabrica.projectsRoot || defaultRepoProjectsRoot);
  const envProjectsRootRaw = String(process.env.FABRICA_PROJECTS_ROOT || '').trim();
  const envProjectsRoot = envProjectsRootRaw ? path.resolve(envProjectsRootRaw) : '';

  const isDataInDefaultProjects =
    resolvedDataDir === defaultRepoProjectsRoot ||
    resolvedDataDir.startsWith(defaultRepoProjectsRoot + path.sep);
  const isDataInCfgProjects =
    resolvedDataDir === cfgProjectsRoot ||
    resolvedDataDir.startsWith(cfgProjectsRoot + path.sep);

  if (envProjectsRoot && envProjectsRoot !== defaultRepoProjectsRoot) {
    return {
      isolatedDataOnly: false,
      projectsRoot: envProjectsRoot,
      episodesRoot: path.join(envProjectsRoot, 'episodes'),
      exportsRoot: process.env.VOZ_CIRO_EXPORT_DIR
        ? path.resolve(process.env.VOZ_CIRO_EXPORT_DIR)
        : path.join(envProjectsRoot, 'exports'),
      protectedRealProjectsRoots: [defaultRepoProjectsRoot],
    };
  }

  if (isDataInCfgProjects || (envProjectsRoot === defaultRepoProjectsRoot && isDataInDefaultProjects)) {
    return {
      isolatedDataOnly: false,
      projectsRoot: cfgProjectsRoot,
      episodesRoot: path.resolve(productionCore.cfg?.episodesRoot || path.join(cfgProjectsRoot, 'episodes')),
      exportsRoot: process.env.VOZ_CIRO_EXPORT_DIR
        ? path.resolve(process.env.VOZ_CIRO_EXPORT_DIR)
        : path.resolve(productionCore.cfg?.exportsRoot || path.join(cfgProjectsRoot, 'exports')),
      protectedRealProjectsRoots: [],
    };
  }

  const candidateParent = path.dirname(resolvedDataDir);
  const forbiddenRoots = [repoRoot, defaultRepoProjectsRoot, cfgProjectsRoot];
  const parentCollidesWithProtected = forbiddenRoots.some(
    (protectedRoot) =>
      candidateParent === protectedRoot ||
      protectedRoot.startsWith(candidateParent + path.sep) ||
      candidateParent.startsWith(defaultRepoProjectsRoot + path.sep),
  );
  const safeIsolatedRoot = parentCollidesWithProtected
    ? path.join(resolvedDataDir, '_isolated_projects')
    : candidateParent;

  return {
    isolatedDataOnly: true,
    projectsRoot: safeIsolatedRoot,
    episodesRoot: path.join(safeIsolatedRoot, 'episodes'),
    exportsRoot: process.env.VOZ_CIRO_EXPORT_DIR
      ? path.resolve(process.env.VOZ_CIRO_EXPORT_DIR)
      : path.join(safeIsolatedRoot, 'exports'),
    protectedRealProjectsRoots: [...new Set([defaultRepoProjectsRoot, cfgProjectsRoot])],
  };
}

function invalidateProjectManifestOnVoiceOrScriptChange(projectId) {
  if (!projectId || !/^[a-zA-Z0-9_-]{1,100}$/.test(String(projectId))) return false;
  const { projectsRoot } = resolveActiveStudioWorkspaceRoots();
  const manifestPath = path.join(projectsRoot, String(projectId), 'manifest.json');
  if (!fs.existsSync(manifestPath)) return false;
  let existingManifest = null;
  try {
    existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return false;
  }
  if (!existingManifest || typeof existingManifest !== 'object') return false;
  const hadRenderOrImport =
    Boolean(existingManifest.imported) ||
    Boolean(existingManifest.render?.status && existingManifest.render.status !== 'pending');
  const episodeHistory = Array.isArray(existingManifest.episodeHistory) ? [...existingManifest.episodeHistory] : [];
  if (existingManifest.episodeId && hadRenderOrImport) {
    episodeHistory.push({
      episodeId: existingManifest.episodeId,
      ...(existingManifest.imported ? { imported: existingManifest.imported } : {}),
      render: existingManifest.render || { status: 'pending' },
      replacedAt: new Date().toISOString(),
    });
  }
  const nextManifest = {
    ...existingManifest,
    revision: null,
    ...(episodeHistory.length ? { episodeHistory } : {}),
    flow: { scenes: [] },
    render: { status: 'pending' },
  };
  delete nextManifest.imported;
  delete nextManifest.preview;
  productionCore.atomic(manifestPath, nextManifest);
  return true;
}

function readLocalVoices() {
  try {
    const list = JSON.parse(fs.readFileSync(LOCAL_VOICES_FILE, 'utf8'));
    if (!Array.isArray(list)) return [];
    const hasNormal = list.some((v) => v && v.registerKey === 'normal');
    if (!hasNormal && list.length > 0 && !list[0].registerKey && !list[0].independent) {
      list[0].registerKey = 'normal';
    }
    return list;
  } catch {
    return [];
  }
}

function saveLocalVoice(voiceEntry) {
  const list = readLocalVoices();
  const filtered = list.filter(
    (v) => v.id !== voiceEntry.id && (!voiceEntry.registerKey || v.registerKey !== voiceEntry.registerKey)
  );
  if (voiceEntry.independent) filtered.push(voiceEntry);
  else filtered.unshift(voiceEntry);
  fs.writeFileSync(LOCAL_VOICES_FILE, JSON.stringify(filtered, null, 2), 'utf8');
  return filtered;
}

function normalizeEmotionRegisterKey(rawInput) {
  const s = String(rawInput || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!s) return 'normal';
  if (/\b(susurr|whisper|secreto|intimo|bajo|hushed)\b/.test(s)) return 'susurrando';
  if (/\b(grit|colera|furia|enoj|indign|shout|furious|outraged|scream)\b/.test(s)) return 'gritando';
  if (/\b(riend|risa| carcajad|divertid|humor|laugh|chuckl|amused)\b/.test(s)) return 'riendo';
  if (/\b(alegr|entusiast|sonrient|feliz|celebr|cheerful|upbeat|excited)\b/.test(s)) return 'alegre';
  if (/\b(trist|llor|melancol|quebrad|dolor|sob|cry|heartbroken)\b/.test(s)) return 'triste';
  if (['normal', 'susurrando', 'triste', 'alegre', 'riendo', 'gritando'].includes(s)) return s;
  return 'normal';
}

function resolveVoiceIdForRegister(registerKey, preferredVoiceId = 'auto') {
  const voices = readLocalVoices();
  const normKey = normalizeEmotionRegisterKey(registerKey);
  const spec = VOICE_REGISTERS_SPEC.find((r) => r.key === normKey) || VOICE_REGISTERS_SPEC[0];
  const preferredVoice =
    preferredVoiceId && preferredVoiceId !== 'auto'
      ? voices.find((v) => v && v.id === preferredVoiceId)
      : null;
  const dedicatedRegisterVoice =
    normKey !== 'normal'
      ? voices.find((v) => v && v.id && String(v.registerKey || v.register_key || '').toLowerCase() === normKey)
      : null;
  const normalVoice =
    preferredVoice ||
    voices.find((v) => v && v.id && String(v.registerKey || v.register_key || '').toLowerCase() === 'normal') ||
    voices[0];

  if (dedicatedRegisterVoice && !preferredVoice?.independent) {
    return {
      voiceId: dedicatedRegisterVoice.id,
      voiceName: dedicatedRegisterVoice.display_name || spec.displayName || `Voz Ciro — ${spec.label}`,
      registerKey: normKey,
      matchedRegister: true,
      defaultStyleEn: '',
    };
  }

  const unifiedVoiceId = normalVoice?.id || (preferredVoiceId && preferredVoiceId !== 'auto' ? preferredVoiceId : 'voice_vlep7gug981e');
  const baseName = normalVoice?.display_name || 'Voz Ciro — Normal';
  return {
    voiceId: unifiedVoiceId,
    voiceName:
      normKey === 'normal'
        ? baseName
        : `${baseName} · Matiz ${spec.label.replace(/^\d+\.\s*/, '')}`,
    registerKey: normKey,
    matchedRegister: normKey === 'normal',
    defaultStyleEn: normKey === 'normal' ? '' : (spec.defaultStyleEn || ''),
  };
}

function buildNaturalHumanStyleForScene(bMeta = {}, resolved = {}) {
  const normKey = normalizeEmotionRegisterKey(resolved?.registerKey || bMeta?.registro_voz || bMeta?.emocion_principal || 'normal');
  // Keep speech_metadata.style empty for default 'normal' register so modelo configurado preserves 100% of the reference voice's natural cadence and timbre.
  if (normKey !== 'normal' && !resolved?.matchedRegister && resolved?.defaultStyleEn) {
    return resolved.defaultStyleEn;
  }
  const rawTone = String(bMeta?.emocion?.intencion || bMeta?.tono_actuacion || '').trim().toLowerCase();
  if (!rawTone) return '';
  if (/\b(urgente|alerta|alarm)\b/.test(rawTone)) {
    return 'Speak with crisp, urgent journalistic focus while preserving natural vocal identity.';
  }
  if (/\b(reflexiv|pausad|solemn)\b/.test(rawTone)) {
    return 'Speak with calm, reflective weight while preserving natural vocal identity.';
  }
  if (/\b(sorprend|asombr|revel)\b/.test(rawTone)) {
    return 'Speak with controlled, revealing astonishment while preserving natural vocal identity.';
  }
  if (/\b(energic|contundent)\b/.test(rawTone)) {
    return 'Speak with firm, energetic conviction while preserving natural vocal identity.';
  }
  return '';
}

function buildTaggedCopyForRegister(cleanCopy, voiceId) {
  const text = String(cleanCopy || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return applyBrandPronunciation(text, voiceId);
}

function removeLocalVoice(voiceId) {
  const list = readLocalVoices().filter((v) => v.id !== voiceId);
  fs.writeFileSync(LOCAL_VOICES_FILE, JSON.stringify(list, null, 2), 'utf8');
  return list;
}

function getSessionStampFromWav(wavFileName) {
  return String(wavFileName || '')
    .replace(/^tts_voz_ciro_1x_fiel_/, '')
    .replace(/^tts_voz_ciro_/, '')
    .replace(/\.wav$/, '');
}

function getSessionMetaPath(wavFileName) {
  const stamp = getSessionStampFromWav(wavFileName);
  return path.join(DATA_DIR, `session_meta_${stamp}.json`);
}

function saveSessionMeta(wavFileName, metaObj) {
  const metaPath = getSessionMetaPath(wavFileName);
  productionCore.atomic(metaPath, metaObj);
  return metaObj;
}

function getBlueprintFileNameFromWav(wavFileName) {
  const stamp = getSessionStampFromWav(wavFileName);
  return `blueprint_voz_ciro_flow_${stamp}.json`;
}

function enrichFlowBlueprintWithVideoNames(blueprint, wavFileName, sessionMeta) {
  if (!blueprint || !Array.isArray(blueprint.escenas)) return blueprint;

  const takesByScene = sessionMeta?.takesByScene || {};
  const selectedTakeByScene = sessionMeta?.selectedTakeByScene || {};
  const totalScenes = blueprint.escenas.length;

  blueprint.titulo = shortenTitleOrSceneName(
    blueprint.titulo || blueprint.proyecto?.nombre || 'Proyecto Voz Ciro',
    'Proyecto Voz Ciro',
    5
  );
  blueprint.duracion_total_seg = blueprint.escenas.reduce((acc, sc) => acc + Number(sc.duracion_seg || 0), 0);
  blueprint.total_escenas = totalScenes;

  blueprint.escenas = blueprint.escenas.map((sc, idx) => {
    const scNum = Number(sc.escena || idx + 1);
    const scKey = String(scNum);
    const scPad = String(scNum).padStart(2, '0');
    const durSec = Number(sc.duracion_seg || 10);

    const takes = Array.isArray(takesByScene[scKey]) ? takesByScene[scKey] : [];
    const selId = selectedTakeByScene[scKey];
    const activeTake = takes.find((t) => t.takeId === selId) || takes[0] || null;

    const syncedVideoFileName = activeTake?.syncedVideoFileName || null;
    const origFlowName = activeTake?.origUploadName || activeTake?.origVideoFileName || null;
    const expectedOrActualVideoName =
      syncedVideoFileName || origFlowName || sc.nombre_video || `video_escena_${scPad}_${durSec}s.mp4`;

    const sceneObj = {
      escena: scNum,
      nombre_escena: shortenTitleOrSceneName(
        sc.nombre_escena || sc.funcion_narrativa || sc.rol || `Escena ${scNum}`,
        `Escena ${scNum}`,
        7
      ),
    };
    sceneObj.nombre_video = expectedOrActualVideoName;
    sceneObj.duracion_seg = durSec;
    if (Number.isFinite(Number(sc.duracion_ms))) {
      sceneObj.duracion_ms = Number(sc.duracion_ms);
    }
    if (Number.isInteger(sc.frame_count_24fps) && sc.frame_count_24fps > 0) {
      sceneObj.frame_count_24fps = sc.frame_count_24fps;
    }
    if (Number.isInteger(sc.flow_duracion_seg) && sc.flow_duracion_seg > 0) {
      sceneObj.flow_duracion_seg = sc.flow_duracion_seg;
    }
    if (typeof sc.needsFlow === 'boolean') {
      sceneObj.needsFlow = sc.needsFlow;
    }
    sceneObj.copy = sc.copy;
    if (sc.emocion_principal && sc.emocion_principal !== 'normal') {
      sceneObj.emocion_principal = normalizeEmotionRegisterKey(sc.emocion_principal);
    }
    if (sc.registro_voz && sc.registro_voz !== 'normal') {
      sceneObj.registro_voz = normalizeEmotionRegisterKey(sc.registro_voz);
    }
    if (sc.emocion && typeof sc.emocion === 'object') {
      sceneObj.emocion = sc.emocion;
    }
    if (Array.isArray(sc.palabras_enfasis) && sc.palabras_enfasis.length > 0) {
      sceneObj.palabras_enfasis = sc.palabras_enfasis;
    }
    if (sc.tiempos_voz_seg && typeof sc.tiempos_voz_seg === 'object') {
      sceneObj.tiempos_voz_seg = sc.tiempos_voz_seg;
    }
    if (Number.isFinite(Number(sc.palabras_finales))) {
      sceneObj.palabras_finales = Number(sc.palabras_finales);
    }
    if (Number.isFinite(Number(sc.silabas_finales))) {
      sceneObj.silabas_finales = Number(sc.silabas_finales);
    }
    if (Array.isArray(sc.sourceBeatIds) && sc.sourceBeatIds.length > 0) {
      sceneObj.sourceBeatIds = sc.sourceBeatIds;
    }
    if (typeof sc.storyMode === 'string' && sc.storyMode) {
      sceneObj.storyMode = sc.storyMode;
    }
    if (typeof sc.framingHint === 'string' && sc.framingHint) {
      sceneObj.framingHint = sc.framingHint;
    }
    if (typeof sc.sceneContentHash === 'string' && sc.sceneContentHash) {
      sceneObj.sceneContentHash = sc.sceneContentHash;
    }
    if (typeof sc.integerFitStatus === 'string' && sc.integerFitStatus) {
      sceneObj.integerFitStatus = sc.integerFitStatus;
    }
    if (typeof sc.tail_status === 'string' && sc.tail_status) {
      sceneObj.tail_status = sc.tail_status;
    }
    if (sc.ajuste_sugerido && typeof sc.ajuste_sugerido === 'object') {
      sceneObj.ajuste_sugerido = sc.ajuste_sugerido;
    }
    return sceneObj;
  });

  const allowedTopKeys = new Set([
    'titulo',
    'duracion_total_seg',
    'total_escenas',
    'analisis_fuente',
    'uniones',
    'storyPartition',
    'escenas',
  ]);
  for (const key of Object.keys(blueprint)) {
    if (!allowedTopKeys.has(key)) {
      delete blueprint[key];
    }
  }

  if (wavFileName) {
    const bpPath = path.join(DATA_DIR, getBlueprintFileNameFromWav(wavFileName));
    try {
      const nextJson = JSON.stringify(blueprint, null, 2);
      const currJson = fs.existsSync(bpPath) ? fs.readFileSync(bpPath, 'utf8') : '';
      if (nextJson !== currJson) {
        fs.writeFileSync(bpPath, nextJson, 'utf8');
      }
    } catch {
      // ignore write error
    }
  }

  return blueprint;
}

function sliceSceneWavs(wavFileName, blueprint) {
  const stamp = getSessionStampFromWav(wavFileName);
  const escenas = blueprint.escenas;
  const masterBuf = fs.readFileSync(path.join(DATA_DIR, wavFileName));
  const masterSamples = extractPcmFloat(masterBuf);
  const newSceneWavs = [];
  let cumSamples = 0;

  for (let i = 0; i < escenas.length; i++) {
    const sc = escenas[i];
    const scNum = Number(sc.escena || i + 1);
    const durSec = Number(sc.duracion_seg || 10);
    const sceneSamples =
      Number.isInteger(sc.frame_count_24fps) && sc.frame_count_24fps > 0
        ? sc.frame_count_24fps * Math.round(24000 / 24)
        : Math.round(durSec * 24000);
    const s0 = Math.max(0, cumSamples);
    const s1 =
      i === escenas.length - 1 && blueprint?.storyPartition
        ? masterSamples.length
        : Math.min(masterSamples.length, cumSamples + sceneSamples);
    const sliceSamples = masterSamples.slice(s0, s1);
    const sliceWavBuf = encodeWavBuf(sliceSamples, 24000, true);

    const scPad = String(scNum).padStart(2, '0');
    const durTag = Number.isInteger(durSec) ? `${durSec}s` : `${sc.frame_count_24fps || Math.round(durSec * 24)}f`;
    const spSuffix =
      typeof blueprint?.storyPartition?.storySha256 === 'string' && blueprint.storyPartition.storySha256.length >= 8
        ? `_sp${blueprint.storyPartition.storySha256.slice(0, 8)}`
        : '';
    const scFileName = `scene_wav_${stamp}${spSuffix}_escena_${scPad}_${durTag}.wav`;
    fs.writeFileSync(path.join(DATA_DIR, scFileName), sliceWavBuf);

    const startSec = cumSamples / 24000;
    const endSec = s1 / 24000;
    newSceneWavs.push({
      escena: scNum,
      duracion_seg: durSec,
      ...(Number.isFinite(Number(sc.duracion_ms)) ? { duracion_ms: Number(sc.duracion_ms) } : {}),
      ...(typeof sc.needsFlow === 'boolean' ? { needsFlow: sc.needsFlow } : {}),
      inicio_global_seg: Number(startSec.toFixed(3)),
      fin_global_seg: Number(endSec.toFixed(3)),
      fileName: scFileName,
      ...(blueprint.storyPartition?.presenterVersion === 1 ? {sha256: productionCore.hash(sliceWavBuf)} : {}),
      url: `/history/${encodeURIComponent(scFileName)}`,
    });

    cumSamples += sceneSamples;
  }

  return newSceneWavs;
}

function ensureSessionSceneWavsAndMeta(wavFileName, blueprint, forceReslice = false) {
  const stamp = getSessionStampFromWav(wavFileName);
  const metaPath = getSessionMetaPath(wavFileName);
  let meta = {
    stamp,
    masterWavFileName: wavFileName,
    sceneWavs: [],
    takesByScene: {},
    selectedTakeByScene: {},
    finalVideo: null,
  };

  if (fs.existsSync(metaPath)) {
    try {
      const loaded = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      meta = {
        ...meta,
        ...loaded,
        takesByScene: loaded.takesByScene || {},
        selectedTakeByScene: loaded.selectedTakeByScene || {},
      };
    } catch {
      // fallback to fresh meta
    }
  }

  let dirty = false;
  const escenas = Array.isArray(blueprint?.escenas) ? blueprint.escenas : [];
  const masterWavPath = path.join(DATA_DIR, wavFileName);

  // 1. Ensure isolated per-scene WAV files exist on disk for every scene in the blueprint
  if (escenas.length > 0 && fs.existsSync(masterWavPath)) {
    const needSlice =
      forceReslice ||
      !Array.isArray(meta.sceneWavs) ||
      meta.sceneWavs.length !== escenas.length ||
      meta.sceneWavs.some((sw) => !sw.fileName || !fs.existsSync(path.join(DATA_DIR, sw.fileName)));

    if (needSlice) {
      try {
        meta.sceneWavs = sliceSceneWavs(wavFileName, blueprint);
        dirty = true;
      } catch {
        // ignore slice error
      }
    }
  }

  // 2. Prune any takes whose video file was removed and ensure a valid selectedTakeByScene
  for (const [scKey, takesArr] of Object.entries(meta.takesByScene || {})) {
    if (!Array.isArray(takesArr)) continue;
    const validTakes = takesArr.filter(
      (t) => t && t.syncedVideoFileName && fs.existsSync(path.join(DATA_DIR, t.syncedVideoFileName))
    );
    if (validTakes.length !== takesArr.length) {
      meta.takesByScene[scKey] = validTakes;
      dirty = true;
    }
    const currentSel = meta.selectedTakeByScene[scKey];
    if (validTakes.length > 0 && !validTakes.some((t) => t.takeId === currentSel)) {
      const best = [...validTakes].sort((a, b) => (b.fluidezPct || 0) - (a.fluidezPct || 0))[0];
      meta.selectedTakeByScene[scKey] = best.takeId;
      dirty = true;
    } else if (validTakes.length === 0 && currentSel) {
      delete meta.selectedTakeByScene[scKey];
      dirty = true;
    }
  }

  if (meta.finalVideo?.fileName && !fs.existsSync(path.join(DATA_DIR, meta.finalVideo.fileName))) {
    meta.finalVideo = null;
    dirty = true;
  }

  if (dirty || (!fs.existsSync(metaPath) && escenas.length > 0)) {
    saveSessionMeta(wavFileName, meta);
  }

  if (blueprint && escenas.length > 0 && wavFileName) {
    enrichFlowBlueprintWithVideoNames(blueprint, wavFileName, meta);
  }

  return meta;
}

function listHistoryFiles() {
  try {
    return fs
      .readdirSync(DATA_DIR)
      .filter((f) => f.startsWith('tts_voz_ciro_') && f.endsWith('.wav'))
      .map((f) => {
        const full = path.join(DATA_DIR, f);
        const stat = fs.statSync(full);
        const durationSec = Math.max(0, (stat.size - 44) / (24000 * 2));
        let blueprint = null;
        let blueprintFileName = null;
        let sessionMeta = null;
        if (f.startsWith('tts_voz_ciro_1x_fiel_')) {
          const bpName = f.replace(/^tts_voz_ciro_1x_fiel_/, 'blueprint_voz_ciro_flow_').replace(/\.wav$/, '.json');
          const bpPath = path.join(DATA_DIR, bpName);
          if (fs.existsSync(bpPath)) {
            try {
              blueprint = JSON.parse(fs.readFileSync(bpPath, 'utf8'));
              blueprintFileName = bpName;
              sessionMeta = readSessionMeta(f);
            } catch {}
          }
        }
        return {
          fileName: f,
          createdAt: stat.mtime.toISOString(),
          durationSec,
          sizeKb: Math.round(stat.size / 1024),
          blueprintFileName,
          blueprint,
          sceneWavs: sessionMeta?.sceneWavs || [],
          sessionMeta,
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 50);
  } catch {
    return [];
  }
}

// ============================================================================
// PROJECT STUDIO PERSISTENCE (projects.json)
// ============================================================================
const PROJECTS_FILE = path.join(DATA_DIR, 'projects.json');
const PROJECTS_LOCK_FILE = `${PROJECTS_FILE}.lock`;

function withProjectsLockSync(action, fn) {
  return fileLock.withFileLockSync(
    PROJECTS_LOCK_FILE,
    { action, timeoutMs: 5000, reentrant: true, coordinationRoot: DATA_DIR },
    fn,
  );
}

function readProjectsRaw() {
  try {
    const data = JSON.parse(fs.readFileSync(PROJECTS_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeProjectsRaw(list) {
  productionCore.atomic(PROJECTS_FILE, list);
  return list;
}

function readSessionMeta(wavFileName) {
  const fallback = { masterWavFileName: wavFileName, sceneWavs: [], takesByScene: {}, selectedTakeByScene: {}, finalVideo: null, documents: [] };
  try { return { ...fallback, ...JSON.parse(fs.readFileSync(getSessionMetaPath(wavFileName), 'utf8')) }; }
  catch { return fallback; }
}

function sessionFingerprint(blueprint, meta) {
  return crypto.createHash('sha256').update(JSON.stringify({
    revision: meta.revision || meta.masterWavFileName,
    scenes: (blueprint?.escenas || []).map(s => [
      s.escena,
      s.copy,
      s.duracion_seg,
      s.voice_id,
      s.needsFlow === false ? null : meta.selectedTakeByScene?.[String(s.escena)],
    ]),
  })).digest('hex');
}

function requireCurrentProjectSession(projectId, wavFileName = '') {
  const project = readProjectsRaw().find(p => p.id === projectId);
  if (!project || !project.masterWavFileName || (project.calibration && project.calibration.status !== 'ready') ||
      (wavFileName && path.basename(wavFileName) !== project.masterWavFileName)) {
    const error = new Error('La voz de esta revisión no está lista o la sesión está desactualizada. Completa la etapa 1.');
    error.statusCode = 409;
    throw error;
  }
  return project;
}

function invalidateFinal(meta) {
  if (meta.finalVideo) meta.previousFinalVideos = [...(meta.previousFinalVideos || []), meta.finalVideo];
  meta.finalVideo = null;
  meta.documents = [];
  meta.documentsFingerprint = null;
}

function isCurrentFinal(blueprint, meta) {
  const final = meta?.finalVideo;
  const allCount = (blueprint?.escenas || []).length;
  const flowCount = (blueprint?.escenas || []).filter(s => s && s.needsFlow !== false).length;
  return Boolean(final?.fileName && fs.existsSync(path.join(DATA_DIR, final.fileName)) &&
    (!final.fingerprint || final.fingerprint === sessionFingerprint(blueprint, meta)) &&
    (!final.scenesIncluded || final.scenesIncluded.length === allCount || final.scenesIncluded.length === flowCount));
}

function archiveProjectRevision(p, sealedEpisodeId) {
  if (p.masterWavFileName || p.calibration) {
    p.previousRevisions = [...(p.previousRevisions || []), {
      masterWavFileName: p.masterWavFileName, jsonFileName: p.jsonFileName,
      calibration: p.calibration, archivedAt: new Date().toISOString(),
      ...(sealedEpisodeId ? {sealedEpisodeId} : {}),
    }];
  }
  p.masterWavFileName = '';
  p.jsonFileName = '';
}

function sessionHasVideoArtifacts(masterWavFileName) {
  if (!masterWavFileName) return false;
  const meta = readSessionMeta(masterWavFileName);
  if (!meta) return false;
  if (meta.finalVideo?.fileName) return true;
  const takesMap = meta.takesByScene || {};
  return Object.values(takesMap).some((arr) => Array.isArray(arr) && arr.length > 0);
}

function pruneSupersededVoiceFiles(projectId) {
  try {
    withProjectsLockSync('voice.prune', () => {
      updateProjectRecord(projectId, (p) => {
        if (Array.isArray(p.previousRevisions) && p.previousRevisions.length > 0) {
          p.previousRevisions = p.previousRevisions.filter((rev) => rev?.sealedEpisodeId || sessionHasVideoArtifacts(rev?.masterWavFileName));
        }
        return p;
      });
      const allProjects = readProjectsRaw();
      const keepFiles = new Set(['projects.json', 'voices_registry.json', 'consent_saved.wav']);
      const keepStamps = new Set();
      const registerWavSet = (masterWav, jsonFile, calObj) => {
        if (masterWav) {
          keepFiles.add(masterWav);
          const st = getSessionStampFromWav(masterWav);
          if (st) {
            keepStamps.add(st);
            keepFiles.add(`session_meta_${st}.json`);
            keepFiles.add(getBlueprintFileNameFromWav(masterWav));
          }
        }
        if (jsonFile) keepFiles.add(jsonFile);
        for (const sc of calObj?.scenes || []) {
          if (sc?.wavFileName) keepFiles.add(sc.wavFileName);
        }
      };
      for (const pr of allProjects) {
        registerWavSet(pr.masterWavFileName, pr.jsonFileName, pr.calibration);
        for (const res of pr.resources || []) {
          if (res?.fileName) keepFiles.add(res.fileName);
        }
        for (const rev of pr.previousRevisions || []) {
          registerWavSet(rev.masterWavFileName, rev.jsonFileName, rev.calibration);
        }
      }
      const entries = fs.readdirSync(DATA_DIR, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const name = ent.name;
        if (keepFiles.has(name)) continue;
        const isStage1VoiceArtifact =
          name.startsWith('tts_voz_ciro_') ||
          name.startsWith('blueprint_voz_ciro_flow_') ||
          name.startsWith('session_meta_') ||
          name.startsWith('calibration_') ||
          name.startsWith('scene_wav_');
        if (!isStage1VoiceArtifact) continue;
        if (name.startsWith('scene_wav_')) {
          const matchedActiveStamp = [...keepStamps].some((st) => name.startsWith(`scene_wav_${st}_`));
          if (matchedActiveStamp) continue;
        }
        if (name.startsWith('session_meta_')) {
          const stamp = name.replace(/^session_meta_/, '').replace(/\.json$/, '');
          if (keepStamps.has(stamp)) continue;
          const fakeWav = `tts_voz_ciro_1x_fiel_${stamp}.wav`;
          if (sessionHasVideoArtifacts(fakeWav)) continue;
        }
        fs.rmSync(path.join(DATA_DIR, name), { force: true });
      }
    });
  } catch {}
}

function emitStage1EpisodeArtifacts({ projectId, proj, calibration, blueprint, result, plainScriptText, alignment, voiceRepair }) {
  if (!projectId || !/^[a-zA-Z0-9_-]{1,100}$/.test(String(projectId))) return null;
  if (!result?.cleanContinuousWavBuf || !blueprint || !Array.isArray(blueprint.escenas)) return null;
  const { projectsRoot, episodesRoot } = resolveActiveStudioWorkspaceRoots();
  const projDir = path.join(projectsRoot, String(projectId));
  const manifestPath = path.join(projDir, 'manifest.json');
  let existingManifest = null;
  if (fs.existsSync(manifestPath)) {
    try { existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch { existingManifest = null; }
  }
  const baseSlug =
    String(proj?.name || blueprint?.titulo || 'episodio')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/g, '') || 'episodio';
  const cleanScript = String(plainScriptText || blueprint.escenas.map((s) => s.copy).join(' ')).trim();
  const revHash8 = crypto.createHash('sha256').update(`${projectId}:${calibration.revision || ''}`).digest('hex').slice(0, 8);
  let episodeId = `${baseSlug}-${revHash8}`;
  const priorEpisodeId = existingManifest?.episodeId;
  let priorVoiceClock = null;
  if (
    typeof priorEpisodeId === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(priorEpisodeId)
  ) {
    const priorVoiceClockFile = path.join(episodesRoot, priorEpisodeId, 'data/voice-clock.json');
    if (fs.existsSync(priorVoiceClockFile)) {
      try {
        priorVoiceClock = JSON.parse(fs.readFileSync(priorVoiceClockFile, 'utf8'));
      } catch {
        priorVoiceClock = null;
      }
    }
  }
  const priorVoiceClockSha256 = priorVoiceClock?.source?.sha256;
  if (
    typeof priorEpisodeId === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(priorEpisodeId) &&
    !existingManifest?.imported && !voiceRepair
  ) {
    const priorEpisodeDir = path.join(episodesRoot, priorEpisodeId);
    const priorScriptFile=path.join(priorEpisodeDir,'data/script.txt');
    const sameScript=fs.existsSync(priorScriptFile)&&fs.readFileSync(priorScriptFile,'utf8').trim()===cleanScript;
    const sealed=fs.existsSync(path.join(priorEpisodeDir,'data/technical.json'));
    const sameVoice=priorVoiceClockSha256===crypto.createHash('sha256').update(result.cleanContinuousWavBuf).digest('hex');
    const hasDirection=fs.existsSync(path.join(priorEpisodeDir,'data/direction.md'));
    const sameMap = !alignment || (priorVoiceClock?.alignment?.verified &&
      JSON.stringify(priorVoiceClock.words) === JSON.stringify(alignment.words) &&
      JSON.stringify(priorVoiceClock.segments) === JSON.stringify(alignment.segments));
    if((sameScript&&(!sealed||(sameVoice&&sameMap))) || (!sealed&&!hasDirection&&fs.existsSync(priorEpisodeDir)))episodeId=priorEpisodeId;
  }

  const masterWavSha256 = crypto.createHash('sha256').update(result.cleanContinuousWavBuf).digest('hex');
  const masterPcm = extractPcmFloat(result.cleanContinuousWavBuf);
  const totalDurationMs = Math.max(1, Math.round((masterPcm.length * 1000) / SR));

  const words = [];
  const segments = [];
  const shots = [];
  const mandatoryVisualCoverageWindows = [];
  const sceneArcMetadata = [];
  const sceneResults = Array.isArray(result.sceneResults) ? result.sceneResults : [];

  const CIRO_FRONTAL_REGIONS = {
    head: { x: 0.28, y: 0.08, w: 0.44, h: 0.34 },
    face: { x: 0.33, y: 0.14, w: 0.34, h: 0.24 },
  };

  let offsetMs = 0;
  let lastWordStartMs = 0;
  for (let idx = 0; idx < blueprint.escenas.length; idx++) {
    const sc = blueprint.escenas[idx];
    const cal = sceneResults[idx]?.calibratedBlock || {};
    const scNum = Number(sc.escena || idx + 1);
    const durMs =
      idx === blueprint.escenas.length - 1
        ? Math.max(1, totalDurationMs - offsetMs)
        : Number.isFinite(Number(sc.duracion_ms))
          ? Number(sc.duracion_ms)
          : Math.round(Number(sc.duracion_seg || 0) * 1000);
    const sceneStartMs = offsetMs;
    const sceneEndMs = Math.min(totalDurationMs, sceneStartMs + durMs);

    const rawSceneWords = Array.isArray(cal.palabras) && cal.palabras.length
      ? cal.palabras
      : String(sc.copy || '').trim().split(/\s+/).filter(Boolean).map((tok, wIdx, arr) => ({
          palabra: tok,
          inicio: (wIdx / Math.max(1, arr.length)) * (durMs / 1000) * 0.9,
          fin: ((wIdx + 1) / Math.max(1, arr.length)) * (durMs / 1000) * 0.9,
        }));

    const sceneWordIds = [];
    for (let wIdx = 0; wIdx < rawSceneWords.length; wIdx++) {
      const rw = rawSceneWords[wIdx];
      const text = String(rw.palabra || rw.text || '').trim();
      if (!text) continue;
      let wStart = sceneStartMs + Math.max(0, Math.round(Number(rw.inicio || 0) * 1000));
      let wEnd = sceneStartMs + Math.max(1, Math.round(Number(rw.fin || 0) * 1000));
      if (wStart < lastWordStartMs) wStart = lastWordStartMs;
      const maxStart = Math.max(lastWordStartMs, Math.min(totalDurationMs - 1, sceneEndMs - 1));
      if (wStart > maxStart) wStart = maxStart;
      if (wEnd <= wStart) wEnd = Math.min(totalDurationMs, wStart + 1);
      if (wEnd > sceneEndMs && sceneEndMs > wStart) wEnd = sceneEndMs;
      if (wEnd <= wStart) {
        wStart = Math.max(lastWordStartMs, Math.min(wStart, totalDurationMs - 1));
        wEnd = Math.max(wStart + 1, totalDurationMs);
      }
      const wid = `w${String(words.length + 1).padStart(6, '0')}`;
      words.push({ id: wid, text, startMs: wStart, endMs: wEnd });
      sceneWordIds.push(wid);
      lastWordStartMs = wStart;
    }
    if (sceneWordIds.length > 0) {
      segments.push({
        id: `s${idx + 1}`,
        firstWordId: sceneWordIds[0],
        lastWordId: sceneWordIds[sceneWordIds.length - 1],
      });
    }

    const isVisualBody = sc.needsFlow === false;
    shots.push(
      isVisualBody
        ? {
            id: `shot_${idx + 1}`,
            startMs: sceneStartMs,
            endMs: sceneEndMs,
            regions: {},
            protectedRegionIds: [],
            freeZones: [{ x: 0.04, y: 0.06, w: 0.92, h: 0.88 }],
          }
        : {
            id: `shot_${idx + 1}`,
            startMs: sceneStartMs,
            endMs: sceneEndMs,
            regions: CIRO_FRONTAL_REGIONS,
            protectedRegionIds: ['head', 'face'],
            freeZones: [{ x: 0.06, y: 0.56, w: 0.88, h: 0.36 }],
          },
    );

    if (isVisualBody) {
      mandatoryVisualCoverageWindows.push({
        startMs: sceneStartMs,
        endMs: sceneEndMs,
        reason: 'bookend_visual_body',
        scene: scNum,
        sceneIndex: scNum,
      });
    }
    sceneArcMetadata.push({
      sceneIndex: scNum,
      sceneTitle: sc.nombre_escena || `Escena ${scNum}`,
      startMs: sceneStartMs,
      endMs: sceneEndMs,
      emotion: sc.emocion_principal || sc.registro_voz || 'normal',
      palabrasEnfasis: Array.isArray(sc.palabras_enfasis) ? sc.palabras_enfasis : [],
      hasSharedScenario: Boolean(sc.escenario),
      needsFlow: !isVisualBody,
    });

    offsetMs = sceneEndMs;
  }

  const hasPresenter = blueprint.escenas.some(s => s.needsFlow !== false);
  const voiceClock = {
    schemaVersion: 'studio-technical-1',
    clockKind: 'voice-clock',
    source: {
      sha256: masterWavSha256,
      kind: 'video',
      durationMs: totalDurationMs,
      video: { width: 720, height: 1280, fpsNumerator: 24, fpsDenominator: 1 },
    },
    timing: { unit: 'milliseconds', origin: 'start_of_media' },
    language: 'es',
    words,
    segments,
    visual: {
      hasPresenter,
      hasBurnedInCaptions: false,
      shots,
    },
  };

  if (alignment) {
    const { words: alignedWords, segments: alignedSegments, pauses, voiceWarnings, ...evidence } = alignment;
    if (!evidence.verified || evidence.sourceSha256 !== masterWavSha256) {
      throw new Error('La alineación fonética no corresponde al máster de entrega.');
    }
    Object.assign(voiceClock, {
      words: alignedWords, segments: alignedSegments, alignment: evidence, clockAlignmentMethod: 'wav2vec2_ctc',
      ...(pauses?.length && {pauses, pausePlanSha256:calibration.calibrationPolicy.pausePlanSha256}),
      ...(voiceWarnings?.length && {voiceWarnings}),
      source: { sha256: masterWavSha256, durationMs: totalDurationMs, kind: 'audio' },
    });
  }
  const upstreamContext = {
    mandatoryVisualCoverageWindows,
    naturalPauseWindows: [],
    sceneArcMetadata,
  };

  const epDataDir = path.join(episodesRoot, episodeId, 'data');
  if (voiceRepair && fs.existsSync(path.dirname(epDataDir))) {
    throw new Error('La revisión de voz requiere una carpeta de episodio nueva.');
  }
  fs.mkdirSync(epDataDir, { recursive: true });
  const clockPath = path.join(epDataDir, 'voice-clock.json');
  const sealed = fs.existsSync(path.join(epDataDir, 'technical.json'));
  if (sealed) {
    if (!fs.existsSync(clockPath) || JSON.stringify(JSON.parse(fs.readFileSync(clockPath, 'utf8'))) !== JSON.stringify(voiceClock)) {
      throw new Error('El reloj del episodio ya está sellado. Se requiere una nueva revisión de voz.');
    }
  } else {
    fs.writeFileSync(clockPath, JSON.stringify(voiceClock, null, 2) + '\n', 'utf8');
  }
  fs.rmSync(path.join(epDataDir, 'montage-ciro-words.json'), { force: true });
  fs.writeFileSync(path.join(epDataDir, 'upstream-context.json'), JSON.stringify(upstreamContext, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(epDataDir, 'script.txt'), alignment ? plainScriptText : cleanScript + '\n', 'utf8');

  fs.mkdirSync(projDir, { recursive: true });
  const voiceOrEpisodeChanged =
    !existingManifest ||
    Boolean(existingManifest.imported) ||
    existingManifest.episodeId !== episodeId ||
    existingManifest.revision !== calibration?.revision ||
    Boolean(priorVoiceClockSha256 && priorVoiceClockSha256 !== masterWavSha256);
  const hadPriorRenderOrImport =
    Boolean(existingManifest?.imported) ||
    Boolean(existingManifest?.render?.status && existingManifest.render.status !== 'pending');
  const episodeHistory = Array.isArray(existingManifest?.episodeHistory) ? [...existingManifest.episodeHistory] : [];
  if (existingManifest?.episodeId && voiceOrEpisodeChanged && (hadPriorRenderOrImport || voiceRepair)) {
    episodeHistory.push({
      episodeId: existingManifest.episodeId,
      ...(existingManifest.imported ? { imported: existingManifest.imported } : {}),
      render: existingManifest.render || { status: 'pending' },
      replacedAt: new Date().toISOString(),
    });
  }
  const nextManifest = {
    schemaVersion: 1,
    ...(existingManifest || {}),
    id: projectId,
    name: proj?.name || blueprint?.titulo || projectId,
    revision: calibration.revision,
    episodeId,
    ...(episodeHistory.length ? { episodeHistory } : {}),
    flow: voiceOrEpisodeChanged ? { scenes: [] } : (existingManifest?.flow || { scenes: [] }),
    render: voiceOrEpisodeChanged ? { status: 'pending' } : (existingManifest?.render || { status: 'pending' }),
  };
  delete nextManifest.imported;
  if (voiceOrEpisodeChanged) delete nextManifest.preview;
  if (voiceRepair) nextManifest.voiceRepair = voiceRepair;
  else if (voiceOrEpisodeChanged) delete nextManifest.voiceRepair;
  fs.mkdirSync(projDir, { recursive: true });
  const tmpManifestPath = `${manifestPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpManifestPath, JSON.stringify(nextManifest, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpManifestPath, manifestPath);

  return {
    episodeId,
    epDataDir,
    voiceClockPath: path.join(epDataDir, 'voice-clock.json'),
    upstreamContextPath: path.join(epDataDir, 'upstream-context.json'),
    scriptPath: path.join(epDataDir, 'script.txt'),
    voiceClock,
    upstreamContext,
  };
}

async function alignStage1VoiceClockAsync({
  emitted,
  blueprint,
  sessionMeta,
  dataDir = DATA_DIR,
  phoneticWorkerApi = null,
}) {
  if (!emitted?.voiceClockPath || !emitted?.voiceClock || !blueprint || !Array.isArray(blueprint.escenas) || !blueprint.escenas.length) {
    return null;
  }
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') return null;
  const worker = phoneticWorkerApi || phoneticWorker;
  if (!worker || typeof worker.alignSinglePhoneticAsync !== 'function') return null;
  const paths = typeof worker.resolveAlignmentPaths === 'function' ? worker.resolveAlignmentPaths() : { alignReady: true };
  if (!paths?.alignReady) return null;

  const totalDurationMs = Number(emitted.voiceClock?.source?.durationMs || 0);
  if (!(totalDurationMs > 0)) return null;

  const sceneWavs = Array.isArray(sessionMeta?.sceneWavs) ? sessionMeta.sceneWavs : [];
  const alignedWords = [];
  const alignedSegments = [];
  let offsetMs = 0;
  let lastWordStartMs = 0;

  for (let idx = 0; idx < blueprint.escenas.length; idx++) {
    const sc = blueprint.escenas[idx];
    const scNum = Number(sc.escena || idx + 1);
    const durMs =
      idx === blueprint.escenas.length - 1
        ? Math.max(1, totalDurationMs - offsetMs)
        : Number.isFinite(Number(sc.duracion_ms))
          ? Number(sc.duracion_ms)
          : Math.round(Number(sc.duracion_seg || 0) * 1000);
    const sceneStartMs = offsetMs;
    const sceneEndMs = Math.min(totalDurationMs, sceneStartMs + durMs);

    const sw = sceneWavs.find((w) => Number(w.escena) === scNum);
    const swPath = sw?.fileName ? path.join(dataDir, path.basename(sw.fileName)) : null;
    if (!swPath || !fs.existsSync(swPath)) {
      throw Object.assign(
        new Error(`Falta el archivo WAV de la escena ${scNum} (${sw?.fileName || 'sin archivo'}) para alinear voice-clock.json.`),
        { code: 'STAGE1_ALIGN_SCENE_WAV_MISSING' },
      );
    }
    const wavBuf = fs.readFileSync(swPath);
    const expectedTokens = String(sc.copy || '').trim().split(/\s+/).filter(Boolean);
    if (!expectedTokens.length) {
      offsetMs = sceneEndMs;
      continue;
    }

    const startSec = Number(sc.tiempos_voz_seg?.inicio_voz ?? 0);
    const endSec = Number(sc.tiempos_voz_seg?.fin_voz ?? (durMs / 1000));
    const res = await worker.alignSinglePhoneticAsync({
      wavFile: swPath,
      wavBuf,
      copyText: sc.copy,
      startSec: Number.isFinite(startSec) ? startSec : 0,
      endSec: Number.isFinite(endSec) && endSec > 0 ? endSec : durMs / 1000,
      useCiroCache: true,
    });
    if (!res || !Array.isArray(res.words) || res.words.length !== expectedTokens.length) {
      throw Object.assign(
        new Error(
          `Falló la alineación fonética wav2vec2_ctc en la escena ${scNum} de Etapa 1 (${res?.words?.length ?? 0}/${expectedTokens.length} palabras).`,
        ),
        { code: 'STAGE1_PHONETIC_ALIGN_FAILED' },
      );
    }
    const validScoreCount = res.words.filter((w) => Number(w.score || 0) >= 0.25).length;
    if (validScoreCount < Math.ceil(res.words.length * 0.5)) {
      throw Object.assign(
        new Error(
          `Puntaje fonético wav2vec2_ctc insuficiente en la escena ${scNum} de Etapa 1 (${validScoreCount}/${res.words.length} palabras válidas).`,
        ),
        { code: 'STAGE1_PHONETIC_ALIGN_LOW_SCORE' },
      );
    }

    const sceneWordIds = [];
    for (let wIdx = 0; wIdx < res.words.length; wIdx++) {
      const rw = res.words[wIdx];
      const text = expectedTokens[wIdx];
      let wStart = sceneStartMs + Math.max(0, Math.round(Number(rw.start || 0) * 1000));
      let wEnd = sceneStartMs + Math.max(1, Math.round(Number(rw.end || 0) * 1000));
      if (wStart < lastWordStartMs) wStart = lastWordStartMs;
      const maxStart = Math.max(lastWordStartMs, Math.min(totalDurationMs - 1, sceneEndMs - 1));
      if (wStart > maxStart) wStart = maxStart;
      if (wEnd <= wStart) wEnd = Math.min(totalDurationMs, wStart + 1);
      if (wEnd > sceneEndMs && sceneEndMs > wStart) wEnd = sceneEndMs;
      if (wEnd <= wStart) {
        wStart = Math.max(lastWordStartMs, Math.min(wStart, totalDurationMs - 1));
        wEnd = Math.max(wStart + 1, totalDurationMs);
      }
      const wid = `w${String(alignedWords.length + 1).padStart(6, '0')}`;
      alignedWords.push({ id: wid, text, startMs: wStart, endMs: wEnd });
      sceneWordIds.push(wid);
      lastWordStartMs = wStart;
    }
    if (sceneWordIds.length > 0) {
      alignedSegments.push({
        id: `s${idx + 1}`,
        firstWordId: sceneWordIds[0],
        lastWordId: sceneWordIds[sceneWordIds.length - 1],
      });
    }
    offsetMs = sceneEndMs;
  }

  if (alignedWords.length === 0) return null;

  const updatedClock = {
    ...emitted.voiceClock,
    clockAlignmentMethod: 'wav2vec2_ctc',
    words: alignedWords,
    segments: alignedSegments,
  };
  const tmpPath = `${emitted.voiceClockPath}.${process.pid}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(updatedClock, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, emitted.voiceClockPath);
  } finally {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
  }

  return {
    ok: true,
    alignedScenes: blueprint.escenas.length,
    wordCount: alignedWords.length,
    voiceClockPath: emitted.voiceClockPath,
    clockAlignmentMethod: 'wav2vec2_ctc',
    voiceClock: updatedClock,
  };
}

// Install only a derived Studio timeline. The original script, aligned words,
// master WAV and the calibration used for repairing the voice stay immutable.
function applyPresenterPlan(projectId, plan) {
  const release = productionCore.lock(projectId, 'flow.partition');
  try {
    return withProjectsLockSync('flow.partition', () => {
      const core = productionCore;
      const ctx = core.context(projectId);
      const {project, manifest, session} = ctx;
      const ep = core.episodeDirectory(ctx);
      const approval = voiceAlignment.approval(core.projectDir(projectId), project.scriptText);
      if (!ep || !approval?.selectivePresenter || core.voiceStatus(ctx) !== 'ready' ||
          manifest.imported || project.jsonFileName !== getBlueprintFileNameFromWav(project.masterWavFileName)) {
        throw new Error('El episodio no tiene una voz vigente para la dirección selectiva de Ciro.');
      }
      const input = name => core.validateAllowedReadPath(path.join(ep, 'data', name));
      const clockFile = input('voice-clock.json');
      const clock = core.read(clockFile);
      const alignedFile = input('alignment.json');
      const derived = core.read(alignedFile);
      const alignment = derived || clock.alignment;
      if (!clock.source?.sha256 || alignment?.verified !== true || alignment.sourceSha256 !== clock.source.sha256 ||
          core.fileHash(core.studioFile(project.masterWavFileName)) !== clock.source.sha256 ||
          (derived && (derived.clockSha256 !== core.fileHash(clockFile) ||
            derived.words?.length !== clock.words.length ||
            derived.words.some((w,i) => w.id !== clock.words[i].id || w.text !== clock.words[i].text)))) {
        throw new Error('La alineación no coincide con la voz sellada.');
      }
      if (derived) clock.words = derived.words;
      const profile = core.presenterProfile(ep);
      const {scenes, appearances, partitionSha256} = require('../../packages/core/presenter-partition.cjs')
        .presenterPartition({plan, clock, script: approval.original, profile, normalizeEmotion: normalizeEmotionRegisterKey});
      const storyPartition = {
        presenterVersion: 1, storySha256: partitionSha256, presenterProfile: profile,
        timingSha256: core.fileHash(derived ? alignedFile : clockFile),
      };
      const blueprint = {titulo:project.name, storyPartition, escenas:scenes, total_escenas:scenes.length,
        duracion_total_seg:clock.source.durationMs / 1000};
      const previous = ctx.blueprint.storyPartition;
      const unchanged = previous?.storySha256 === partitionSha256 &&
        previous.timingSha256 === storyPartition.timingSha256 && core.canonical(ctx.blueprint) === core.canonical(blueprint);
      const result = inputHash => ({...plan, appearances, partitionSha256, inputHash});
      if (unchanged && session.sceneWavs?.length === scenes.length &&
          session.sceneWavs.every((w,i) => w.escena === i+1 &&
            session.sceneRevisions?.[w.escena] === scenes[i].sceneContentHash && w.fileName &&
            fs.existsSync(core.studioFile(w.fileName)) && core.fileHash(core.studioFile(w.fileName)) === w.sha256)) {
        return result(ctx.inputHash);
      }
      if (manifest.render?.status === 'ready') throw new Error('La entrega ya está sellada.');

      const sceneWavs = sliceSceneWavs(project.masterWavFileName, blueprint);
      const meta = {
        ...session, revision:ctx.revision, masterWavFileName:project.masterWavFileName, finalVideo:null,
        sceneWavs, sceneRevisions:{}, takesByScene:{}, selectedTakeByScene:{},
      };
      // Match content rather than an old scene index when a new insertion
      // shifts a previously synced take to a different position.
      for (const row of scenes) {
        const key = row.escena;
        meta.sceneRevisions[key] = row.sceneContentHash;
        const prev = ctx.blueprint.escenas?.find(s => s.sceneContentHash === row.sceneContentHash);
        if (!row.needsFlow || !prev) continue;
        const old = prev.escena;
        const takes = (session.takesByScene?.[old] || []).filter(t =>
          t.audioRevision === row.sceneContentHash && t.syncedVideoFileName &&
          fs.existsSync(core.studioFile(t.syncedVideoFileName)));
        if (takes.length) {
          meta.takesByScene[key] = takes.map(t => ({...t, escena:key}));
          const selected = session.selectedTakeByScene?.[old];
          if (takes.some(t => t.takeId === selected)) meta.selectedTakeByScene[key] = selected;
        }
      }
      saveSessionMeta(project.masterWavFileName, meta);
      core.atomic(core.studioFile(project.jsonFileName), blueprint);
      const next = core.context(projectId);
      if (next.inputHash !== ctx.inputHash) core.retainPresenterTakes(projectId, ctx, next);
      return result(next.inputHash);
    });
  } finally { release(); }
}

// Import only the pinned audio and its exact timing. Give the new episode a
// separate Studio session so Flow, scene edits and deletion cannot affect the source.
function reuseProjectVoice(projectId, sourceId, hashes) {
  if (process.env.FABRICA_WORKFLOW_WORKER === '1' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(sourceId)) {
    throw new Error('La importación de voz requiere el coordinador y un episodio de origen.');
  }
  const release = productionCore.lock(projectId, 'voice.reuse');
  try {
    return withProjectsLockSync('voice.reuse', () => {
      const { projectsRoot, episodesRoot } = resolveActiveStudioWorkspaceRoots();
      const projects = readProjectsRaw();
      const project = projects.find(p => p.id === projectId);
      const manifest = productionCore.read(productionCore.manifestFile(projectId));
      if (!project || project.masterWavFileName || project.calibration || manifest?.episodeId) {
        throw new Error('La importación requiere un proyecto nuevo sin locución.');
      }
      const gate = productionCore.stageAudits.assertStageAuditGate({projectId, stage:'research', purpose:'voice', cfg:fabrica});
      if (!gate.applicable) throw new Error('Falta el guion de destino.');
      const files = ['data/script.txt', 'data/voice-clock.json', 'data/technical.json', 'source/master.wav'];
      if (hashes['data/alignment.json']) files.push('data/alignment.json');
      const bytes = {};
      for (const key of files) {
        const file = path.join(fs.realpathSync(projectsRoot), 'episodes', sourceId, key);
        if (fs.realpathSync(file) !== file) throw new Error('Archivo de voz enlazado.');
        bytes[key] = fs.readFileSync(file);
        if (productionCore.hash(bytes[key]) !== hashes[key]) throw new Error('Cambió la voz de origen en ' + key);
      }
      const scriptText = bytes['data/script.txt'].toString('utf8');
      const approved = voiceAlignment.approval(path.join(projectsRoot, projectId), scriptText);
      if (scriptText !== approved?.original) throw new Error('El guion difiere de la locución aprobada.');
      const clock = JSON.parse(bytes['data/voice-clock.json']);
      const indexes = new Map(clock.words.map((w, i) => [w.id, i]));
      const shots = clock.visual?.shots || [];
      const escenas = approved.selectivePresenter || (!approved.presenter && !shots.length) ? [
        {escena:1, duracion_seg:clock.source.durationMs / 1000, needsFlow:false, copy:clock.words.map(w => w.text).join(' ')},
      ] : clock.segments.map((s, i) => {
        const first = indexes.get(s.firstWordId), last = indexes.get(s.lastWordId);
        const duration = shots[i]?.endMs - shots[i]?.startMs;
        if (!(first <= last && duration > 0)) throw new Error('El reloj no identifica los bloques de voz.');
        const needsFlow = approved.presenter && (!clock.visual.hasPresenter || Boolean(shots[i].regions?.face));
        if (needsFlow && duration > 15000) {
          throw new Error('Los bloques de esta voz superan 15 segundos. Usa una voz preparada para Flow o pide el episodio sin presentador.');
        }
        return {escena:i + 1, duracion_ms:duration, duracion_seg:duration / 1000, needsFlow,
          copy:clock.words.slice(first, last + 1).map(w => w.text).join(' ')};
      });
      if (!escenas.length || escenas.map(s => s.copy).join(' ') !== scriptText.trim().split(/\s+/).join(' ')) {
        throw new Error('Los bloques no cubren el guion.');
      }
      const legacyPresenter = approved.presenter && !approved.selectivePresenter;
      if (legacyPresenter && !escenas.some(s => s.needsFlow)) throw new Error('Faltan los tramos del presentador.');
      const revision = crypto.randomUUID();
      const episodeId = 'ciro-' + revision;
      const ep = path.join(episodesRoot, episodeId);
      const masterWavFileName = `tts_voz_ciro_1x_fiel_${revision}.wav`;
      const jsonFileName = getBlueprintFileNameFromWav(masterWavFileName);
      const blueprint = {titulo:project.name, duracion_total_seg:clock.source.durationMs / 1000,
        total_escenas:escenas.length, escenas};
      fs.mkdirSync(ep);
      try {
        fs.mkdirSync(path.join(ep, 'data'));
        fs.mkdirSync(path.join(ep, 'source'));
        for (const key of files) fs.writeFileSync(path.join(ep, key), bytes[key], {flag:'wx'});
        fs.writeFileSync(path.join(DATA_DIR, masterWavFileName), bytes['source/master.wav'], {flag:'wx'});
        productionCore.atomic(path.join(DATA_DIR, jsonFileName), blueprint);
        if (legacyPresenter) ensureSessionSceneWavsAndMeta(masterWavFileName, blueprint);
        Object.assign(project, {masterWavFileName, jsonFileName, scriptText:scriptText.trim(), updatedAt:new Date().toISOString()});
        productionCore.save(projectId, {schemaVersion:1, ...manifest, id:projectId, name:project.name, revision,
          episodeId, voiceOrigin:sourceId, flow:{scenes:[]}, render:{status:'pending'}});
        writeProjectsRaw(projects);
      } catch (error) {
        if (manifest) productionCore.save(projectId, manifest);
        else fs.rmSync(productionCore.manifestFile(projectId), {force:true});
        fs.rmSync(ep, {recursive:true, force:true});
        for (const file of [masterWavFileName, jsonFileName, `session_meta_${revision}.json`,
            ...fs.readdirSync(DATA_DIR).filter(name => name.startsWith(`scene_wav_${revision}_`))]) {
          fs.rmSync(path.join(DATA_DIR, file), {force:true});
        }
        throw error;
      }
      return {status:'ready', projectId, episodeId, voiceOrigin:sourceId};
    });
  } finally { release(); }
}

// This entry point is private to the coordinator CLI. A repair never reaches
// the HTTP routes or changes the active narration while listening to a take.
async function repairProjectVoice(projectId, repairFile) {
  if (!voiceAlignment.reviewEnabled() || process.env.FABRICA_WORKFLOW_WORKER === '1' ||
      process.env.FABRICA_WORKFLOW_REUSE_MEDIA === '1' || process.env.FABRICA_WORKFLOW_REUSE_VOICE ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(projectId)) {
    throw new Error('La revisión de voz sellada requiere el coordinador de Codex con síntesis habilitada.');
  }
  productionCore.stageAudits.assertStageAuditGate({projectId, stage:'research', cfg: productionCore.cfg});
  const project = readProjectsRaw().find(p => p.id === projectId);
  if (!project) throw new Error('Proyecto de voz no encontrado.');
  const roots = resolveActiveStudioWorkspaceRoots();
  const inspect = p => require('./lib/voice-repair.cjs').inspect({
    ...roots, dataDir: DATA_DIR, project: p, repairFile, resolveVoice: resolveVoiceIdForRegister,
  });
  const {marker, manifest, signature} = inspect(project);
  const apiKey = getDefaultGeminiApiKey();
  if (!apiKey) throw new Error('Falta la clave de Google para repetir la locución.');
  const verifyCurrent = p => {
    const current = p && inspect(p);
    if (current?.signature !== signature || current.marker.attempts !== marker.attempts) {
      throw new Error('El episodio cambió durante la revisión de voz.');
    }
  };
  const repair = {
    marker, staged: new Map(),
    reserve() {
      if (marker.attempts >= 2) throw new Error('Se agotaron los dos intentos de revisión de voz. Se conserva la voz original.');
      const updated = updateProjectRecord(projectId, p => {
        verifyCurrent(p);
        p.pendingVoiceRepair = {revision: p.calibration.revision, attempts: ++marker.attempts};
        return p;
      });
      if (!updated) throw new Error('Proyecto de voz no encontrado.');
    },
    commit(saveVoice, artifacts, files) {
      return withProjectsLockSync('voice.repair', () => {
        const projects = readProjectsRaw();
        const active = projects.find(p => p.id === projectId);
        verifyCurrent(active);
        for (const [name, bytes] of repair.staged) fs.writeFileSync(path.join(DATA_DIR, name), bytes, {flag:'wx'});
        saveVoice();
        archiveProjectRevision(active, marker.previousEpisodeId);
        Object.assign(active, files, {calibration: artifacts.calibration, updatedAt: new Date().toISOString()});
        delete active.pendingVoiceRepair;
        const {episodeId} = emitStage1EpisodeArtifacts({...artifacts, proj:active, voiceRepair:marker});
        try { writeProjectsRaw(projects); }
        catch (error) {
          productionCore.atomic(path.join(roots.projectsRoot, projectId, 'manifest.json'), manifest);
          throw error;
        }
        return {status:'ready', projectId, episodeId, ...marker};
      });
    },
  };
  return runProjectCalibration({
    projectId, apiKey, voiceId:project.voiceId, scriptText:project.scriptText, inputMode:project.inputMode,
    resumePlan:structuredClone(project.calibration.plan), resumeScenes:structuredClone(project.calibration.scenes),
    calibrationPolicy:project.calibration.calibrationPolicy, repair,
  });
}

const activeCalibrations = new Set();
async function runProjectCalibration({ projectId, apiKey, voiceId, scriptText, inputMode = 'text', resume = false, resumePlan, resumeScenes, calibrationPolicy, repair = null }) {
  if (activeCalibrations.has(projectId)) throw new Error('Este proyecto ya está generando voz. Espera a que termine.');
  let proj = readProjectsRaw().find(p => p.id === projectId);
  if (!proj) throw new Error('Proyecto no encontrado. Crea o selecciona un proyecto primero.');
  const priorMeta = proj.masterWavFileName ? readSessionMeta(proj.masterWavFileName) : null;
  const tel = typeof projectTelemetry !== 'undefined' ? projectTelemetry : null;
  let calStepHandle = null;
  if (typeof unwrapPlainScriptText === 'function') {
    scriptText = unwrapPlainScriptText(scriptText);
  }
  const projectDir = typeof resolveActiveStudioWorkspaceRoots === 'function'
    ? path.join(resolveActiveStudioWorkspaceRoots().projectsRoot, projectId) : null;
  const approved = projectDir && voiceAlignment.approval(projectDir, scriptText);
  const voiceOnly = approved?.presenter === false || Boolean(approved?.selectivePresenter);
  const creativeAudition = approved?.creativeAudition && !repair && !voiceAlignment.reviewEnabled?.();
  const newVoice = voiceOnly && !resume && !repair &&
    productionCore.editorial?.workflowRequest(projectId, {cfg: productionCore.cfg});
  const retrySilentTake = newVoice?.delivery === 'creative' && !newVoice.reuseVoice && !newVoice.revisionFeedback;
  if (repair && (!approved || !voiceAlignment.reviewEnabled() || !resumePlan?.bloques?.length ||
      (voiceOnly && resumePlan.bloques.some(b => b.needsFlow !== false)))) {
    throw new Error('La revisión de voz no puede cambiar el guion ni la planificación de bloques.');
  }
  if (approved && !repair && resumePlan?.bloques?.some(b => (b.needsFlow === false) !== voiceOnly)) {
    resumePlan = null;
    resumeScenes = null;
  }
  activeCalibrations.add(projectId);
  try {
    calStepHandle = tel?.beginProjectStep(projectId, {
      stage: 'voice',
      stepKey: resume ? 'voice.retry' : 'voice.prepare',
      label: resume ? 'Reintentando escenas pendientes de voz 1.0x' : 'Síntesis y calibración de voz 1.0x',
    }) || null;
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify([scriptText, voiceId])).digest('hex');
    const samePacking = !approved || (proj.calibration?.calibrationPolicy?.packingMode === 'voice-only') === voiceOnly;
    const sameSource = samePacking && proj.calibration?.fingerprint === fingerprint && proj.calibration.status !== 'stale';
    if (sameSource && proj.calibration.calibrationPolicy?.pausePlanSha256 !== approved?.pausePlanSha256) {
      throw new Error('Cambió el plan de pausas de la locución. Se conserva la toma anterior.');
    }
    // A fresh coordinator process may call prepare instead of retry. A rejected
    // take still belongs to this script/voice and must not reset the budget.
    const rejected = !repair && approved && sameSource && proj.calibration.rejectedVoice;
    const reusable = !repair && sameSource && (resume || Boolean(rejected) ||
      (creativeAudition && proj.calibration.status === 'pending' && proj.calibration.creativeReview));
    // Earlier calibrations persisted the last report only.
    const auditions = rejected ? structuredClone(rejected.reports ?? [rejected.report]) : [];
    const checkVoiceBudget = () => {
      if (auditions.length < 3 && (!repair || repair.marker.attempts < 2)) return;
      const d = auditions.at(-1).defects[0];
      throw new Error(`Locución rechazada en ${d.start}–${d.end} s. Se esperaba «${d.expected}» y se oyó «${d.heard}». Se agotaron las dos correcciones de voz.`);
    };
    if (rejected) checkVoiceBudget();
    if (rejected && !voiceAlignment.reviewEnabled()) {
      throw new Error('Reanuda con el coordinador de Codex para comprobar la toma rechazada.');
    }
    const defaultPolicy = {
      policyId: 'continuous-flow-int-4-15',
      policyVersion: 'flow-int-4-15-v7',
      durationProfileId: 'flow_omni_4_15_int_v1',
      packingMode: 'continuous-flow-int-4-15',
      packToMaxDuration: false,
      frameExactStage1: false,
      preferredMinSeconds: 4,
      preferredMaxSeconds: 14,
      hardMaxSeconds: 15,
      maxTailSeconds: 0.5,
      flowSliderOffsetSec: 1,
      allowedSeconds: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    };
    const activePolicy = voiceOnly ? { packingMode: 'voice-only', policyId: 'voice-only',
      ...(approved.pausePlan && {pausePlan:approved.pausePlan, pausePlanSha256:approved.pausePlanSha256}) }
      : (reusable && proj.calibration?.calibrationPolicy)
      || (samePacking && calibrationPolicy)
      || (resume && !approved && proj.calibration?.calibrationPolicy)
      || defaultPolicy;
    let calibration = reusable ? structuredClone(proj.calibration) : {
      revision: new Date().toISOString().replace(/[:.]/g, '-') + '_' + crypto.randomBytes(3).toString('hex'),
      fingerprint, status: 'pending', scenes: resumeScenes || [], plan: resumePlan || null,
      calibrationPolicy: activePolicy,
      inheritedSession: (resumeScenes || resume) && priorMeta ? priorMeta : null,
    };
    calibration.calibrationPolicy = calibration.calibrationPolicy || activePolicy;
    if (!reusable && !repair) {
      proj = updateProjectRecord(projectId, p => { archiveProjectRevision(p); p.calibration = calibration; p.scriptText = scriptText; p.voiceId = voiceId; p.inputMode = inputMode; return p; });
      if (typeof invalidateProjectManifestOnVoiceOrScriptChange === 'function') {
        invalidateProjectManifestOnVoiceOrScriptChange(projectId);
      }
    }
    const persist = () => repair ? proj : updateProjectRecord(projectId, p => { p.calibration = structuredClone(calibration); return p; });
    const readyScenes = trial => calibration.scenes.map((s, index) => {
      if (trial?.affected.includes(index)) return {status:'pending', freshVoiceTake:true};
      // A replacement already saved by onSceneProgress survives an interrupted
      // listen. Only pending scenes still require a fresh take.
      if (calibration.rejectedVoice
          ? s?.status !== 'ready' && calibration.rejectedVoice.affected.includes(index)
          : repair?.marker.affected.includes(index)) {
        return {status: 'pending', freshVoiceTake: true};
      }
      if (repair?.staged.has(s.wavFileName)) return {...s, wavBuffer:repair.staged.get(s.wavFileName)};
      if (s?.status === 'ready' && s.wavFileName && fs.existsSync(path.join(DATA_DIR, s.wavFileName))) return { ...s, wavBuffer: fs.readFileSync(path.join(DATA_DIR, s.wavFileName)) };
      if (repair) throw new Error('Falta el bloque original ' + (index + 1) + '.');
      return s?.status === 'ready' ? { ...s, status: 'pending', reason: 'Falta el archivo de audio guardado.' } : s;
    });
    const synthesize = trial => buildMasterBlueprintAndWavs({
      apiKey, voiceId, rawScriptText: scriptText, inputMode, revision: calibration.revision,
      repairOnly: Boolean(repair || trial),
      calibrationPolicy: retrySilentTake ? {...calibration.calibrationPolicy, retrySilentTake} : calibration.calibrationPolicy,
      sceneEmotionOverrides: proj?.sceneEmotionOverrides || null,
      resumePlan: calibration.plan, resumeScenes: readyScenes(trial),
      onPlan: async plan => { if (!trial) { calibration.plan = plan; persist(); } },
      onSceneProgress: async ({ index, result: scene, wavBuffer, totalScenes }) => {
        const saved = { ...scene, revision: calibration.revision };
        delete saved.rawCandidates;
        if (wavBuffer && scene.status === 'ready') {
          const suffix = trial ? '_attempt_' + trial.attempt : '';
          saved.wavFileName = `calibration_${calibration.revision}${suffix}_scene_${index + 1}.wav`;
          if (trial) trial.staged.set(saved.wavFileName, wavBuffer);
          else if (repair) repair.staged.set(saved.wavFileName, wavBuffer);
          else fs.writeFileSync(path.join(DATA_DIR, saved.wavFileName), wavBuffer);
          saved.url = `/history/${encodeURIComponent(saved.wavFileName)}`;
          saved.audioRevision = scene.audioRevision || crypto.createHash('sha256').update(wavBuffer).update(String(scene.calibratedBlock?.copy_bloque || '')).digest('hex');
          scene.wavFileName = saved.wavFileName;
          scene.url = saved.url;
          scene.audioRevision = saved.audioRevision;
        } else if (scene.status !== 'ready') {
          delete saved.wavFileName;
          delete saved.url;
          delete saved.audioRevision;
          delete scene.wavFileName;
          delete scene.url;
          delete scene.audioRevision;
        }
        if (trial) return;
        calibration.scenes[index] = saved;
        if (Number.isInteger(totalScenes) && totalScenes >= 0 && calibration.scenes.length > totalScenes) {
          calibration.scenes.length = totalScenes;
        }
        tel?.updateProjectStep(calStepHandle, {
          detail: `Escena ${index + 1}${Number.isInteger(totalScenes) && totalScenes > 0 ? `/${totalScenes}` : ''} (${scene?.status === 'ready' ? 'válida' : 'pendiente'})`,
        });
        persist();
      },
    });
    repair?.reserve();
    let result = await synthesize();
    let alignment;
    const verify = take => voiceAlignment.verifyMaster({
      wavBuf:take.cleanContinuousWavBuf, scriptText, scenes:take.blueprint.escenas, pausePlan:approved.pausePlan,
    });
    if (approved) {
      while (result.status === 'ready') {
        alignment = await verify(result);
        if (creativeAudition) {
          calibration.creativeReview ??= {attempts:0, reports:[]};
          ({result, alignment} = await voiceAlignment.reviewCreative({
            result, alignment, scriptText, state:calibration.creativeReview, persist, audition:voiceAlignment.listen,
            retry:async (affected, attempt) => {
              const trial = {affected, attempt, staged:new Map()};
              const candidate = await synthesize(trial);
              if (candidate.status !== 'ready') throw new Error('Repetición de voz incompleta.');
              const verified = await verify(candidate);
              return {result:candidate, alignment:verified, commit:() => {
                for (const [file, bytes] of trial.staged) fs.writeFileSync(path.join(DATA_DIR, file), bytes);
                calibration.scenes = candidate.sceneResults;
              }};
            },
          }));
          break;
        }
        if (repair && alignment.sourceSha256 === repair.marker.sourceSha256) {
          throw new Error('La nueva toma reprodujo el máster rechazado. Se conserva el original.');
        }
        if (!voiceAlignment.reviewEnabled?.()) break;
        const report = auditions.find(a => a.sourceSha256 === alignment.sourceSha256)
          ?? await voiceAlignment.listen(result.cleanContinuousWavBuf, scriptText);
        auditions.push(report);
        if (report.approved) {
          alignment.auditions = auditions;
          delete calibration.rejectedVoice;
          break;
        }
        const affected = voiceAlignment.rejectedSegments(alignment, report.defects);
        calibration.rejectedVoice = {reports: auditions, affected};
        calibration.status = 'pending';
        for (const index of affected) {
          calibration.scenes[index] = {status:'pending', reason:'Pronunciación rechazada en la escucha.'};
        }
        persist();
        checkVoiceBudget();
        if (repair) {
          repair.marker.affected = [...new Set([...repair.marker.affected, ...affected])].sort((a,b) => a-b);
          repair.reserve();
        }
        result = await synthesize();
      }
    }
    calibration.status = result.status;
    calibration.plan = result.plan;
    // Callback persisted all completed and shifted scenes; sync final array without mixing stale indices.
    if (Array.isArray(result.sceneResults)) {
      calibration.scenes = result.sceneResults.map((s, i) => {
        const existingAtSlot = calibration.scenes[i] || {};
        const useExistingSlot = !s.wavFileName && existingAtSlot.wavFileName && s.status === 'ready' && existingAtSlot.calibratedBlock?.copy_bloque === s.calibratedBlock?.copy_bloque;
        const merged = useExistingSlot ? { ...existingAtSlot, ...s } : { ...s, revision: s.revision || calibration.revision };
        delete merged.wavBuffer;
        delete merged.rawCandidates;
        return merged;
      });
    }
    if (result.status !== 'ready') {
      if (repair) throw new Error('No se pudo repetir la voz. Se conserva la revisión original. ' +
        (result.sceneResults?.find(s => s.status !== 'ready')?.reason || ''));
      const updated = persist();
      tel?.endProjectStep(calStepHandle, { status: 'partial', detail: 'Hay escenas pendientes de ajuste' });
      calStepHandle = null;
      updateJobStatus({ active: false, progress: 100, title: 'Hay escenas pendientes de ajuste', detail: 'Las escenas válidas están guardadas. Reintenta únicamente las pendientes.' });
      return { status: 'pending', calibration, project: updated, projects: listHydratedProjects(), blueprint: null, sceneWavs: [], sessionMeta: null };
    }
    const masterWavFileName = `tts_voz_ciro_1x_fiel_${calibration.revision}.wav`;
    const jsonFileName = getBlueprintFileNameFromWav(masterWavFileName);
    const blueprint = { ...result.blueprint };
    if (approved) {
      // The approved script or the presenter brief may have changed during synthesis.
      const latest = voiceAlignment.approval(projectDir, scriptText);
      if (!latest || latest.original !== approved.original || latest.presenter !== approved.presenter ||
          latest.selectivePresenter !== approved.selectivePresenter ||
          latest.pausePlanSha256 !== approved.pausePlanSha256 || latest.creativeAudition !== approved.creativeAudition) {
        throw new Error('Cambió el encargo durante la síntesis.');
      }
      productionCore.stageAudits.assertStageAuditGate({ projectId, stage: 'research', purpose: 'voice', cfg: productionCore.cfg });
    }
    const saveVoice = () => {
      fs.writeFileSync(path.join(DATA_DIR, masterWavFileName), result.cleanContinuousWavBuf);
      fs.writeFileSync(path.join(DATA_DIR, jsonFileName), JSON.stringify(blueprint, null, 2));
      const sessionMeta = ensureSessionSceneWavsAndMeta(masterWavFileName, blueprint, true);
      sessionMeta.revision = calibration.revision;
      sessionMeta.calibrationPolicy = calibration.calibrationPolicy;
      sessionMeta.sceneRevisions = Object.fromEntries(calibration.scenes.map((s, i) => [String(i + 1), s.audioRevision || calibration.revision]));
      const inheritedMeta = calibration.inheritedSession;
      if (inheritedMeta) {
        for (const [key, audioRevision] of Object.entries(sessionMeta.sceneRevisions)) {
          if (inheritedMeta.sceneRevisions?.[key] === audioRevision) {
            sessionMeta.takesByScene[key] = inheritedMeta.takesByScene[key] || [];
            if (inheritedMeta.selectedTakeByScene[key]) sessionMeta.selectedTakeByScene[key] = inheritedMeta.selectedTakeByScene[key];
          } else if (audioRevision && inheritedMeta.sceneRevisions) {
            const priorKey = Object.keys(inheritedMeta.sceneRevisions).find(k => inheritedMeta.sceneRevisions[k] === audioRevision);
            if (priorKey && inheritedMeta.takesByScene?.[priorKey]) {
              sessionMeta.takesByScene[key] = inheritedMeta.takesByScene[priorKey];
              if (inheritedMeta.selectedTakeByScene?.[priorKey]) sessionMeta.selectedTakeByScene[key] = inheritedMeta.selectedTakeByScene[priorKey];
            }
          }
        }
      }
      saveSessionMeta(masterWavFileName, sessionMeta);
      return sessionMeta;
    };
    const artifacts = {projectId, calibration, blueprint, result, plainScriptText: approved?.original ?? scriptText, alignment};
    if (repair) {
      if (!alignment?.auditions?.at(-1)?.approved) throw new Error('La voz reparada necesita una escucha independiente.');
      const committed = repair.commit(saveVoice, artifacts, {masterWavFileName, jsonFileName});
      tel?.endProjectStep(calStepHandle, {status:'ok', detail:'Revisión de voz aprobada'});
      calStepHandle = null;
      return committed;
    }
    const sessionMeta = saveVoice();
    let updated = updateProjectRecord(projectId, p => { p.calibration = calibration; p.masterWavFileName = masterWavFileName; p.jsonFileName = jsonFileName; return p; });
    if (typeof pruneSupersededVoiceFiles === 'function') {
      pruneSupersededVoiceFiles(projectId);
      updated = readProjectsRaw().find((p) => p.id === projectId) || updated;
    }
    if (typeof emitStage1EpisodeArtifacts === 'function') {
      const emittedStage1 = emitStage1EpisodeArtifacts({...artifacts, proj:updated});
      if (emittedStage1 && !alignment && !fs.existsSync(path.join(emittedStage1.epDataDir, 'technical.json')) &&
          typeof alignStage1VoiceClockAsync === 'function') {
        await alignStage1VoiceClockAsync({
          emitted: emittedStage1,
          blueprint,
          sessionMeta,
        });
      }
    }
    tel?.endProjectStep(calStepHandle, {
      status: 'ok',
      detail: `${blueprint.escenas?.length || 0} escenas · ${blueprint.duracion_total_seg || 0}s`,
    });
    calStepHandle = null;
    return { status: 'ready', calibration, projectId, scriptText, continuousFileName: masterWavFileName, jsonFileName, jsonUrl: `/history/${encodeURIComponent(jsonFileName)}`, blueprint, sceneWavs: sessionMeta.sceneWavs, sessionMeta, project: updated, projects: listHydratedProjects() };
  } catch (err) {
    if (calStepHandle) {
      tel?.endProjectStep(calStepHandle, { status: 'failed', detail: err?.message || 'Error' });
      calStepHandle = null;
    }
    throw err;
  } finally { activeCalibrations.delete(projectId); }
}

function hydrateProject(proj) {
  if (!proj) return null;
  const calibration = proj.calibration || null;
  const stageOneReady = !calibration || calibration.status === 'ready';
  const masterWavFileName = stageOneReady ? proj.masterWavFileName || '' : '';
  const jsonFileName = stageOneReady ? proj.jsonFileName || (masterWavFileName ? getBlueprintFileNameFromWav(masterWavFileName) : '') : '';
  let blueprint = null;
  try { if (jsonFileName) blueprint = JSON.parse(fs.readFileSync(path.join(DATA_DIR, jsonFileName), 'utf8')); } catch {}
  const sessionMeta = masterWavFileName ? readSessionMeta(masterWavFileName) : null;
  if (sessionMeta && !isCurrentFinal(blueprint, sessionMeta)) { sessionMeta.finalVideo = null; sessionMeta.documents = []; }
  const documentJob = {documents:[]};
  const documents = documentJob.documents || [];
  const resources = (proj.resources || []).filter(r => r?.fileName && fs.existsSync(path.join(DATA_DIR, r.fileName)));
  const escenas = blueprint?.escenas || [];
  let syncedSceneCount = 0;
  let totalTakesCount = 0;
  let firstSyncedTakeUrl = '';
  for (const sc of escenas) {
    if (sc?.needsFlow === false) continue;
    const takes = (sessionMeta?.takesByScene?.[String(sc.escena)] || []).filter(t => fs.existsSync(path.join(DATA_DIR, t.syncedVideoFileName || 'missing')));
    totalTakesCount += takes.length;
    if (takes.length) { syncedSceneCount++; firstSyncedTakeUrl ||= takes[0].syncedVideoUrl || ''; }
  }
  const finalVideo = sessionMeta?.finalVideo;
  const flowEscenas = escenas.filter(s => s && s.needsFlow !== false);
  const flowSceneCount = flowEscenas.length;
  const visualSceneCount = Math.max(0, escenas.length - flowSceneCount);
  const flowDenom = flowSceneCount;
  const plainScript = typeof unwrapPlainScriptText === 'function' ? unwrapPlainScriptText(proj.scriptText || '') : String(proj.scriptText || '');
  const wordCount = plainScript.trim().split(/\s+/).filter(Boolean).length;
  const durationSec = Number(escenas.reduce((n, s) => n + Number(s.duracion_seg || 0), 0).toFixed(2));
  const statusKey = finalVideo ? 'final_ready' : syncedSceneCount ? 'scenes_syncing' : blueprint ? 'voice_ready' : wordCount ? 'draft' : 'empty';
  const statusLabel = finalVideo
    ? 'Video final listo'
    : syncedSceneCount
      ? `Videos (${syncedSceneCount}/${flowDenom || escenas.length})`
      : blueprint && escenas.length > 0 && flowSceneCount === 0
        ? `Voz 1.0x lista (${escenas.length} tramos visuales · 0 Flow)`
        : blueprint
          ? `Voz 1.0x lista (${escenas.length} bloques)`
          : calibration?.status === 'pending'
            ? 'Escenas pendientes de ajuste'
            : calibration?.status === 'stale'
              ? 'Guion modificado: generar nueva revisión'
              : 'En preparación';
  return {
    ...proj, calibration, masterWavFileName, jsonFileName, jsonUrl: blueprint ? `/history/${encodeURIComponent(jsonFileName)}` : '',
    blueprint, sessionMeta, documents, documentJob,
    sceneWavs: sessionMeta?.sceneWavs || [], resources, statusKey, statusLabel,
    stats: { wordCount, sceneCount: escenas.length || calibration?.scenes?.length || 0, flowSceneCount, visualSceneCount, syncedSceneCount, totalTakesCount, resourcesCount: resources.length, durationSec, hasFinalVideo: Boolean(finalVideo), previewVideoUrl: finalVideo?.url || firstSyncedTakeUrl },
  };
}

function listHydratedProjects() {
  const raw = readProjectsRaw();
  return raw
    .map((p) => hydrateProject(p))
    .filter(Boolean)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

function updateProjectRecord(projectId, mutatorFn) {
  if (!projectId) return null;
  const updated = withProjectsLockSync('projects.update', () => {
    const list = readProjectsRaw();
    const idx = list.findIndex((p) => p.id === projectId);
    if (idx < 0) return null;
    const current = list[idx];
    const nextItem = mutatorFn({ ...current, resources: Array.isArray(current.resources) ? [...current.resources] : [] });
    nextItem.updatedAt = new Date().toISOString();
    list[idx] = nextItem;
    writeProjectsRaw(list);
    return nextItem;
  });
  return updated ? hydrateProject(updated) : null;
}

function findProjectByWavOrId(projectId, wavFileName) {
  const list = readProjectsRaw();
  if (projectId) {
    const found = list.find((p) => p.id === projectId);
    if (found) return found.id;
  }
  if (wavFileName) {
    const found = list.find((p) => p.masterWavFileName === wavFileName);
    if (found) return found.id;
  }
  return null;
}

function extractReadableGoogleError(errObj) {
  if (!errObj) return 'Error desconocido de la API de Google.';
  const details = errObj.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      if (typeof d.detail === 'string') {
        if (d.detail.includes("didn't match the text on screen")) {
          return (
            'La frase del audio de consentimiento no coincide exactamente palabra por palabra con el texto oficial: ' +
            '«Soy el propietario de esta voz y doy mi consentimiento para que Google la utilice para crear un modelo de voz sintética.»'
          );
        }
        const origMatch = d.detail.match(/Original error:\s*([^\[]+)/);
        if (origMatch) {
          return origMatch[1].trim();
        }
      }
    }
  }
  return errObj.message || JSON.stringify(errObj);
}

async function googleApiRequest(endpointPath, method, apiKey, bodyObj, timeoutMs = 35000) {
  for (let tryNum = 1; tryNum <= 3; tryNum++) {
    try {
      return await new Promise((resolve, reject) => {
        const url = new URL(`https://generativelanguage.googleapis.com${endpointPath}`);
        url.searchParams.set('key', apiKey);

        const payload = bodyObj ? JSON.stringify(bodyObj) : null;
        const options = {
          hostname: url.hostname,
          path: url.pathname + url.search,
          method,
          headers: {
            'Content-Type': 'application/json',
          },
        };

        if (payload) {
          options.headers['Content-Length'] = Buffer.byteLength(payload);
        }

        const req = https.request(options, (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed;
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = { raw };
            }
            resolve({ statusCode: res.statusCode, data: parsed });
          });
        });

        req.setTimeout(timeoutMs, () => {
          req.destroy(new Error(`Timeout (${timeoutMs}ms) en ${endpointPath}`));
        });
        req.on('error', (err) => reject(err));
        if (payload) req.write(payload);
        req.end();
      });
    } catch (err) {
      if (tryNum === 3) throw err;
      console.log(`[Retry Socket ${tryNum}/3] ${err.message}`);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

function parseJsonBody(req) {
  if (req._parsedJsonBody !== undefined) return Promise.resolve(req._parsedJsonBody);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    const MAX_BYTES = 120 * 1024 * 1024; // 120 MB for video/audio uploads
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        reject(new Error('Payload demasiado grande (máx. 120MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const str = Buffer.concat(chunks).toString('utf8');
        req._parsedJsonBody = str ? JSON.parse(str) : {};
        resolve(req._parsedJsonBody);
      } catch {
        reject(new Error('JSON inválido en la solicitud.'));
      }
    });
    req.on('error', reject);
  });
}

function parseRawBinaryBody(req, maxBytes = 250 * 1024 * 1024) {
  if (req._parsedRawBinaryBody !== undefined) return Promise.resolve(req._parsedRawBinaryBody);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(Object.assign(new Error(`Archivo demasiado grande (máx. ${Math.round(maxBytes / (1024 * 1024))}MB).`), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      req._parsedRawBinaryBody = Buffer.concat(chunks);
      resolve(req._parsedRawBinaryBody);
    });
    req.on('error', reject);
  });
}

const SR = 24000;

function extractPcmFloat(wavBuf, expectedSr = SR) {
  if (!Buffer.isBuffer(wavBuf) || wavBuf.length < 12 || wavBuf.toString('ascii', 0, 4) !== 'RIFF' || wavBuf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('El audio recibido no es un WAV válido.');
  }
  let format = null;
  let start = -1;
  let size = 0;
  for (let offset = 12; offset + 8 <= wavBuf.length;) {
    const chunk = wavBuf.toString('ascii', offset, offset + 4);
    const length = wavBuf.readUInt32LE(offset + 4);
    if (offset + 8 + length > wavBuf.length) throw new Error('El WAV está incompleto.');
    if (chunk === 'fmt ' && length >= 16) {
      format = { codec: wavBuf.readUInt16LE(offset + 8), channels: wavBuf.readUInt16LE(offset + 10), rate: wavBuf.readUInt32LE(offset + 12), bits: wavBuf.readUInt16LE(offset + 22) };
    }
    if (chunk === 'data' && start < 0) { start = offset + 8; size = length; }
    offset += 8 + length + (length % 2);
  }
  if (!format || format.codec !== 1 || format.channels !== 1 || (expectedSr && format.rate !== expectedSr) || format.bits !== 16) {
    throw new Error(`Se requiere WAV PCM de 16 bits, mono y ${(expectedSr || SR) / 1000} kHz para medir y sincronizar la voz.`);
  }
  if (start < 0 || size === 0 || size % 2) throw new Error('El WAV no contiene muestras PCM completas.');
  const count = size / 2;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = wavBuf.readInt16LE(start + i * 2) / 32768;
  }
  return out;
}

function encodeWavBuf(samples, sr = SR, fromPcm16 = false) {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const c = Math.max(-1, Math.min(1, samples[i]));
    // PCM16 → float divides by 32768 for both signs. Preserve every bit on a slice.
    buf.writeInt16LE(Math.min(32767, Math.round(c < 0 || fromPcm16 ? c * 32768 : c * 32767)), 44 + i * 2);
  }
  return buf;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Rolling window tracker for modelo configurado (Tier 1 limit: 10 RPM)
const ttsCallTimestamps = [];
const MAX_CALLS_PER_MINUTE = 9;
const WINDOW_MS = 62000;

// Live job progress state for frontend polling
let activeJobStatus = {
  active: false,
  step: 0,
  totalSteps: 4,
  progress: 0,
  title: 'En espera',
  detail: '',
  startedAt: 0,
};

function updateJobStatus(patch) {
  activeJobStatus = {
    ...activeJobStatus,
    ...patch,
  };
}

async function waitForTtsQuotaSlot() {
  const now = Date.now();
  while (ttsCallTimestamps.length > 0 && now - ttsCallTimestamps[0] >= WINDOW_MS) {
    ttsCallTimestamps.shift();
  }
  if (ttsCallTimestamps.length >= MAX_CALLS_PER_MINUTE) {
    const oldest = ttsCallTimestamps[0];
    const waitMs = Math.max(1000, WINDOW_MS - (now - oldest) + 1500);
    const waitSec = Math.ceil(waitMs / 1000);
    console.log(`[Quota Queue] Alcanzadas ${ttsCallTimestamps.length} llamadas/min. Esperando ${(waitMs / 1000).toFixed(1)}s...`);
    updateJobStatus({
      detail: `Esperando ventana de cuota de API Gemini TTS (${waitSec}s)...`,
    });
    await sleep(waitMs);
    const afterWait = Date.now();
    while (ttsCallTimestamps.length > 0 && afterWait - ttsCallTimestamps[0] >= WINDOW_MS) {
      ttsCallTimestamps.shift();
    }
  }
}

function getSegmentCachePath(voiceId, style, text) {
  const normalized = `${voiceId.trim()}|${style.trim().toLowerCase()}|${text.trim()}`;
  const hash = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 28);
  return path.join(CACHE_DIR, `seg_${hash}.wav`);
}

function parseRetrySeconds(errData) {
  const str = JSON.stringify(errData || {});
  const m = str.match(/retry in (\d+(?:\.\d+)?)\s*s/i) || str.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (m) {
    return Math.ceil( parseFloat(m[1]) ) + 3;
  }
  return 48;
}

let primaryTtsQuotaExhaustedUntil = 0;

async function synthesizeSegmentCached(apiKey, voiceId, style, segText, segLabel = '', options = {}) {
  const cachePath = getSegmentCachePath(voiceId, style, segText);
  if (!options?.bypassCache && fs.existsSync(cachePath)) {
    const cachedBuf = fs.readFileSync(cachePath);
    if (cachedBuf.length > 100) {
      console.log(`[Cache Hit] ${segLabel} -> ${path.basename(cachePath)}`);
      return cachedBuf;
    }
  }

  const contentObj = {
    type: 'text',
    text: segText,
  };
  if (style && style.trim()) {
    contentObj.annotations = [{ type: 'speech_metadata', style: style.trim() }];
  }

  let currentModel = Date.now() < primaryTtsQuotaExhaustedUntil ? (process.env.FABRICA_TTS_MODEL_ALT || 'example-tts-model-alt') : (process.env.FABRICA_TTS_MODEL || 'example-tts-model');

  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const interactionsPayload = {
      model: currentModel,
      input: [
        {
          type: 'user_input',
          content: [contentObj],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ voice: voiceId }],
      },
    };

    await waitForTtsQuotaSlot();
    ttsCallTimestamps.push(Date.now());

    const apiRes = await googleApiRequest('/v1beta/interactions', 'POST', apiKey, interactionsPayload);

    if (apiRes.statusCode >= 200 && apiRes.statusCode < 300) {
      const steps = apiRes.data?.steps || [];
      let audioBlock = null;
      for (const step of steps) {
        if (step.type === 'model_output' && Array.isArray(step.content)) {
          const found = step.content.find((c) => c.type === 'audio' && c.data);
          if (found) audioBlock = found;
        }
      }
      if (!audioBlock) {
        throw new Error(`El modelo no devolvió audio para ${segLabel}.`);
      }
      const wavBuf = Buffer.from(audioBlock.data, 'base64');
      if (!options?.preserveCache) fs.writeFileSync(cachePath, wavBuf);
      console.log(`[TTS Generado · ${currentModel}] ${segLabel} (${(wavBuf.length / 1024).toFixed(0)} KB)`);
      return wavBuf;
    }

    const rawErr = apiRes.data?.error || apiRes.data;
    const errText = JSON.stringify(rawErr);
    const isDailyQuotaLimit =
      /requests per day/i.test(errText) ||
      /retry in \d+h/i.test(errText);

    if (isDailyQuotaLimit && currentModel === (process.env.FABRICA_TTS_MODEL || 'example-tts-model')) {
      primaryTtsQuotaExhaustedUntil = Date.now() + 30 * 60 * 1000;
      currentModel = (process.env.FABRICA_TTS_MODEL_ALT || 'example-tts-model-alt');
      console.log(`[TTS Fallback] Cuota diaria agotada en modelo configurado para ${segLabel}; cambiando a ${currentModel}...`);
      continue;
    }

    const isRateLimit =
      !isDailyQuotaLimit &&
      (apiRes.statusCode === 429 ||
        errText.includes('RESOURCE_EXHAUSTED') ||
        errText.includes('Rate limit exceeded') ||
        errText.includes('quota'));

    if (isRateLimit && attempt < maxAttempts) {
      const waitSec = parseRetrySeconds(rawErr);
      console.log(`[429 Rate Limit] ${segLabel} (intento ${attempt}/${maxAttempts}). Esperando ${waitSec}s antes de reintentar...`);
      await sleep(waitSec * 1000);
      continue;
    }

    throw new Error(extractReadableGoogleError(rawErr));
  }

  throw new Error(`No se pudo sintetizar ${segLabel} tras varios reintentos por límite de cuota.`);
}

function convertAnyMediaToWav24kBuffer(fileBase64, fileName) {
  return new Promise((resolve, reject) => {
    const ext = path.extname(fileName || '.mp4') || '.mp4';
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const inputPath = path.join(DATA_DIR, `tmp_media_in_${stamp}${ext}`);
    const outputPath = path.join(DATA_DIR, `tmp_media_out_${stamp}.wav`);

    fs.writeFileSync(inputPath, Buffer.from(fileBase64, 'base64'));
    execFile(
      ffmpegPath,
      ['-v', 'error', '-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', outputPath],
      (err) => {
        try {
          if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
          if (err || !fs.existsSync(outputPath)) {
            return reject(new Error(`No se pudo extraer audio de ${fileName || ext}: ${err?.message || ''}`));
          }
          const rawWav = fs.readFileSync(outputPath);
          fs.unlinkSync(outputPath);
          const floatSamples = extractPcmFloat(rawWav);
          const cleanWavBuf = encodeWavBuf(floatSamples, SR);
          resolve({ floatSamples, cleanWavBuf, durationSec: floatSamples.length / SR });
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

function estimateSpanishSpokenWeight(rawToken) {
  const clean = rawToken.replace(/^[¿?¡!.,;:()"«»]+|[¿?¡!.,;:()"«»]+$/g, '').trim();
  const lower = clean.toLowerCase();
  if (!lower) return { syllables: 1, weight: 2.0 };

  const specialMap =
    (typeof sceneTiming !== 'undefined' && sceneTiming?.SPANISH_SPECIAL_SYLLABLES) || {
      '6.1': { syllables: 4, weight: 10.5 }, // "seis punto uno"
      '5.6': { syllables: 4, weight: 11.0 }, // "cinco punto seis"
      '50%': { syllables: 6, weight: 15.0 }, // "cincuenta por ciento"
      '6': { syllables: 1, weight: 3.5 }, // "seis"
      ia: { syllables: 2, weight: 5.5 }, // "i a"
      ai: { syllables: 2, weight: 5.5 },
      gpt: { syllables: 3, weight: 8.0 }, // "ge pe te"
      chatgpt: { syllables: 4, weight: 10.5 }, // "chat ge pe te"
      openai: { syllables: 4, weight: 9.0 }, // "o pen e i"
      gemini: { syllables: 3, weight: 7.5 },
      api: { syllables: 2, weight: 5.0 }, // "a pi"
      php: { syllables: 3, weight: 8.5 }, // "pe hache pe"
    };

  let syllables = 1;
  let weight = 2.5;
  if (specialMap[lower]) {
    syllables = specialMap[lower].syllables;
    weight = specialMap[lower].weight;
  } else if (typeof sceneTiming !== 'undefined' && typeof sceneTiming.countSpanishWordSyllables === 'function') {
    syllables = sceneTiming.countSpanishWordSyllables(clean);
    weight = syllables * 2.2 + lower.length * 0.38;
  } else {
    const vowelGroups = lower.match(/[aeiouáéíóúü]+/gi);
    syllables = vowelGroups ? vowelGroups.length : Math.max(1, Math.ceil(lower.length / 3));
    weight = syllables * 2.2 + lower.length * 0.38;
  }

  // Trailing punctuation adds a slight pre-boundary vowel lengthening in natural speech
  if (/[.,;:?!]$/.test(rawToken)) {
    weight += 0.9;
  }
  return { syllables, weight };
}

function countSpokenSyllablesInText(str) {
  const tokens = String(str || '')
    .replace(/<[^>]+>/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let totalSyllables = 0;
  let totalWeight = 0;
  for (const t of tokens) {
    const est = estimateSpanishSpokenWeight(t);
    totalSyllables += est.syllables;
    totalWeight += est.weight;
  }
  return {
    wordsCount: tokens.length,
    syllablesCount: totalSyllables,
    totalWeight,
  };
}

function alignWordsInBufferSlice(samples, startSample, endSample, rawTokens, offsetSecInBlock, emphasizedList = []) {
  if (!rawTokens || rawTokens.length === 0) return [];
  const totalSliceSamples = Math.max(1, endSample - startSample);

  const frameSamples = Math.round(0.01 * SR); // 240 samples (10ms)
  const numFrames = Math.max(1, Math.floor(totalSliceSamples / frameSamples));
  const env = new Float32Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    let sumSq = 0;
    const base = startSample + i * frameSamples;
    for (let j = 0; j < frameSamples && base + j < endSample; j++) {
      const s = samples[base + j];
      sumSq += s * s;
    }
    env[i] = Math.sqrt(sumSq / frameSamples);
  }

  // Mark any internal silence dip >= 70ms (7 frames with RMS < 0.011) as unvoiced so no word ever lands on silence
  const isVoiced = new Uint8Array(numFrames).fill(1);
  let silStart = null;
  for (let f = 0; f < numFrames; f++) {
    if (env[f] < 0.011) {
      if (silStart === null) silStart = f;
    } else if (silStart !== null) {
      if (silStart === 0 || f - silStart >= 7) {
        for (let k = silStart; k < f; k++) isVoiced[k] = 0;
      }
      silStart = null;
    }
  }
  if (silStart !== null) {
    for (let k = silStart; k < numFrames; k++) isVoiced[k] = 0;
  }

  const cumVoiced = new Float32Array(numFrames + 1);
  for (let f = 0; f < numFrames; f++) {
    cumVoiced[f + 1] = cumVoiced[f] + (isVoiced[f] ? 1 : 0);
  }
  const totalVoicedFrames = cumVoiced[numFrames] || numFrames;

  const tokenMeta = rawTokens.map((tok) => ({
    token: tok,
    ...estimateSpanishSpokenWeight(tok),
  }));
  const totalWeight = tokenMeta.reduce((acc, t) => acc + t.weight, 0) || 1;
  const normEmph = (emphasizedList || []).map((w) => String(w).toLowerCase());

  let cumWeight = 0;
  let prevFrame = 0;
  while (prevFrame < numFrames - 1 && !isVoiced[prevFrame]) prevFrame++;

  return tokenMeta.map((tm, idx) => {
    let wStartFrame = prevFrame;
    while (wStartFrame < numFrames - 1 && !isVoiced[wStartFrame]) wStartFrame++;

    cumWeight += tm.weight;
    const targetVoiced = (cumWeight / totalWeight) * totalVoicedFrames;

    let wEndFrame = wStartFrame + 1;
    if (idx === tokenMeta.length - 1) {
      wEndFrame = numFrames;
    } else {
      while (wEndFrame < numFrames && cumVoiced[wEndFrame] < targetVoiced) {
        wEndFrame++;
      }
      // Fine-tune within ±4 frames (±40ms) for lowest energy boundary between words
      const fMin = Math.max(wStartFrame + 2, wEndFrame - 4);
      const fMax = Math.min(numFrames - (tokenMeta.length - 1 - idx) * 2, wEndFrame + 4);
      let bestF = wEndFrame;
      let minE = Infinity;
      for (let f = fMin; f <= fMax; f++) {
        if (env[f] < minE) {
          minE = env[f];
          bestF = f;
        }
      }
      wEndFrame = Math.max(wStartFrame + 1, bestF);
    }

    let trimmedEndFrame = wEndFrame;
    while (trimmedEndFrame > wStartFrame + 2 && !isVoiced[trimmedEndFrame - 1]) {
      trimmedEndFrame--;
    }

    const wStartSample = startSample + wStartFrame * frameSamples;
    const wEndSample = Math.min(endSample, startSample + trimmedEndFrame * frameSamples);

    const relStart = Number((offsetSecInBlock + (wStartSample - startSample) / SR).toFixed(2));
    const relEnd = Number((offsetSecInBlock + (wEndSample - startSample) / SR).toFixed(2));
    const dur = Number(Math.max(0.05, relEnd - relStart).toFixed(2));

    prevFrame = wEndFrame;

    const cleanLower = tm.token.replace(/[¿?¡!.,;:()"«»]/g, '').toLowerCase();
    const isEmphasized = normEmph.some((emp) => emp === cleanLower || emp.split(/\s+/).includes(cleanLower));

    const wordObj = {
      palabra: tm.token,
      inicio: relStart,
      fin: relEnd,
      duracion: dur,
      _startSample: wStartSample,
      _endSample: wEndSample,
    };
    if (isEmphasized) {
      wordObj.enfasis = true;
    }
    return wordObj;
  });
}

const sceneTiming = require('./lib/scene-timing');

function trimSpeechBounds(samples, threshold = 0.0025) {
  const bounds = sceneTiming.measureActivity(samples, SR, threshold);
  return bounds.valid ? bounds : { ...bounds, startSample: 0, endSample: 0 };
}

function extractSpokenPhrasesFromBlock1x(rawSamples, cleanText, options = {}) {
  const trimmed = sceneTiming.trimExterior(rawSamples, SR, options.isWhispered ? 0.0018 : 0.0025);
  const tokens = String(cleanText || '').trim().split(/\s+/).filter(Boolean);
  return {
    valid: trimmed.valid,
    reason: trimmed.reason || null,
    phrases: trimmed.valid ? [{ tokens, samples: trimmed.samples, breakWeightAfter: 0, naturalPauseAfterSec: 0 }] : [],
    samples: trimmed.samples,
    pureVoiceSamples: trimmed.samples.length,
    pureVoiceSec: trimmed.samples.length / SR,
    protectedSamples: trimmed.protectedSamples ?? trimmed.samples.length,
    protectedSec: trimmed.protectedSeconds ?? (trimmed.samples.length / SR),
    activityStartSample: trimmed.activityStartSample || 0,
    activityEndSample: trimmed.activityEndSample || 0,
    startSeconds: trimmed.startSeconds ?? ((trimmed.activityStartSample || 0) / SR),
    endSeconds: trimmed.endSeconds ?? ((trimmed.activityEndSample || 0) / SR),
    speechSeconds: trimmed.speechSeconds ?? (Math.max(0, (trimmed.activityEndSample || 0) - (trimmed.activityStartSample || 0)) / SR),
    naturalPausesTotalSec: 0,
    rawSpanSec: trimmed.samples.length / SR,
  };
}

const IDEAL_TAIL_SEC = sceneTiming.IDEAL_TAIL_SECONDS;
const MAX_TAIL_SEC = sceneTiming.MAX_TAIL_SECONDS;

async function transcribeWavBufferToSpanish(apiKey, cleanWavBuf) {
  const trRes = await googleApiRequest('/v1beta/models/' + encodeURIComponent(process.env.FABRICA_ANALYSIS_MODEL || 'example-analysis-model') + ':generateContent', 'POST', apiKey, {
    contents: [
      {
        parts: [
          {
            text:
              'Transcribe the exact spoken Spanish words from this audio recording cleanly and accurately, ' +
              'preserving natural punctuation (periods, commas, question marks) and removing any accidental stutters or duplicate words at cuts. ' +
              'Return ONLY valid JSON: {"transcript": "...", "summary_topic": "..."}',
          },
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: cleanWavBuf.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: { responseMimeType: 'application/json' },
  });

  if (trRes.statusCode < 200 || trRes.statusCode >= 300) {
    throw new Error(extractReadableGoogleError(trRes.data?.error || trRes.data));
  }

  const rawText = trRes.data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
  let parsed = {};
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = { transcript: rawText };
  }
  return {
    transcript: (parsed.transcript || '').trim(),
    summaryTopic: (parsed.summary_topic || '').trim(),
  };
}

function cleanSpokenCopyText(rawCopy) {
  return String(rawCopy || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s*\[[^\]]+\]\s*:?\s*/g, '')
    .replace(/^\s*\((?:normal|susurr\w*|alegr\w*|riend\w*|grit\w*|trist\w*|(?:\d+\s*s(?:eg(?:undos)?)?))[^)]*\)\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortenTitleOrSceneName(rawText, fallback = 'Escena', maxWords = 4) {
  let clean = String(rawText || '')
    .replace(/^escena\s+\d+\s*[:—-]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return fallback;
  if (clean.includes(':')) {
    const [left, right] = clean.split(':').map((s) => s.trim());
    clean = /^(?:yapping|desarrollo|explicaci[oó]n|recomendaci[oó]n)\b/i.test(left) && right ? right : left;
  }
  const trailingStop = new Set(['de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'en', 'con', 'para', 'por', 'que', 'y', 'o', 'a', 'como', 'su', 'sus', 'al']);
  const words = clean.split(/\s+/).slice(0, maxWords);
  while (words.length > 1 && trailingStop.has(words[words.length - 1].toLowerCase().replace(/[.,;:!?]+$/g, ''))) {
    words.pop();
  }
  const result = words.join(' ').replace(/[.,;:—-]+$/g, '').trim();
  return result || fallback;
}

function unwrapPlainScriptText(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return trimmed;
  try {
    const parsed = JSON.parse(trimmed);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray(parsed.escenas) &&
      !Array.isArray(parsed.clips) &&
      !Array.isArray(parsed.bloques)
    ) {
      const joined = parsed.escenas
        .map((s) => String(s?.copy_original ?? s?.copy ?? s?.texto ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' ');
      if (joined) return joined;
    }
  } catch {}
  return trimmed;
}

function isTransportFailure(err) {
  return Boolean(err);
}

function splitSentenceIntoClauses(sentence) {
  const trimmed = String(sentence || '').trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < 20) return [trimmed];
  const clauseRegex =
    /(?:([,:])\s+)(?=(?:pero|porque|aunque|mientras|adem[aá]s|as[ií]\s+que|por\s+eso|ya\s+que|donde|cuando|para\s+que|sin\s+embargo|absolutamente)(?=\s|$))|(\s+)(?=(?:y\s+hoy|y\s+ahora|y\s+por\s+eso|y\s+adem[aá]s|y\s+as[ií]|y\s+encontr[oó]|y\s+descubri[oó]|y\s+demostr[oó]|pero\s+hoy|pero\s+ahora)(?=\s|$))/gi;
  let match;
  let bestSplit = null;
  let bestScore = Infinity;
  while ((match = clauseRegex.exec(trimmed)) !== null) {
    const splitPos = match.index + (match[1] ? match[1].length : 0);
    const left = trimmed.slice(0, splitPos).trim();
    const right = trimmed.slice(splitPos).trim();
    const lw = left.split(/\s+/).filter(Boolean).length;
    const rw = right.split(/\s+/).filter(Boolean).length;
    if (lw >= 6 && rw >= 6) {
      const score = Math.abs(lw - rw);
      if (score < bestScore) {
        bestScore = score;
        bestSplit = [left, right];
      }
    }
  }
  if (!bestSplit && words.length >= 42) {
    const commaRegex = /(,)\s+/g;
    while ((match = commaRegex.exec(trimmed)) !== null) {
      const splitPos = match.index + match[1].length;
      const left = trimmed.slice(0, splitPos).trim();
      const right = trimmed.slice(splitPos).trim();
      const lw = left.split(/\s+/).filter(Boolean).length;
      const rw = right.split(/\s+/).filter(Boolean).length;
      if (lw >= 10 && rw >= 10) {
        const score = Math.abs(lw - rw);
        if (score < bestScore) {
          bestScore = score;
          bestSplit = [left, right];
        }
      }
    }
  }
  if (!bestSplit) return [trimmed];
  return [...splitSentenceIntoClauses(bestSplit[0]), ...splitSentenceIntoClauses(bestSplit[1])];
}

function splitScriptIntoNaturalUnits(rawScriptText, options = {}) {
  const clean = cleanSpokenCopyText(rawScriptText);
  if (!clean) return [];
  const sentenceFirst = Boolean(options?.sentenceFirst);
  const rawSentences = clean
    .split(/(?<=[.?!])\s+(?=[¿¡"«A-ZÁÉÍÓÚÑa-záéíóúñ0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);
  const pieces = [];
  for (const sent of rawSentences) {
    if (sentenceFirst) {
      pieces.push(sent);
    } else {
      pieces.push(...splitSentenceIntoClauses(sent));
    }
  }
  return pieces.map((rawText, idx) => {
    const stats = countSpokenSyllablesInText(rawText);
    const wordsCount = stats.wordsCount || rawText.split(/\s+/).filter(Boolean).length || 1;
    const syllablesCount = stats.syllablesCount || wordsCount * 2;
    const totalWeight = stats.totalWeight || syllablesCount * 2.4;
    return {
      index: idx,
      rawText,
      isSentenceEnd: /[.?!]["»)]*$/.test(rawText),
      wordsCount,
      syllablesCount,
      totalWeight,
    };
  });
}

function joinPackedUnitsText(units, startIdx, endIdx) {
  const slice = units.slice(startIdx, endIdx + 1);
  if (!slice.length) return '';
  let joined = slice.map((u) => u.rawText).join(' ').replace(/\s+/g, ' ').trim();
  if (startIdx > 0 && !units[startIdx - 1].isSentenceEnd) {
    joined = joined.replace(/^([¿¡"«(]*)([a-záéíóúñ])/, (_m, pre, ch) => `${pre}${ch.toUpperCase()}`);
  }
  if (!units[endIdx].isSentenceEnd) {
    if (/[,:;]$/.test(joined)) {
      joined = `${joined.slice(0, -1)}.`;
    } else if (!/[.?!]["»)]*$/.test(joined)) {
      joined = `${joined}.`;
    }
  }
  return cleanSpokenCopyText(joined);
}

function alignUnitsToMasterAudio(masterSamples, units, sr = SR) {
  if (!Array.isArray(units) || !units.length) return [];
  if (units.length === 1) {
    return [
      {
        ...units[0],
        startSample: 0,
        endSample: masterSamples.length,
        cleanStart: true,
        cleanEnd: true,
      },
    ];
  }
  const activity = sceneTiming.measureActivity(masterSamples, sr);
  if (!activity.valid) {
    const totalW = units.reduce((s, u) => s + (u.totalWeight || 1), 0) || 1;
    let cumW = 0;
    let prevS = 0;
    return units.map((u, idx) => {
      cumW += u.totalWeight || 1;
      const endS = idx === units.length - 1 ? masterSamples.length : Math.round((cumW / totalW) * masterSamples.length);
      const res = {
        ...u,
        startSample: prevS,
        endSample: endS,
        cleanStart: idx === 0,
        cleanEnd: idx === units.length - 1,
      };
      prevS = endS;
      return res;
    });
  }

  const frameSamples = Math.max(1, Math.round(0.01 * sr));
  const numFrames = Math.max(1, Math.floor(masterSamples.length / frameSamples));
  const env = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    let sumSq = 0;
    const base = f * frameSamples;
    for (let i = 0; i < frameSamples && base + i < masterSamples.length; i++) {
      const v = masterSamples[base + i];
      sumSq += v * v;
    }
    env[f] = Math.sqrt(sumSq / frameSamples);
  }

  const voicedThreshold = Math.max(0.008, (activity.coreThreshold || 0.005) * 1.4);
  const cleanSilenceThreshold = Math.max(0.0035, (activity.threshold || 0.0025) * 1.4);
  const cumVoiced = new Float32Array(numFrames + 1);
  for (let f = 0; f < numFrames; f++) {
    cumVoiced[f + 1] = cumVoiced[f] + (env[f] >= voicedThreshold ? 1 : 0);
  }
  const totalVoiced = cumVoiced[numFrames] || numFrames;

  const startF = Math.max(1, Math.floor(activity.activityStartSample / frameSamples));
  const endF = Math.min(numFrames - 1, Math.ceil(activity.activityEndSample / frameSamples));
  const valleys = [];
  let vStart = null;
  for (let f = startF; f <= endF; f++) {
    if (f < endF && env[f] < voicedThreshold) {
      if (vStart === null) vStart = f;
    } else if (vStart !== null) {
      const durFrames = f - vStart;
      if (durFrames >= 4) {
        let bestSubStart = -1;
        let bestSubLen = 0;
        let curSubStart = -1;
        for (let k = vStart; k < f; k++) {
          if (env[k] <= cleanSilenceThreshold) {
            if (curSubStart < 0) curSubStart = k;
            const len = k - curSubStart + 1;
            if (len > bestSubLen) {
              bestSubLen = len;
              bestSubStart = curSubStart;
            }
          } else {
            curSubStart = -1;
          }
        }
        let bestF;
        if (bestSubLen >= 4) {
          bestF = bestSubStart + Math.floor(bestSubLen / 2);
        } else {
          bestF = vStart + Math.floor(durFrames / 2);
          let minE = Infinity;
          for (let k = vStart; k < f; k++) {
            if (env[k] < minE) {
              minE = env[k];
              bestF = k;
            }
          }
        }
        const minRms = env[bestF];
        const isCleanSilence = bestSubLen >= 6 || (durFrames >= 7 && minRms <= cleanSilenceThreshold);
        valleys.push({
          frame: bestF,
          sample: bestF * frameSamples + Math.floor(frameSamples / 2),
          voicedPos: cumVoiced[bestF] / totalVoiced,
          timeSec: Number(((bestF * frameSamples) / sr).toFixed(2)),
          durationMs: durFrames * 10,
          minRms,
          isCleanSilence,
        });
      }
      vStart = null;
    }
  }

  const totalWeight = units.reduce((s, u) => s + (u.totalWeight || 1), 0) || 1;
  const numBoundaries = units.length - 1;
  const expectedFracs = [];
  const unitFracs = units.map((u) => (u.totalWeight || 1) / totalWeight);
  let cumW = 0;
  for (let b = 0; b < numBoundaries; b++) {
    cumW += units[b].totalWeight || 1;
    expectedFracs.push(cumW / totalWeight);
  }

  const candidatesByBoundary = [];
  for (let b = 0; b < numBoundaries; b++) {
    const expPos = expectedFracs[b];
    const windowCands = valleys.filter((v) => Math.abs(v.voicedPos - expPos) <= 0.14);
    const targetVoiced = expPos * totalVoiced;
    let fallbackF = startF;
    while (fallbackF < endF && cumVoiced[fallbackF] < targetVoiced) fallbackF++;
    const fallbackCand = {
      frame: fallbackF,
      sample: fallbackF * frameSamples,
      voicedPos: cumVoiced[fallbackF] / totalVoiced,
      timeSec: Number(((fallbackF * frameSamples) / sr).toFixed(2)),
      durationMs: 0,
      minRms: env[fallbackF] || 0.05,
      isCleanSilence: false,
      isFallback: true,
    };
    candidatesByBoundary.push(windowCands.length ? [...windowCands, fallbackCand] : [fallbackCand]);
  }

  const dp = candidatesByBoundary.map((cands) => new Float64Array(cands.length).fill(Infinity));
  const parent = candidatesByBoundary.map((cands) => new Int32Array(cands.length).fill(-1));

  for (let b = 0; b < numBoundaries; b++) {
    const cands = candidatesByBoundary[b];
    const expCum = expectedFracs[b];
    const expSeg = unitFracs[b];
    const isSent = units[b].isSentenceEnd;
    for (let j = 0; j < cands.length; j++) {
      const cur = cands[j];
      const valleyBonus = cur.isCleanSilence
        ? -Math.min(6.0, (cur.durationMs / 80) * (isSent ? 1.6 : 1.0)) - 5.0
        : cur.isFallback
          ? 250.0
          : 25.0 + cur.minRms * 100;
      const globalErr = 15.0 * ((cur.voicedPos - expCum) / 0.10) ** 2;
      if (b === 0) {
        const segErr = 20.0 * ((cur.voicedPos - expSeg) / Math.max(0.05, expSeg)) ** 2;
        dp[0][j] = segErr + globalErr + valleyBonus;
      } else {
        const prevCands = candidatesByBoundary[b - 1];
        for (let i = 0; i < prevCands.length; i++) {
          const prev = prevCands[i];
          if (cur.frame < prev.frame + 20) continue;
          const segDelta = cur.voicedPos - prev.voicedPos;
          const segErr = 20.0 * ((segDelta - expSeg) / Math.max(0.05, expSeg)) ** 2;
          let totalCost = dp[b - 1][i] + segErr + globalErr + valleyBonus;
          if (b === numBoundaries - 1) {
            const lastSegDelta = 1.0 - cur.voicedPos;
            const lastExpSeg = unitFracs[numBoundaries];
            totalCost += 20.0 * ((lastSegDelta - lastExpSeg) / Math.max(0.05, lastExpSeg)) ** 2;
          }
          if (totalCost < dp[b][j]) {
            dp[b][j] = totalCost;
            parent[b][j] = i;
          }
        }
      }
    }
  }

  let bestLastIdx = 0;
  let bestLastCost = Infinity;
  const lastCands = candidatesByBoundary[numBoundaries - 1];
  for (let j = 0; j < lastCands.length; j++) {
    if (dp[numBoundaries - 1][j] < bestLastCost) {
      bestLastCost = dp[numBoundaries - 1][j];
      bestLastIdx = j;
    }
  }

  const chosenBoundaries = new Array(numBoundaries);
  let curIdx = bestLastIdx;
  for (let b = numBoundaries - 1; b >= 0; b--) {
    chosenBoundaries[b] = candidatesByBoundary[b][curIdx] || candidatesByBoundary[b][0];
    curIdx = parent[b][curIdx] >= 0 ? parent[b][curIdx] : 0;
  }

  return units.map((u, idx) => ({
    ...u,
    startSample: idx === 0 ? 0 : chosenBoundaries[idx - 1].sample,
    endSample: idx === units.length - 1 ? masterSamples.length : chosenBoundaries[idx].sample,
    cleanStart: idx === 0 ? true : Boolean(chosenBoundaries[idx - 1].isCleanSilence),
    cleanEnd: idx === units.length - 1 ? true : Boolean(chosenBoundaries[idx].isCleanSilence),
  }));
}

function splitOverlongUnitTextWithoutLlm(rawText, measuredSec = 0) {
  const clean = cleanSpokenCopyText(rawText);
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  const byClause = splitClauseAtSemanticBoundary(clean, measuredSec);
  if (byClause) return [byClause.left, byClause.right];

  const minPunctWords = words.length >= 8 ? 4 : 1;
  const punctRe = /([,;:])\s+/g;
  let m;
  let bestPunct = null;
  let bestScore = Infinity;
  while ((m = punctRe.exec(clean)) !== null) {
    const splitPos = m.index + m[1].length;
    const left = clean.slice(0, splitPos).trim();
    const right = clean.slice(splitPos).trim();
    const lw = left.split(/\s+/).filter(Boolean).length;
    const rw = right.split(/\s+/).filter(Boolean).length;
    if (lw >= minPunctWords && rw >= minPunctWords) {
      const score = Math.abs(lw - rw);
      if (score < bestScore) {
        bestScore = score;
        bestPunct = [left, right];
      }
    }
  }
  if (bestPunct) return bestPunct;

  const mid = Math.max(1, Math.floor(words.length / 2));
  const connectorSet = new Set([
    'pero', 'porque', 'aunque', 'mientras', 'cuando', 'donde', 'como', 'para',
    'con', 'por', 'sobre', 'hacia', 'desde', 'hasta', 'sin', 'entre', 'que', 'y', 'o',
  ]);
  const minBound = words.length >= 8 ? 4 : 1;
  const maxBound = Math.max(minBound, words.length - minBound);
  let splitWordIdx = mid;
  let bestDist = Infinity;
  for (let k = Math.max(minBound, mid - 6); k <= Math.min(maxBound, mid + 6); k++) {
    const normW = words[k].toLowerCase().replace(/^[¿¡"«(]+|[.,;:?!)"»]+$/g, '');
    if (connectorSet.has(normW) && Math.abs(k - mid) < bestDist) {
      bestDist = Math.abs(k - mid);
      splitWordIdx = k;
    }
  }
  return [words.slice(0, splitWordIdx).join(' '), words.slice(splitWordIdx).join(' ')];
}

function packAlignedUnitsAudioFirst(masterSamples, alignedUnits, allowedSeconds = sceneTiming.ALLOWED_SECONDS, sr = SR, options = {}) {
  const U = alignedUnits.length;
  if (!U) return [];
  const allowed = sceneTiming.resolveAllowedSeconds({ allowedSeconds });
  const maxAllowed = allowed[allowed.length - 1] || 15;
  const minAllowed = allowed[0] || 3;
  const continuousFlowInt4to15 = options?.mode === 'continuous-flow-int-4-15';
  const continuousFlowSafe = options?.mode === 'continuous-flow-safe';
  const continuousFlow8to11 = options?.mode === 'continuous-flow-8-11s';
  const continuousFlow13to15 = options?.mode === 'continuous-flow-13-15s';
  const continuousFlowMode = continuousFlowInt4to15 || continuousFlowSafe || continuousFlow8to11 || continuousFlow13to15;
  const frameExactStage1 = Boolean(options?.frameExactStage1 ?? continuousFlowSafe);
  const safeMaxSec = Number(options?.preferredMaxSeconds) || (continuousFlowSafe ? (sceneTiming.FLOW_SAFE_MAX_SECONDS || 11) : 11);
  const hardMaxSec = Math.min(maxAllowed, Number(options?.hardMaxSeconds) || (continuousFlowSafe ? (sceneTiming.FLOW_HARD_PACK_MAX_SECONDS || 11.2) : (sceneTiming.FLOW_SOFT_PACK_MAX_SECONDS || 12)));
  const softMaxSec = Math.min(maxAllowed, Number(options?.softPackMaxSeconds) || sceneTiming.FLOW_SOFT_PACK_MAX_SECONDS || 12);
  const softMaxSyl = Number(options?.softMaxSyllables) || (continuousFlowSafe ? (sceneTiming.FLOW_SOFT_MAX_SYLLABLES || 70) : 75);
  const hardMaxSyl = Number(options?.hardMaxSyllables) || (continuousFlowSafe ? (sceneTiming.FLOW_HARD_MAX_SYLLABLES || 74) : 82);

  const spanCache = new Map();
  const measureSpan = (i, j) => {
    const key = `${i}:${j}`;
    if (spanCache.has(key)) return spanCache.get(key);
    const s0 = alignedUnits[i].startSample;
    const s1 = alignedUnits[j].endSample;
    const rawSpanSec = (s1 - s0) / sr;
    const maxRawSpanSec = maxAllowed + (i === 0 ? 3.0 : 0.75) + (j === U - 1 ? 3.0 : 0.75);
    if (rawSpanSec > maxRawSpanSec && j > i) {
      spanCache.set(key, null);
      return null;
    }
    const slice = masterSamples.subarray(s0, s1);
    const trimmed = sceneTiming.trimExterior(slice, sr);
    if (!trimmed.valid) {
      if (j > i) {
        spanCache.set(key, null);
        return null;
      }
    }
    const endSec = trimmed.valid ? trimmed.endSeconds : rawSpanSec;
    const protSec = trimmed.valid ? trimmed.protectedSeconds : rawSpanSec;
    if (protSec > maxAllowed && j > i) {
      spanCache.set(key, null);
      return null;
    }
    let syllablesCount = 0;
    for (let k = i; k <= j; k++) {
      const unitSyl = Number(alignedUnits[k]?.syllablesCount);
      if (Number.isFinite(unitSyl) && unitSyl > 0) {
        syllablesCount += unitSyl;
      } else if (alignedUnits[k]?.rawText) {
        syllablesCount += countSpokenSyllablesInText(alignedUnits[k].rawText).syllablesCount || 0;
      }
    }
    let directTarget = null;
    if (trimmed.valid) {
      for (const t of allowed) {
        if (sceneTiming.checkScene(trimmed.samples, t, sr, false, { allowedSeconds: allowed }).valid) {
          directTarget = t;
          break;
        }
      }
    }
    const closestTarget =
      allowed
        .slice()
        .sort((a, b) => Math.abs((a - IDEAL_TAIL_SEC) - endSec) - Math.abs((b - IDEAL_TAIL_SEC) - endSec))[0] || maxAllowed;
    const literalTarget = sceneTiming.computeFlowContainerTarget(endSec, protSec, { allowedSeconds: allowed });

    const info = {
      i,
      j,
      s0,
      s1,
      trimmed,
      endSec,
      protSec,
      syllablesCount,
      directTarget,
      targetSec: continuousFlowMode ? literalTarget : (directTarget || closestTarget),
      literalTarget,
      closestTarget,
      cleanCut: Boolean(alignedUnits[i].cleanStart && alignedUnits[j].cleanEnd),
      isSentenceEnd: Boolean(alignedUnits[j].isSentenceEnd),
    };
    spanCache.set(key, info);
    return info;
  };

  const dp = new Float64Array(U + 1).fill(Infinity);
  const nextPtr = new Int32Array(U + 1).fill(-1);
  dp[U] = 0;

  for (let i = U - 1; i >= 0; i--) {
    for (let j = i; j < U; j++) {
      const span = measureSpan(i, j);
      if (!span) {
        if (j > i) continue;
        break;
      }
      const d = span.endSec;
      let cost = continuousFlowInt4to15 ? 75.0 : continuousFlowSafe ? 60.0 : 100.0;
      if (continuousFlowInt4to15) {
        if (span.protSec > maxAllowed) {
          if (j > i) continue;
          cost += 10000.0 + (span.protSec - maxAllowed) * 1000.0;
        }
        const intTarget = span.literalTarget;
        const intCheck = span.trimmed.valid
          ? sceneTiming.checkScene(span.trimmed.samples, intTarget, sr, false, { allowedSeconds: allowed })
          : null;
        const tail = intCheck && Number.isFinite(intCheck.tailSeconds)
          ? intCheck.tailSeconds
          : Math.max(0, intTarget - d);
        const minSpeechFloor = Math.max(3.5, minAllowed - MAX_TAIL_SEC);
        if (tail > MAX_TAIL_SEC || d < minSpeechFloor) {
          cost +=
            300.0 +
            Math.max(0, tail - MAX_TAIL_SEC) * 500.0 +
            (d < minSpeechFloor ? (minSpeechFloor - d) * 350.0 : 0);
        } else {
          cost += Math.abs(tail - IDEAL_TAIL_SEC) * 8.0;
        }
        if (i === 0) {
          if (d > 8.0) cost += (d - 8.0) * 6.0;
        } else {
          const prefMax = Math.min(maxAllowed, Number(options?.preferredMaxSeconds) || 14.0);
          if (d < 5.5 && j < U - 1) cost += (5.5 - d) * 3.0;
          else if (d > prefMax) cost += (d - prefMax) * 8.0;
        }
        if (!span.isSentenceEnd) cost += 45.0;
        if (span.cleanCut) cost -= 8.0;
        else cost += 35.0;
      } else if (continuousFlowSafe) {
        // Hard constraint: NEVER merge multiple units past <= 68 RAE syllables or <= 10.5s spoken span
        if (j > i && (span.syllablesCount > hardMaxSyl || d > hardMaxSec)) {
          continue;
        }
        const tail = frameExactStage1 ? 0 : Math.max(0, span.literalTarget - d);
        const tailPenalty = frameExactStage1
          ? 0
          : tail > MAX_TAIL_SEC
            ? 10.0 + (tail - MAX_TAIL_SEC) * 20.0
            : Math.abs(tail - IDEAL_TAIL_SEC) * 1.8;
        if (span.protSec > maxAllowed) {
          cost += 400.0 + (span.protSec - maxAllowed) * 100.0;
        } else if (d >= 5.0 && d <= safeMaxSec) {
          // Sweet spot: clean breathable Flow spans up to safeMaxSec without forcing overpacked merges past hardMaxSec/hardMaxSyl
          const sweetPeak = Math.max(7.5, safeMaxSec - 0.5);
          const minPref = Math.max(5.0, Math.min(7.0, Number(options?.preferredMinSeconds) || 7.0));
          const preferMidPenalty =
            d < minPref ? (minPref - d) * 2.2 : d > sweetPeak ? (d - sweetPeak) * 3.0 : (sweetPeak - d) * 0.6;
          cost += preferMidPenalty + tailPenalty;
        } else if (d > safeMaxSec) {
          cost += 16.0 + (d - safeMaxSec) * 22.0 + tailPenalty;
        } else if (j === U - 1) {
          if (d < 2.8 && U > 1) {
            cost += 38.0 + (2.8 - d) * 18.0;
          } else {
            cost += 4.0 + (5.0 - d) * 1.8 + tailPenalty * 0.7;
          }
        } else {
          cost += 12.0 + Math.min(24.0, (5.0 - d) * 4.5) + tailPenalty * 0.6;
        }
        if (j > i && span.syllablesCount > softMaxSyl) {
          cost += (span.syllablesCount - softMaxSyl) * 8.0;
        }
        if (span.cleanCut) cost -= 6.0;
        if (!span.isSentenceEnd) cost += 3.5;
      } else if (continuousFlow8to11) {
        const tail = Math.max(0, span.literalTarget - d);
        const tailPenalty =
          tail > MAX_TAIL_SEC
            ? 10.0 + (tail - MAX_TAIL_SEC) * 20.0
            : Math.abs(tail - IDEAL_TAIL_SEC) * 1.8;
        if (span.protSec > maxAllowed) {
          cost += 400.0 + (span.protSec - maxAllowed) * 100.0;
        } else if (d > softMaxSec && j > i) {
          cost += 120.0 + (d - softMaxSec) * 45.0 + tailPenalty;
        } else if (d > safeMaxSec && j > i) {
          cost += 22.0 + (d - safeMaxSec) * 28.0 + tailPenalty;
        } else if (d >= 7.5) {
          // Sweet spot: breathable 8-11s Flow clips with <= 75 syllables and tight <= 0.50s final tails
          cost += Math.max(0, safeMaxSec - d) * 1.4 + tailPenalty;
        } else if (j === U - 1) {
          if (d < 3.5 && U > 1) {
            cost += 55.0 + (3.5 - d) * 20.0;
          } else {
            cost += 6.0 + (7.5 - d) * 1.5 + tailPenalty * 0.7;
          }
        } else {
          cost += 24.0 + Math.min(40.0, (7.5 - d) * 5.0) + tailPenalty * 0.6;
        }
        if (j > i && span.syllablesCount > hardMaxSyl) {
          cost += 140.0 + (span.syllablesCount - hardMaxSyl) * 15.0;
        } else if (j > i && span.syllablesCount > softMaxSyl) {
          cost += (span.syllablesCount - softMaxSyl) * 12.0;
        }
        if (span.cleanCut) cost -= 6.0;
        if (!span.isSentenceEnd) cost += 3.5;
      } else if (continuousFlow13to15) {
        const tail = Math.max(0, span.literalTarget - d);
        const tailPenalty =
          tail > MAX_TAIL_SEC
            ? 6.0 + (tail - MAX_TAIL_SEC) * 14.0
            : Math.abs(tail - IDEAL_TAIL_SEC) * 1.5;
        if (span.protSec > maxAllowed) {
          cost += 400.0 + (span.protSec - maxAllowed) * 100.0;
        } else if (d >= 12.2) {
          // Strongly prioritize 13–15s Flow blocks while favoring tight <= 0.50s final tails
          cost += (maxAllowed - d) * 1.5 + tailPenalty;
        } else if (j === U - 1) {
          if (d < 2.4 && U > 1) {
            cost += 65.0 + (minAllowed - d) * 25.0;
          } else {
            cost += 8.0 + (12.2 - d) * 1.2 + tailPenalty * 0.6;
          }
        } else if (d >= 9.5) {
          cost += 28.0 + (12.2 - d) * 6.0 + tailPenalty * 0.8;
        } else {
          cost += 45.0 + Math.min(40.0, (9.5 - d) * 5.0) + tailPenalty * 0.5;
        }
        if (span.cleanCut) cost -= 6.0;
        if (!span.isSentenceEnd) cost += 3.5;
      } else {
        if (d > maxAllowed) {
          cost += 250.0 + (d - maxAllowed) * 80.0;
        } else if (d >= 11.5) {
          cost += (maxAllowed - IDEAL_TAIL_SEC - d) * 1.5;
        } else if (d >= 9.5) {
          cost += 6.0 + (11.5 - d) * 6.0;
        } else if (j === U - 1) {
          cost += 14.0 + (9.5 - d) * 7.0;
        } else {
          cost += 45.0 + (9.5 - d) * 15.0;
        }
        if (d < minAllowed - MAX_TAIL_SEC && U > 1) cost += 400.0;
        if (span.directTarget && span.cleanCut) {
          const tail = span.directTarget - d;
          cost -= 8.0 + 4.0 * (1 - Math.abs(tail - IDEAL_TAIL_SEC) / IDEAL_TAIL_SEC);
        }
        if (!span.isSentenceEnd) cost += 3.5;
      }

      const total = cost + dp[j + 1];
      if (total < dp[i]) {
        dp[i] = total;
        nextPtr[i] = j;
      }
    }
  }

  const spans = [];
  let cur = 0;
  while (cur < U) {
    const end = nextPtr[cur] >= cur ? nextPtr[cur] : cur;
    spans.push(measureSpan(cur, end));
    cur = end + 1;
  }
  return spans.filter(Boolean);
}

function deriveSceneRoleFromBlock(blockCopy, idx, totalBlocks) {
  if (idx === 0) return 'Hook inicial';
  if (idx === totalBlocks - 1 && totalBlocks > 1 && /\b(?:opinas|like|coment|compart|s[ií]gue)\b/i.test(blockCopy)) {
    return 'Cierre y CTA';
  }
  const stripped = String(blockCopy || '')
    .replace(/^(?:pero|y\s+hoy|y\s+ahora|por\s+eso|adem[aá]s|sin\s+embargo|pi[eé]nsalo\s+un\s+segundo|de\s+una\s+vez\s+por\s+todas)[,:\s]*/i, '')
    .replace(/^(?:cuando|como|porque|aunque|mientras|donde)\s+(?:un|una|el|la|los|las)?\s*/i, '')
    .trim();
  return shortenTitleOrSceneName(stripped || blockCopy, `Escena ${idx + 1}`, 4);
}

function naturalVoiceTakes(text, maxWords, pausePlan = []) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const takes = [];
  for (let start = 0; start < words.length;) {
    const edge = pausePlan.find(p => p.afterWord > start && p.afterWord <= start + maxWords);
    let end = edge ? edge.afterWord : Math.min(start + maxWords, words.length);
    if (!edge && end < words.length) {
      // Prefer a sentence or clause boundary without turning every clause into a new voice take.
      for (const punctuation of [/[.!?…]["»)]*$/, /[,;:]["»)]*$/]) {
        let candidate = end;
        while (candidate > start + maxWords / 2 && !punctuation.test(words[candidate - 1])) candidate--;
        if (candidate > start + maxWords / 2) {
          end = candidate;
          break;
        }
      }
    }
    takes.push(words.slice(start, end).join(' '));
    start = end;
  }
  return takes;
}

async function buildAudioFirstPlanAndSlices({
  apiKey,
  voiceId = 'auto',
  cleanedInputScript,
  allowedSeconds = sceneTiming.ALLOWED_SECONDS,
  calibrationPolicy = null,
  packingMode = null,
}) {
  const resolvedPackingMode =
    packingMode ||
    calibrationPolicy?.packingMode ||
    'continuous-flow-int-4-15';
  const allowed =
    resolvedPackingMode === 'continuous-flow-int-4-15' && !Array.isArray(calibrationPolicy?.allowedSeconds)
      ? sceneTiming.FLOW_INTEGER_ALLOWED_SECONDS
      : sceneTiming.resolveAllowedSeconds({ ...(calibrationPolicy || {}), allowedSeconds });
  const resolved = resolveVoiceIdForRegister('normal', voiceId);
  const style = buildNaturalHumanStyleForScene({}, resolved);
  const voiceOnly = resolvedPackingMode === 'voice-only';
  const units = voiceOnly ? [] : splitScriptIntoNaturalUnits(cleanedInputScript, {
    sentenceFirst: resolvedPackingMode === 'continuous-flow-int-4-15',
  });
  if (!cleanedInputScript.trim() || (!voiceOnly && !units.length)) throw new Error('El guion está vacío.');

  updateJobStatus({
    active: true,
    step: 1,
    totalSteps: 4,
    progress: 8,
    title: 'Etapa 1 · Generando audio maestro 1.0x',
    detail: 'Convirtiendo primero el guion completo en audio para medir y cortar por segundos reales.',
  });

  // Synthesize script in fresh <=95-word (~30-35s) sentence chunks at 1.0x to prevent voice fatigue/hoarseness on long takes
  const MAX_MASTER_TTS_CHUNK_WORDS = 95;
  const pausePlan = calibrationPolicy?.pausePlan || [];
  const chunkTexts = voiceOnly ? naturalVoiceTakes(cleanedInputScript, MAX_MASTER_TTS_CHUNK_WORDS, pausePlan) : [];
  let curWords = 0;
  let curTextParts = [];
  for (let i = 0; i < units.length; i++) {
    const chunkIdx = chunkTexts.length;
    units[i]._chunkIdx = chunkIdx;
    curTextParts.push(units[i].rawText);
    curWords += units[i].wordsCount;
    if (curWords >= MAX_MASTER_TTS_CHUNK_WORDS && units[i].isSentenceEnd && i < units.length - 1) {
      chunkTexts.push(curTextParts.join(' '));
      curTextParts = [];
      curWords = 0;
    }
  }
  if (curTextParts.length) chunkTexts.push(curTextParts.join(' '));

  const chunkSamplesList = [];
  for (let c = 0; c < chunkTexts.length; c++) {
    const ttsChunk = buildTaggedCopyForRegister(chunkTexts[c], resolved.voiceId);
    const label = chunkTexts.length === 1 ? 'Audio maestro completo' : `Audio maestro tramo ${c + 1}/${chunkTexts.length}`;
    const take = async bypassCache => extractPcmFloat(await synthesizeSegmentCached(
      apiKey, resolved.voiceId, style, ttsChunk, label, {bypassCache}
    ));
    let pcm = await take(false);
    // Digital silence is a broken take, not an artistic pause or a pronunciation decision.
    if (voiceOnly && calibrationPolicy?.retrySilentTake && !pcm.some(Boolean)) {
      pcm = await take(true);
      if (!pcm.some(Boolean)) throw new Error(`${label} sigue sin señal tras repetir el bloque.`);
    }
    chunkSamplesList.push(c === 0 && chunkTexts.length === 1 ? pcm : sceneTiming.trimExterior(pcm, SR).samples);
  }

  if (voiceOnly) {
    // These are speech synthesis takes, not intended as scene cuts. Keep each natural pause.
    const bloques = chunkTexts.map((text, idx) => ({
      bloque: idx + 1, needsFlow: false, bookendLiteral: true, duracion_fija: false,
      copy_bloque: text, copy_original_bloque: text, emocion_principal: 'normal', registro_voz: 'normal',
    }));
    if (pausePlan.length) {
      const frames = new Map(pausePlan.map(p => [p.afterWord, Math.ceil(p.durationMs * 24 / 1000)]));
      if (frames.has(0)) bloques[0].pauseBeforeFrames = frames.get(0);
      let count = 0;
      for (const block of bloques) {
        count += block.copy_bloque.split(/\s+/u).length;
        if (frames.has(count)) block.pauseAfterFrames = frames.get(count);
      }
    }
    return {
      tema: shortenTitleOrSceneName(cleanedInputScript, 'Locución', 5),
      originalFullScript: cleanedInputScript, bloques,
      calibrationPolicy: { ...calibrationPolicy, packingMode: 'voice-only' },
      _audioFirstCandidates: chunkSamplesList.map((pcm, i) => ({
        measured: extractSpokenPhrasesFromBlock1x(pcm, chunkTexts[i]), cleanCut: true, voiceId: resolved.voiceId,
      })),
    };
  }

  const interChunkGap = Math.round(0.35 * SR);
  const chunkOffsets = [];
  let masterSamples;
  if (chunkSamplesList.length === 1) {
    chunkOffsets.push(0);
    masterSamples = chunkSamplesList[0];
  } else {
    const totalLen = chunkSamplesList.reduce((s, a) => s + a.length, 0) + interChunkGap * (chunkSamplesList.length - 1);
    masterSamples = new Float32Array(totalLen);
    let offset = 0;
    for (let c = 0; c < chunkSamplesList.length; c++) {
      chunkOffsets.push(offset);
      masterSamples.set(chunkSamplesList[c], offset);
      offset += chunkSamplesList[c].length;
      if (c < chunkSamplesList.length - 1) offset += interChunkGap;
    }
  }

  const alignUnitsByChunk = (unitList) => {
    if (chunkSamplesList.length <= 1) {
      return alignUnitsToMasterAudio(masterSamples, unitList, SR);
    }
    const halfGap = Math.floor(interChunkGap / 2);
    const combined = [];
    for (let c = 0; c < chunkSamplesList.length; c++) {
      const group = unitList
        .filter((u) => (u._chunkIdx ?? 0) === c)
        .map((u, idx) => ({ ...u, index: idx }));
      if (!group.length) continue;
      const localAligned = alignUnitsToMasterAudio(chunkSamplesList[c], group, SR);
      const baseOff = chunkOffsets[c];
      const chunkLen = chunkSamplesList[c].length;
      for (let k = 0; k < localAligned.length; k++) {
        const lu = localAligned[k];
        const isFirstInChunk = k === 0;
        const isLastInChunk = k === localAligned.length - 1;
        const globalStart = isFirstInChunk
          ? (c === 0 ? 0 : baseOff - halfGap)
          : baseOff + lu.startSample;
        const globalEnd = isLastInChunk
          ? (c === chunkSamplesList.length - 1 ? masterSamples.length : baseOff + chunkLen + (interChunkGap - halfGap))
          : baseOff + lu.endSample;
        combined.push({
          ...lu,
          index: combined.length,
          _chunkIdx: c,
          startSample: globalStart,
          endSample: globalEnd,
          cleanStart: isFirstInChunk ? true : lu.cleanStart,
          cleanEnd: isLastInChunk ? true : lu.cleanEnd,
        });
      }
    }
    return combined;
  };

  let alignedUnits = alignUnitsByChunk(units);
  const firstSentence = cleanedInputScript.split(/[.?!]/)[0] || cleanedInputScript;
  const tema = shortenTitleOrSceneName(firstSentence, 'Proyecto Voz Ciro', 5);

  if (resolvedPackingMode === 'bookend-only') {
    const samplesPerFrame = Math.round(SR / 24);
    const maxAllowed = allowed[allowed.length - 1] || 15;
    const fullTrimmed = sceneTiming.trimExterior(masterSamples, SR);
    const totalSpeechSec = fullTrimmed.valid ? fullTrimmed.endSeconds : masterSamples.length / SR;
    const TAIL_PAUSE_SEC = 0.15;

    const splitEdgeUnitAtPunctuation = (rawText, preferSide) => {
      const trimmed = String(rawText || '').trim();
      const punctRe = /([,;:])\s+/g;
      let m;
      let best = null;
      let bestCost = Infinity;
      while ((m = punctRe.exec(trimmed)) !== null) {
        const splitPos = m.index + m[1].length;
        const left = trimmed.slice(0, splitPos).trim();
        const right = trimmed.slice(splitPos).trim();
        const lw = left.split(/\s+/).filter(Boolean).length;
        const rw = right.split(/\s+/).filter(Boolean).length;
        if (lw < 4 || rw < 4) continue;
        const targetWords = preferSide === 'head' ? 10 : 12;
        const edgeWords = preferSide === 'head' ? lw : rw;
        const maxEdgeWords = preferSide === 'head' ? 17 : 23;
        if (edgeWords > maxEdgeWords) continue;
        const cost = Math.abs(edgeWords - targetWords);
        if (cost < bestCost) {
          bestCost = cost;
          best = [left, right];
        }
      }
      return best;
    };

    const makeNaturalUnitObj = (rawText, idx) => {
      const stats = countSpokenSyllablesInText(rawText);
      const wordsCount = stats.wordsCount || rawText.split(/\s+/).filter(Boolean).length || 1;
      const syllablesCount = stats.syllablesCount || wordsCount * 2;
      const totalWeight = stats.totalWeight || syllablesCount * 2.4;
      return {
        index: idx,
        rawText,
        isSentenceEnd: /[.?!]["»)]*$/.test(rawText),
        wordsCount,
        syllablesCount,
        totalWeight,
      };
    };

    const measureRawSpanFor = (unitArr, i, j) => {
      const s0 = unitArr[i].startSample;
      const s1 = unitArr[j].endSample;
      const rawSlice = masterSamples.subarray(s0, s1);
      const blockCopy = unitArr
        .slice(i, j + 1)
        .map((u) => u.rawText)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const measuredSlice = extractSpokenPhrasesFromBlock1x(rawSlice, blockCopy, {
        isWhispered: resolved.registerKey === 'susurrando',
      });
      const speechSec = measuredSlice.valid ? measuredSlice.endSeconds : (s1 - s0) / SR;
      const protSec = measuredSlice.valid ? measuredSlice.protectedSec : speechSec;
      const cleanCut = Boolean(unitArr[i].cleanStart && unitArr[j].cleanEnd);
      return { i, j, s0, s1, blockCopy, measuredSlice, speechSec, protSec, cleanCut };
    };
    const flowIntForSpan = (sp) => Math.max(3, Math.ceil(Math.max(sp.protSec, sp.speechSec + TAIL_PAUSE_SEC)));

    if (totalSpeechSec > 12 && alignedUnits.length >= 1) {
      let currentTexts = units.map((u) => u.rawText);
      const firstSpan = measureRawSpanFor(alignedUnits, 0, 0);
      if (flowIntForSpan(firstSpan) > 6) {
        const headSplit = splitEdgeUnitAtPunctuation(currentTexts[0], 'head');
        if (headSplit) {
          const candTexts = [headSplit[0], headSplit[1], ...currentTexts.slice(1)];
          const candAligned = alignUnitsToMasterAudio(
            masterSamples,
            candTexts.map((txt, idx) => makeNaturalUnitObj(txt, idx)),
            SR,
          );
          const candFirst = measureRawSpanFor(candAligned, 0, 0);
          if (candFirst.cleanCut && flowIntForSpan(candFirst) <= 6) {
            currentTexts = candTexts;
            alignedUnits = candAligned;
          }
        }
      }
      if (currentTexts.length >= 2) {
        const lastAlignedIdx = alignedUnits.length - 1;
        const lastSpan = measureRawSpanFor(alignedUnits, lastAlignedIdx, lastAlignedIdx);
        if (flowIntForSpan(lastSpan) > 8) {
          const tailSplit = splitEdgeUnitAtPunctuation(currentTexts[currentTexts.length - 1], 'tail');
          if (tailSplit) {
            const candTexts = [...currentTexts.slice(0, -1), tailSplit[0], tailSplit[1]];
            const candAligned = alignUnitsToMasterAudio(
              masterSamples,
              candTexts.map((txt, idx) => makeNaturalUnitObj(txt, idx)),
              SR,
            );
            const candLast = measureRawSpanFor(candAligned, candAligned.length - 1, candAligned.length - 1);
            if (candLast.cleanCut && flowIntForSpan(candLast) <= 8) {
              currentTexts = candTexts;
              alignedUnits = candAligned;
            }
          }
        }
      }
    }

    const U = alignedUnits.length;
    const measureRawSpan = (i, j) => measureRawSpanFor(alignedUnits, i, j);
    const bodyFramesForSpan = (sp) => {
      const minSamples = Math.max(
        sp.measuredSlice?.samples?.length || 1,
        Math.round((sp.speechSec + 0.18) * SR),
      );
      const frameCount = Math.max(24, Math.ceil(minSamples / samplesPerFrame));
      return {
        frameCount,
        duracionSeg: Number((frameCount / 24).toFixed(6)),
        duracionMs: Math.round((frameCount * 1000) / 24),
      };
    };

    const bookendSpecs = [];
    if (totalSpeechSec <= 12 || U === 1) {
      const sp = measureRawSpan(0, U - 1);
      if (flowIntForSpan(sp) <= maxAllowed) {
        const dur = flowIntForSpan(sp);
        bookendSpecs.push({
          span: sp,
          rol: 'Hook inicial',
          needsFlow: true,
          duracionSeg: dur,
          duracionMs: dur * 1000,
          frameCount: dur * 24,
        });
      } else {
        const bf = bodyFramesForSpan(sp);
        bookendSpecs.push({
          span: sp,
          rol: 'Desarrollo visual continuo',
          needsFlow: false,
          duracionSeg: bf.duracionSeg,
          duracionMs: bf.duracionMs,
          frameCount: bf.frameCount,
        });
      }
    } else if (U === 2) {
      const sp1 = measureRawSpan(0, 0);
      const sp2 = measureRawSpan(1, 1);
      for (const [sp, rol, maxBookendSec] of [
        [sp1, 'Hook inicial', 6],
        [sp2, 'Cierre', 8],
      ]) {
        if (flowIntForSpan(sp) <= maxBookendSec) {
          const dur = flowIntForSpan(sp);
          bookendSpecs.push({
            span: sp,
            rol,
            needsFlow: true,
            duracionSeg: dur,
            duracionMs: dur * 1000,
            frameCount: dur * 24,
          });
        } else {
          const bf = bodyFramesForSpan(sp);
          bookendSpecs.push({
            span: sp,
            rol: 'Desarrollo visual continuo',
            needsFlow: false,
            duracionSeg: bf.duracionSeg,
            duracionMs: bf.duracionMs,
            frameCount: bf.frameCount,
          });
        }
      }
    } else {
      const candHook0 = measureRawSpan(0, 0);
      const candHook1 = U >= 4 ? measureRawSpan(0, 1) : null;
      const hookEnd =
        candHook1 &&
        flowIntForSpan(candHook1) <= 6 &&
        (candHook0.speechSec < 2.8 || !alignedUnits[0].isSentenceEnd)
          ? 1
          : 0;
      const hookSpan = hookEnd === 1 ? candHook1 : candHook0;

      const candClose1 = measureRawSpan(U - 1, U - 1);
      const candClose2 = U - 2 >= hookEnd + 2 ? measureRawSpan(U - 2, U - 1) : null;
      const penultimateDirectClose = Boolean(
        alignedUnits[U - 2] &&
        (/\b(ahora\s+cu[eé]ntame|cu[eé]ntame|comentarios|comenta|d[eé]jame\s+saber|qu[eé]\s+opinas|s[ií]gueme|suscr[ií]bete|comparte\s+este)\b/i.test(
          alignedUnits[U - 2].text || '',
        ) ||
          /\?\s*$/.test(String(alignedUnits[U - 2].text || '').trim())),
      );
      const closeStart =
        candClose2 &&
        flowIntForSpan(candClose2) <= (penultimateDirectClose ? 10 : 8) &&
        (candClose1.speechSec < 2.8 || !alignedUnits[U - 2].isSentenceEnd || penultimateDirectClose)
          ? U - 2
          : U - 1;
      const closeSpan = closeStart === U - 2 ? candClose2 : candClose1;

      const bodySpan = measureRawSpan(hookEnd + 1, closeStart - 1);
      const hookDur = Math.min(maxAllowed, flowIntForSpan(hookSpan));
      const closeDur = Math.min(maxAllowed, flowIntForSpan(closeSpan));
      const bodyFrames = bodyFramesForSpan(bodySpan);

      if (flowIntForSpan(hookSpan) <= maxAllowed) {
        bookendSpecs.push({
          span: hookSpan,
          rol: 'Hook inicial',
          needsFlow: true,
          duracionSeg: hookDur,
          duracionMs: hookDur * 1000,
          frameCount: hookDur * 24,
        });
      } else {
        const hf = bodyFramesForSpan(hookSpan);
        bookendSpecs.push({
          span: hookSpan,
          rol: 'Hook inicial',
          needsFlow: false,
          duracionSeg: hf.duracionSeg,
          duracionMs: hf.duracionMs,
          frameCount: hf.frameCount,
        });
      }

      bookendSpecs.push({
        span: bodySpan,
        rol: 'Desarrollo visual continuo',
        needsFlow: false,
        duracionSeg: bodyFrames.duracionSeg,
        duracionMs: bodyFrames.duracionMs,
        frameCount: bodyFrames.frameCount,
      });

      if (flowIntForSpan(closeSpan) <= maxAllowed) {
        bookendSpecs.push({
          span: closeSpan,
          rol: 'Cierre',
          needsFlow: true,
          duracionSeg: closeDur,
          duracionMs: closeDur * 1000,
          frameCount: closeDur * 24,
        });
      } else {
        const cf = bodyFramesForSpan(closeSpan);
        bookendSpecs.push({
          span: closeSpan,
          rol: 'Cierre',
          needsFlow: false,
          duracionSeg: cf.duracionSeg,
          duracionMs: cf.duracionMs,
          frameCount: cf.frameCount,
        });
      }
    }

    const audioFirstCandidates = [];
    const bloques = bookendSpecs.map((spec, idx) => {
      audioFirstCandidates.push({
        measured: spec.span.measuredSlice,
        cleanCut: spec.span.cleanCut,
        directTarget: spec.needsFlow ? spec.duracionSeg : null,
        voiceId: resolved.voiceId,
      });
      return {
        bloque: idx + 1,
        duracion_objetivo_seg: spec.duracionSeg,
        duracion_ms: spec.duracionMs,
        frame_count_24fps: spec.frameCount,
        needsFlow: spec.needsFlow,
        bookendLiteral: true,
        duracion_fija: false,
        rol: spec.rol,
        emocion_principal: 'normal',
        registro_voz: 'normal',
        style_tts_en: '',
        copy_original_bloque: spec.span.blockCopy,
        copy_bloque: spec.span.blockCopy,
        copy_tts_con_tags: spec.span.blockCopy,
        copy_modificado: false,
        palabras_enfasis: [],
      };
    });

    const plan = {
      tema,
      originalFullScript: cleanedInputScript,
      semanticCheck: {
        equivalent: true,
        preservesFacts: true,
        noAddedClaims: true,
        causalOrderPreserved: true,
        referentsIntact: true,
        transitionsCoherent: true,
        violations: [],
        method: 'unchanged_text',
      },
      calibrationPolicy: {
        policyId: calibrationPolicy?.policyId || 'bookend-presenter-v1',
        packingMode: 'bookend-only',
        allowedSeconds: allowed,
        maxTailSeconds: MAX_TAIL_SEC,
        preferredMinSeconds: 3,
        packToMaxDuration: false,
        strategy: 'bookend-presenter-v1',
      },
      bloques,
      _audioFirstCandidates: audioFirstCandidates,
    };
    return plan;
  }

  if (resolvedPackingMode !== 'all-flow') {
    const maxAllowed = allowed[allowed.length - 1] || 15;
    const minAllowed = allowed[0] || 3;
    const makeUnitMeta = (rawText, idx, chunkIdx = 0) => {
      const stats = countSpokenSyllablesInText(rawText);
      const wordsCount = stats.wordsCount || rawText.split(/\s+/).filter(Boolean).length || 1;
      const syllablesCount = stats.syllablesCount || wordsCount * 2;
      const totalWeight = stats.totalWeight || syllablesCount * 2.4;
      return {
        index: idx,
        _chunkIdx: chunkIdx,
        rawText,
        isSentenceEnd: /[.?!]["»)]*$/.test(rawText),
        wordsCount,
        syllablesCount,
        totalWeight,
      };
    };

    const activeContinuousMode =
      resolvedPackingMode === 'continuous-flow-13-15s'
        ? 'continuous-flow-13-15s'
        : resolvedPackingMode === 'continuous-flow-8-11s'
          ? 'continuous-flow-8-11s'
          : 'continuous-flow-int-4-15';
    const isContinuousInt4to15 = activeContinuousMode === 'continuous-flow-int-4-15';
    const frameExactStage1 = isContinuousInt4to15 ? false : Boolean(calibrationPolicy?.frameExactStage1);

    for (let splitPass = 0; splitPass < 6; splitPass++) {
      let splitHappened = false;
      const nextUnitEntries = [];
      for (let uIdx = 0; uIdx < alignedUnits.length; uIdx++) {
        const u = alignedUnits[uIdx];
        const uChunk = u._chunkIdx ?? 0;
        const uSlice = masterSamples.subarray(u.startSample, u.endSample);
        const uTrim = sceneTiming.trimExterior(uSlice, SR);
        const uProtSec = uTrim.valid ? uTrim.protectedSeconds : (u.endSample - u.startSample) / SR;
        const uEndSec = uTrim.valid ? uTrim.endSeconds : uProtSec;
        if (uProtSec > maxAllowed) {
          const splitPair = splitOverlongUnitTextWithoutLlm(u.rawText, uEndSec);
          if (splitPair && splitPair[0] && splitPair[1]) {
            nextUnitEntries.push([splitPair[0], uChunk], [splitPair[1], uChunk]);
            splitHappened = true;
            continue;
          }
        }
        nextUnitEntries.push([u.rawText, uChunk]);
      }
      if (!splitHappened) break;
      alignedUnits = alignUnitsByChunk(
        nextUnitEntries.map(([txt, cIdx], idx) => makeUnitMeta(txt, idx, cIdx)),
      );
    }

    let packedSpans = packAlignedUnitsAudioFirst(masterSamples, alignedUnits, allowed, SR, {
      mode: activeContinuousMode,
      frameExactStage1,
      preferredMinSeconds: calibrationPolicy?.preferredMinSeconds,
      preferredMaxSeconds: calibrationPolicy?.preferredMaxSeconds,
      hardMaxSeconds: calibrationPolicy?.hardMaxSeconds,
      softMaxSyllables: calibrationPolicy?.softMaxSyllables,
      hardMaxSyllables: calibrationPolicy?.hardMaxSyllables,
    });

    // In continuous-flow-int-4-15, if an isolated single sentence is trapped in a dead zone (tail > 0.50s)
    // and contains a clean punctuation clause [,;:] (>= 4 words each side), try splitting ONLY that clause
    // and keep the new alignment only if it strictly improves clean integer-tail compliance with cleanEnd.
    if (isContinuousInt4to15 && packedSpans.length > 0) {
      const countDeadZones = (spans) =>
        spans.filter((sp) => {
          const t = sp.literalTarget;
          const tail = Math.max(0, t - sp.endSec);
          return tail > MAX_TAIL_SEC || sp.endSec < Math.max(3.5, minAllowed - MAX_TAIL_SEC);
        }).length;
      const baseDead = countDeadZones(packedSpans);
      if (baseDead > 0) {
        const candEntries = [];
        let splitAnyClause = false;
        const deadUnitIndices = new Set();
        for (const sp of packedSpans) {
          if (sp.i === sp.j) {
            const tail = Math.max(0, sp.literalTarget - sp.endSec);
            if (tail > MAX_TAIL_SEC && alignedUnits.length > 1) deadUnitIndices.add(sp.i);
          }
        }
        for (let uIdx = 0; uIdx < alignedUnits.length; uIdx++) {
          const u = alignedUnits[uIdx];
          const uChunk = u._chunkIdx ?? 0;
          if (deadUnitIndices.has(uIdx) && /[,;:]\s+/.test(u.rawText)) {
            const punctRe = /([,;:])\s+/g;
            let m;
            let bestPair = null;
            let bestDiff = Infinity;
            while ((m = punctRe.exec(u.rawText)) !== null) {
              const pos = m.index + m[1].length;
              const left = u.rawText.slice(0, pos).trim();
              const right = u.rawText.slice(pos).trim();
              const lw = left.split(/\s+/).filter(Boolean).length;
              const rw = right.split(/\s+/).filter(Boolean).length;
              if (lw >= 4 && rw >= 4 && Math.abs(lw - rw) < bestDiff) {
                bestDiff = Math.abs(lw - rw);
                bestPair = [left, right];
              }
            }
            if (bestPair) {
              candEntries.push([bestPair[0], uChunk], [bestPair[1], uChunk]);
              splitAnyClause = true;
              continue;
            }
          }
          candEntries.push([u.rawText, uChunk]);
        }
        if (splitAnyClause) {
          const candAligned = alignUnitsByChunk(
            candEntries.map(([txt, cIdx], idx) => makeUnitMeta(txt, idx, cIdx)),
          );
          const allSplitsClean = candAligned.every((cu, k) => k === candAligned.length - 1 || cu.isSentenceEnd || cu.cleanEnd);
          if (allSplitsClean) {
            const candPacked = packAlignedUnitsAudioFirst(masterSamples, candAligned, allowed, SR, {
              mode: activeContinuousMode,
              frameExactStage1,
              preferredMinSeconds: calibrationPolicy?.preferredMinSeconds,
              preferredMaxSeconds: calibrationPolicy?.preferredMaxSeconds,
              hardMaxSeconds: calibrationPolicy?.hardMaxSeconds,
            });
            if (candPacked.length > 0 && countDeadZones(candPacked) < baseDead) {
              alignedUnits = candAligned;
              packedSpans = candPacked;
            }
          }
        }
      }
    }

    const audioFirstCandidates = [];
    const samplesPerFrame = Math.round(SR / 24);
    const naturalVoiceTailSec = sceneTiming.FLOW_NATURAL_VOICE_TAIL_SECONDS || 0.20;
    const policyCushionSec = Number(calibrationPolicy?.cushionSeconds) > 0 ? Number(calibrationPolicy.cushionSeconds) : null;
    const flowSliderOffsetSec = isContinuousInt4to15
      ? (Number.isFinite(Number(calibrationPolicy?.flowSliderOffsetSec)) ? Number(calibrationPolicy.flowSliderOffsetSec) : 1)
      : 0;

    const bloques = packedSpans.map((span, idx) => {
      const blockCopy = alignedUnits
        .slice(span.i, span.j + 1)
        .map((u) => u.rawText)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const rawSlice = masterSamples.subarray(span.s0, span.s1);
      const measuredSlice = extractSpokenPhrasesFromBlock1x(rawSlice, blockCopy, {
        isWhispered: resolved.registerKey === 'susurrando',
      });
      const speechSec = measuredSlice.valid ? measuredSlice.endSeconds : (span.s1 - span.s0) / SR;
      const protSec = measuredSlice.valid ? measuredSlice.protectedSec : speechSec;
      let duracionSeg;
      let duracionMs;
      let frameCount;
      if (frameExactStage1) {
        const minSamples = Math.max(
          measuredSlice?.samples?.length || 1,
          Math.round((speechSec + naturalVoiceTailSec) * SR),
        );
        frameCount = Math.max(24, Math.ceil(minSamples / samplesPerFrame));
        duracionSeg = Number((frameCount / 24).toFixed(6));
        duracionMs = Math.round((frameCount * 1000) / 24);
      } else {
        duracionSeg = sceneTiming.computeFlowContainerTarget(speechSec, protSec, { allowedSeconds: allowed });
        duracionMs = duracionSeg * 1000;
        frameCount = duracionSeg * 24;
      }
      const flowDuracionSeg = isContinuousInt4to15
        ? Math.max(minAllowed, Math.min(maxAllowed, Math.round(duracionSeg) + flowSliderOffsetSec))
        : Math.max(minAllowed, Math.min(maxAllowed, Math.ceil(duracionSeg)));

      audioFirstCandidates.push({
        measured: measuredSlice,
        cleanCut: span.cleanCut,
        directTarget: duracionSeg,
        voiceId: resolved.voiceId,
      });

      return {
        bloque: idx + 1,
        duracion_objetivo_seg: duracionSeg,
        duracion_ms: duracionMs,
        frame_count_24fps: frameCount,
        flow_duracion_seg: flowDuracionSeg,
        ...(isContinuousInt4to15 ? { flowSliderOffsetSec } : {}),
        ...(policyCushionSec ? { cushionSeconds: policyCushionSec } : {}),
        frameExactStage1,
        needsFlow: true,
        bookendLiteral: true,
        literalFlow1x: true,
        duracion_fija: false,
        rol: deriveSceneRoleFromBlock(blockCopy, idx, packedSpans.length),
        emocion_principal: 'normal',
        registro_voz: 'normal',
        style_tts_en: '',
        copy_original_bloque: blockCopy,
        copy_bloque: blockCopy,
        copy_tts_con_tags: blockCopy,
        copy_modificado: false,
        palabras_enfasis: [],
      };
    });

    const plan = {
      tema,
      originalFullScript: cleanedInputScript,
      semanticCheck: {
        equivalent: true,
        preservesFacts: true,
        noAddedClaims: true,
        causalOrderPreserved: true,
        referentsIntact: true,
        transitionsCoherent: true,
        violations: [],
        method: 'unchanged_text',
      },
      calibrationPolicy: {
        policyId: calibrationPolicy?.policyId || activeContinuousMode,
        policyVersion:
          calibrationPolicy?.policyVersion ||
          (isContinuousInt4to15
            ? 'flow-int-4-15-v7'
            : activeContinuousMode === 'continuous-flow-8-11s'
              ? 'flow-8-11-v5'
              : 'flow-max-15-v4'),
        ...(isContinuousInt4to15
          ? { durationProfileId: calibrationPolicy?.durationProfileId || 'flow_omni_4_15_int_v1', flowSliderOffsetSec }
          : {}),
        packingMode: activeContinuousMode,
        frameExactStage1,
        allowedSeconds: allowed,
        maxTailSeconds: MAX_TAIL_SEC,
        preferredMinSeconds: isContinuousInt4to15
          ? (Number(calibrationPolicy?.preferredMinSeconds) || 4)
          : activeContinuousMode === 'continuous-flow-8-11s'
            ? 8
            : 13,
        ...(isContinuousInt4to15
          ? {
              preferredMaxSeconds: Number(calibrationPolicy?.preferredMaxSeconds) || 14,
              hardMaxSeconds: maxAllowed,
            }
          : activeContinuousMode === 'continuous-flow-8-11s'
            ? {
                preferredMaxSeconds: calibrationPolicy?.preferredMaxSeconds || 11,
                softMaxSyllables: calibrationPolicy?.softMaxSyllables || 75,
              }
            : {}),
        packToMaxDuration: activeContinuousMode === 'continuous-flow-13-15s',
        strategy: activeContinuousMode,
      },
      bloques,
      _audioFirstCandidates: audioFirstCandidates,
    };
    return plan;
  }

  const packedSpans = packAlignedUnitsAudioFirst(masterSamples, alignedUnits, allowed, SR);
  const audioFirstCandidates = [];

  const bloques = packedSpans.map((span, idx) => {
    const blockCopy = joinPackedUnitsText(alignedUnits, span.i, span.j);
    const rawSlice = masterSamples.subarray(span.s0, span.s1);
    const measuredSlice = extractSpokenPhrasesFromBlock1x(rawSlice, blockCopy, {
      isWhispered: resolved.registerKey === 'susurrando',
    });
    const duration = allowed.includes(span.targetSec)
      ? span.targetSec
      : chooseClosestTargetForAdaptation(measuredSlice, span.targetSec, 0, false, allowed);

    audioFirstCandidates.push({
      measured: measuredSlice,
      cleanCut: span.cleanCut,
      directTarget: span.directTarget,
      voiceId: resolved.voiceId,
    });

    return {
      bloque: idx + 1,
      duracion_objetivo_seg: duration,
      needsFlow: true,
      bookendLiteral: true,
      duracion_fija: false,
      rol: deriveSceneRoleFromBlock(blockCopy, idx, packedSpans.length),
      emocion_principal: 'normal',
      registro_voz: 'normal',
      style_tts_en: '',
      copy_original_bloque: blockCopy,
      copy_bloque: blockCopy,
      copy_tts_con_tags: blockCopy,
      copy_modificado: false,
      palabras_enfasis: [],
    };
  });

  return {
    tema,
    originalFullScript: cleanedInputScript,
    semanticCheck: {
      equivalent: true,
      preservesFacts: true,
      noAddedClaims: true,
      causalOrderPreserved: true,
      referentsIntact: true,
      transitionsCoherent: true,
      violations: [],
      method: 'unchanged_text',
    },
    calibrationPolicy: {
      policyId: calibrationPolicy?.policyId || 'flow-int-4-15-v7',
      allowedSeconds: allowed,
      maxTailSeconds: MAX_TAIL_SEC,
      preferredMinSeconds: 4,
      packToMaxDuration: false,
      strategy: 'audio_first_v1',
    },
    bloques,
    _audioFirstCandidates: audioFirstCandidates,
  };
}

async function analyzeAndAdaptCopyIntoTimedBlocks(apiKey, rawScriptText, preferredVoiceId = 'auto', options = {}) {
  const allowedSeconds = sceneTiming.resolveAllowedSeconds(options);
  const cleanedInputScript = String(rawScriptText || '').replace(/^(este es el texto|aqu[ií] est[aá] el guion|transcripci[oó]n|narraci[oó]n adaptada)[^\n:]*:\s*/i, '').trim();
  if (!cleanedInputScript) throw new Error('El guion está vacío.');
  let inputJson = null;
  if (cleanedInputScript.startsWith('{')) {
    try { inputJson = JSON.parse(cleanedInputScript); }
    catch { throw new Error('El guion parece JSON, pero no es un JSON válido.'); }
  }
  const rawScenes = inputJson && (inputJson.clips || inputJson.escenas || inputJson.bloques);
  if (inputJson && (!Array.isArray(rawScenes) || !rawScenes.length)) throw new Error('El JSON debe contener clips, escenas o bloques no vacíos.');
  if (!rawScenes) {
    return buildAudioFirstPlanAndSlices({
      apiKey,
      voiceId: preferredVoiceId,
      cleanedInputScript,
      allowedSeconds,
      calibrationPolicy: options.calibrationPolicy,
      packingMode: options.packingMode || options.calibrationPolicy?.packingMode || null,
    });
  }
  const plan = {
    tema: shortenTitleOrSceneName(inputJson.proyecto?.nombre || inputJson.titulo || inputJson.tema || 'Producción Voz Ciro', 'Producción Voz Ciro', 7),
    analisis_fuente: inputJson.analisis_fuente || undefined,
    uniones: Array.isArray(inputJson.uniones) ? inputJson.uniones : undefined,
    sourceFlowPersonajeJson: inputJson.clips ? inputJson : null,
    originalFullScript: rawScenes.map((item) => cleanSpokenCopyText(item.copy_original || item.copy_original_bloque || item.texto_literal || item.copy || item.copy_bloque || '')).filter(Boolean).join(' '),
    calibrationPolicy: {
      policyId: options?.calibrationPolicy?.policyId || 'flow-int-4-15-v7',
      allowedSeconds,
      maxTailSeconds: MAX_TAIL_SEC,
      preferredMinSeconds: 4,
      packToMaxDuration: false,
    },
    bloques: rawScenes.map((item, idx) => {
      const explicitDuration = item.duracion_ms != null || item.duracion_seg != null || item.duracion_objetivo_seg != null;
      const duration = item.duracion_ms != null ? Number(item.duracion_ms) / 1000 : Number(item.duracion_seg ?? item.duracion_objetivo_seg ?? 10);
      if (item.needsFlow !== false && !allowedSeconds.includes(duration)) {
        throw new Error(`Escena ${idx + 1}: duración inválida (${duration}); usa un entero de ${allowedSeconds[0]} a ${allowedSeconds[allowedSeconds.length - 1]} segundos (${allowedSeconds.join(', ')}).`);
      }
      const copy = cleanSpokenCopyText(item.texto_literal || item.copy || item.copy_bloque || '');
      const original = cleanSpokenCopyText(item.copy_original || item.copy_original_bloque || copy);
      if (!copy || !original) throw new Error(`Escena ${idx + 1}: falta el texto hablado.`);
      const resolvedEmotion = normalizeEmotionRegisterKey(
        item.emocion_principal || item.registro_voz || item.emocion?.registro || 'normal'
      );
      return {
        ...item,
        bloque: idx + 1,
        clip_id: item.id || `c${String(idx + 1).padStart(2, '0')}`,
        duracion_objetivo_seg: duration,
        duracion_fija: explicitDuration || item.duracion_fija === true,
        bookendLiteral: true,
        emocion_principal: resolvedEmotion,
        registro_voz: normalizeEmotionRegisterKey(item.registro_voz || resolvedEmotion),
        rol: shortenTitleOrSceneName(item.nombre_escena || item.funcion_narrativa || item.rol || `Escena ${idx + 1}`, `Escena ${idx + 1}`, 7),
        tono: item.emocion?.intencion || item.tono_actuacion || item.tono || '',
        style_tts_en: item.style_tts_en || '',
        copy_original_bloque: original,
        copy_bloque: copy,
        copy_tts_con_tags: copy,
        copy_modificado: original !== copy,
        palabras_enfasis: Array.isArray(item.palabras_enfasis) ? item.palabras_enfasis : [],
      };
    }),
  };
  return plan;
}

function chooseClosestTargetForAdaptation(extracted, preferredTarget, attempt = 0, lockPreferred = false, allowedSeconds = sceneTiming.ALLOWED_SECONDS) {
  const allowed = sceneTiming.resolveAllowedSeconds({ allowedSeconds });
  if (lockPreferred) return Number(preferredTarget);
  const end = (extracted?.activityEndSample || 0) / SR || Number(preferredTarget) - IDEAL_TAIL_SEC;
  const sorted = [...allowed].sort(
    (a, b) => Math.abs((a - IDEAL_TAIL_SEC) - end) - Math.abs((b - IDEAL_TAIL_SEC) - end)
  );
  if (attempt >= 2 && sorted.length > 1 && Math.abs((sorted[1] - IDEAL_TAIL_SEC) - end) <= 0.85 && attempt % 2 === 1) {
    return sorted[1];
  }
  return sorted[0] ?? (allowed.includes(Number(preferredTarget)) ? Number(preferredTarget) : 10);
}

function splitClauseAtSemanticBoundary(rawCopy, measuredSec = 0) {
  const text = cleanSpokenCopyText(rawCopy);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 8) return null;

  const candidates = [];
  const totalLen = text.length;

  // Priority 1: sentence boundaries (. ? !)
  const sentRegex = /([.?!])\s+(?=[A-ZÁÉÍÓÚÑ¿¡a-záéíóúñ0-9])/g;
  let match;
  while ((match = sentRegex.exec(text)) !== null) {
    const splitPos = match.index + match[1].length;
    const left = text.slice(0, splitPos).trim();
    const right = text.slice(splitPos).trim();
    const leftWords = left.split(/\s+/).filter(Boolean).length;
    const rightWords = right.split(/\s+/).filter(Boolean).length;
    if (leftWords >= 4 && rightWords >= 4) {
      const ratio = splitPos / totalLen;
      candidates.push({ left, right, priority: 1, ratio, balanceScore: Math.abs(ratio - 0.5) });
    }
  }

  // Priority 2: discourse/clause boundaries (, pero / , porque / , aunque / , mientras / , además / , donde / , cuando / , y / ,)
  const clauseRegex = /(,)\s+(?=(?:pero|porque|aunque|mientras|adem[aá]s|as[ií]\s+que|por\s+eso|ya\s+que|donde|cuando|para\s+que|sin\s+embargo|y|ni|o)\b|[a-záéíóúñA-ZÁÉÍÓÚÑ0-9])/gi;
  while ((match = clauseRegex.exec(text)) !== null) {
    const splitPos = match.index + match[1].length;
    const left = text.slice(0, splitPos).trim();
    const right = text.slice(splitPos).trim();
    const leftWords = left.split(/\s+/).filter(Boolean).length;
    const rightWords = right.split(/\s+/).filter(Boolean).length;
    if (leftWords >= 4 && rightWords >= 4) {
      const ratio = splitPos / totalLen;
      const hasDiscourseMarker = /^(?:pero|porque|aunque|mientras|adem[aá]s|as[ií]\s+que|por\s+eso|ya\s+que|donde|cuando|para\s+que|sin\s+embargo)\b/i.test(right);
      candidates.push({
        left,
        right,
        priority: hasDiscourseMarker ? 2 : 3,
        ratio,
        balanceScore: Math.abs(ratio - 0.5),
      });
    }
  }

  if (!candidates.length) return null;

  candidates.sort((a, b) => {
    if (measuredSec > 15) {
      const estA1 = measuredSec * a.ratio;
      const estA2 = measuredSec * (1 - a.ratio);
      const estB1 = measuredSec * b.ratio;
      const estB2 = measuredSec * (1 - b.ratio);
      const validRangeA = a.priority <= 2 && estA1 >= 9.5 && estA1 <= 14.8 && estA2 >= 2.5 && estA2 <= 14.8 ? 0 : 1;
      const validRangeB = b.priority <= 2 && estB1 >= 9.5 && estB1 <= 14.8 && estB2 >= 2.5 && estB2 <= 14.8 ? 0 : 1;
      if (validRangeA !== validRangeB) return validRangeA - validRangeB;
      if (validRangeA === 0 && validRangeB === 0) {
        return Math.abs(14.5 - estA1) - Math.abs(14.5 - estB1);
      }
    }
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (measuredSec > 0) {
      const estA1 = measuredSec * a.ratio;
      const estA2 = measuredSec * (1 - a.ratio);
      const estB1 = measuredSec * b.ratio;
      const estB2 = measuredSec * (1 - b.ratio);
      const validRangeA = estA1 >= 2.5 && estA1 <= 14.8 && estA2 >= 2.5 && estA2 <= 14.8 ? 0 : 1;
      const validRangeB = estB1 >= 2.5 && estB1 <= 14.8 && estB2 >= 2.5 && estB2 <= 14.8 ? 0 : 1;
      if (validRangeA !== validRangeB) return validRangeA - validRangeB;
    }
    return a.balanceScore - b.balanceScore;
  });

  return candidates[0];
}

function assembleBookendLiteralBlock1x({ measured, copyText, emphasizedWords = [], needsFlow = true, frameExactStage1 = false, preferredDurationSec = null, duracionFija = false, allowedSeconds = sceneTiming.ALLOWED_SECONDS, sr = SR, pauseBeforeFrames = 0, pauseAfterFrames = 0 }) {
  const allowed = sceneTiming.resolveAllowedSeconds({ allowedSeconds });
  const trimmed = sceneTiming.trimExterior(measured.samples, sr);
  const activeSamples = trimmed.valid ? trimmed.samples : measured.samples;
  const headSec = pauseBeforeFrames / 24;
  const speechEndSec = headSec + (trimmed.valid ? trimmed.endSeconds : activeSamples.length / sr);
  const speechStartSec = headSec + (trimmed.valid ? trimmed.startSeconds : 0);
  const protSec = headSec + (trimmed.valid ? trimmed.protectedSeconds : activeSamples.length / sr);
  const samplesPerFrame = Math.round(sr / 24);
  const naturalTailSec = sceneTiming.FLOW_NATURAL_VOICE_TAIL_SECONDS || 0.20;

  let frameCount;
  let targetSec;
  let duracionMs;
  if (needsFlow === false || (frameExactStage1 && !duracionFija)) {
    const padTail = needsFlow === false ? 0.18 : naturalTailSec;
    const minSamples = duracionFija && Number(preferredDurationSec) > 0
      ? Math.max(activeSamples.length, Math.round(Number(preferredDurationSec) * sr))
      : Math.max(activeSamples.length, Math.round((speechEndSec + padTail) * sr));
    // Reserve full frames outside the protected PCM, using existing silent
    // padding where possible. Saved takes are already padded on resume.
    frameCount = Math.max(24, Math.ceil(minSamples / samplesPerFrame),
      pauseBeforeFrames + Math.ceil(activeSamples.length / samplesPerFrame) + pauseAfterFrames);
    targetSec = Number((frameCount / 24).toFixed(6));
    duracionMs = Math.round((frameCount * 1000) / 24);
  } else {
    const minIntSec = sceneTiming.computeFlowContainerTarget(speechEndSec, protSec, { allowedSeconds: allowed });
    const intSec = duracionFija && Number.isInteger(Number(preferredDurationSec)) && Number(preferredDurationSec) >= Math.ceil(protSec)
      ? Number(preferredDurationSec)
      : minIntSec;
    frameCount = intSec * 24;
    targetSec = intSec;
    duracionMs = intSec * 1000;
  }

  const exactSampleLen = frameCount * samplesPerFrame;
  const blockPcm = new Float32Array(exactSampleLen);
  blockPcm.set(activeSamples.subarray(0, Math.min(activeSamples.length, exactSampleLen)), pauseBeforeFrames * samplesPerFrame);

  const tokens = String(copyText || '').trim().split(/\s+/).filter(Boolean);
  const startSampleSpeech = Math.max(0, Math.round(speechStartSec * sr));
  const endSampleSpeech = Math.min(blockPcm.length, Math.max(startSampleSpeech + 240, Math.round(speechEndSec * sr)));
  const palabras = alignWordsInBufferSlice(
    blockPcm,
    startSampleSpeech,
    endSampleSpeech,
    tokens,
    startSampleSpeech / sr,
    emphasizedWords
  ).map(({ _startSample, _endSample, ...w }) => w);

  const tailSec = Math.max(0, Number((targetSec - speechEndSec).toFixed(6)));
  const addedSilenceSec = Math.max(0, Number((targetSec - protSec).toFixed(6)));
  const frasesYPausas = [];
  if (speechStartSec > 0) {
    frasesYPausas.push({ tipo: 'pausa_inicial', inicio: 0, fin: speechStartSec, duracion: speechStartSec });
  }
  frasesYPausas.push({
    tipo: 'voz',
    inicio: speechStartSec,
    fin: speechEndSec,
    duracion: Number((speechEndSec - speechStartSec).toFixed(6)),
    texto: tokens.join(' '),
  });
  if (tailSec > 0) {
    frasesYPausas.push({ tipo: 'pausa_final', inicio: speechEndSec, fin: targetSec, duracion: tailSec });
  }
  const measurement = {
    valid: true,
    startSeconds: speechStartSec,
    endSeconds: speechEndSec,
    protectedSeconds: protSec,
    addedSilenceSeconds: addedSilenceSec,
    tailSeconds: tailSec,
    targetSeconds: targetSec,
    frameCount24fps: frameCount,
  };
  return {
    targetSec,
    duracionMs,
    frameCount,
    assembled: {
      blockPcm,
      continuousBlockPcm: blockPcm,
      measurement,
      pausaInicialSeg: speechStartSec,
      inicioVozSeg: speechStartSec,
      finVozSeg: speechEndSec,
      pausaFinalSeg: tailSec,
      bufferProtegidoSeg: protSec,
      silencioAnadidoSeg: addedSilenceSec,
      locucionNetaSeg: Number((speechEndSec - speechStartSec).toFixed(6)),
      habladoSeg: speechEndSec,
      variacionSeg: Number((speechEndSec - targetSec).toFixed(6)),
      frasesYPausas,
      palabras,
    },
  };
}

async function synthesizeAndCalibrateSingleSceneBlock({ apiKey, bMeta, voiceId, idx = 0, revision = null }) {
  const allowedSeconds = sceneTiming.resolveAllowedSeconds(bMeta);
  const origCopy = cleanSpokenCopyText(bMeta.copy_original_bloque || bMeta.copy_bloque || bMeta.copy || '');
  const currentCopy = cleanSpokenCopyText(bMeta.copy_bloque || bMeta.copy || origCopy);
  const resolved = resolveVoiceIdForRegister(bMeta.registro_voz || bMeta.emocion_principal || 'normal', voiceId);
  const style = bMeta.style_tts_en || buildNaturalHumanStyleForScene(bMeta, resolved);
  const isFlowScene = bMeta.needsFlow !== false;
  if (isFlowScene && bMeta.duracion_fija) {
    const reqSec = Number(bMeta.duracion_objetivo_seg || bMeta.duracion_seg || 10);
    if (!allowedSeconds.includes(reqSec)) {
      throw new Error(`La duración debe ser un entero permitido (${allowedSeconds.join(', ')} segundos).`);
    }
  }
  const ttsText = buildTaggedCopyForRegister(currentCopy, resolved.voiceId);
  const preMeasured = bMeta.audioFirstCandidate?.measured?.valid ? bMeta.audioFirstCandidate : null;
  const canReuseSliceDirectly =
    !bMeta.freshVoiceTake && Boolean(preMeasured?.cleanCut) &&
    resolved.registerKey === 'normal' &&
    (!preMeasured.voiceId || preMeasured.voiceId === resolved.voiceId) &&
    currentCopy === origCopy;
  let measuredLiteral;
  let transportErr = false;
  let errReason = null;
  try {
    if (canReuseSliceDirectly) {
      measuredLiteral = preMeasured.measured;
    } else {
      const wav = await synthesizeSegmentCached(
        apiKey,
        resolved.voiceId,
        style,
        ttsText,
        `Escena ${idx + 1} (1.0x literal)`,
        {bypassCache: bMeta.freshVoiceTake === true, preserveCache: bMeta.preserveCache === true}
      );
      measuredLiteral = extractSpokenPhrasesFromBlock1x(extractPcmFloat(wav), currentCopy, {
        isWhispered: resolved.registerKey === 'susurrando',
      });
    }
  } catch (err) {
    transportErr = isTransportFailure(err);
    errReason = err.message;
  }

  if (!measuredLiteral || !measuredLiteral.valid) {
    const statsFail = countSpokenSyllablesInText(currentCopy);
    return {
      status: 'pending',
      assembled: null,
      calibratedBlock: {
        bloque: idx + 1,
        status: 'pending',
        revision,
        duracion_seg: Number(bMeta.duracion_objetivo_seg || 4),
        needsFlow: isFlowScene,
        bookendLiteral: true,
        copy_original_bloque: origCopy,
        copy_bloque: currentCopy,
        copy_tts_con_tags: currentCopy,
        copy_modificado: false,
        rol: shortenTitleOrSceneName(bMeta.rol || `Escena ${idx + 1}`, `Escena ${idx + 1}`, 7),
        emocion_principal: resolved.registerKey,
        registro_voz: resolved.registerKey,
        voice_id_usado: resolved.voiceId,
        nombre_voz_usada: resolved.voiceName,
        palabras_finales: statsFail.wordsCount,
        silabas_finales: statsFail.syllablesCount,
        transportError: transportErr,
        motivo_pendiente: errReason || 'No se detectó una locución utilizable.',
      },
      attempts: 1,
      reason: errReason || 'No se detectó una locución utilizable.',
      transportError: transportErr,
      cycleDetected: false,
      needsStructuralRecovery: null,
      rawCandidates: [],
    };
  }

  const maxAllowedLiteral = allowedSeconds[allowedSeconds.length - 1] || 15;
  if (isFlowScene && measuredLiteral.protectedSec > maxAllowedLiteral) {
    const canSplitOverlong =
      !bMeta.duracion_fija &&
      Boolean(
        splitClauseAtSemanticBoundary(origCopy, measuredLiteral.endSeconds) ||
        splitOverlongUnitTextWithoutLlm(origCopy, measuredLiteral.endSeconds)
      );
    const pendingReason = canSplitOverlong
      ? 'La locución excede la duración máxima de Google Flow; se dividirá por pausa.'
      : 'La locución excede la duración máxima permitida de Google Flow sin recortar.';
    const statsOver = countSpokenSyllablesInText(currentCopy);
    return {
      status: 'pending',
      assembled: null,
      calibratedBlock: {
        bloque: idx + 1,
        status: 'pending',
        revision,
        duracion_seg: maxAllowedLiteral,
        needsFlow: true,
        bookendLiteral: true,
        ...(bMeta.literalFlow1x ? { literalFlow1x: true } : {}),
        copy_original_bloque: origCopy,
        copy_bloque: currentCopy,
        copy_tts_con_tags: currentCopy,
        copy_modificado: false,
        rol: shortenTitleOrSceneName(bMeta.rol || `Escena ${idx + 1}`, `Escena ${idx + 1}`, 7),
        emocion_principal: resolved.registerKey,
        registro_voz: resolved.registerKey,
        voice_id_usado: resolved.voiceId,
        nombre_voz_usada: resolved.voiceName,
        palabras_finales: statsOver.wordsCount,
        silabas_finales: statsOver.syllablesCount,
        transportError: false,
        motivo_pendiente: pendingReason,
        mediciones: {
          startSeconds: measuredLiteral.startSeconds,
          endSeconds: measuredLiteral.endSeconds,
          protectedSeconds: measuredLiteral.protectedSec,
          trimmedDurationSeconds: measuredLiteral.pureVoiceSec,
        },
      },
      attempts: 1,
      reason: pendingReason,
      transportError: false,
      cycleDetected: false,
      needsStructuralRecovery: canSplitOverlong ? 'split_long' : null,
      rawCandidates: [],
    };
  }

  const useFrameExactStage1 = Boolean(bMeta.frameExactStage1);
  if (isFlowScene && bMeta.duracion_fija && bMeta.bookendLiteral !== true) {
    const reqSec = Number(bMeta.duracion_objetivo_seg || bMeta.duracion_seg || 10);
    const fixedCheck = sceneTiming.checkScene(measuredLiteral.samples, reqSec, SR, false, { allowedSeconds });
    if (!fixedCheck.valid) {
      const statsFixed = countSpokenSyllablesInText(currentCopy);
      const pendingReason = fixedCheck.reason === 'speech_overflow'
        ? 'La locución excede la duración; no se cortó.'
        : 'El silencio final supera 0,5 segundos.';
      return {
        status: 'pending',
        assembled: null,
        calibratedBlock: {
          bloque: idx + 1,
          status: 'pending',
          revision,
          duracion_seg: reqSec,
          duracion_fija: true,
          needsFlow: true,
          bookendLiteral: true,
          copy_original_bloque: origCopy,
          copy_bloque: currentCopy,
          copy_tts_con_tags: currentCopy,
          copy_modificado: false,
          rol: shortenTitleOrSceneName(bMeta.rol || `Escena ${idx + 1}`, `Escena ${idx + 1}`, 7),
          emocion_principal: resolved.registerKey,
          registro_voz: resolved.registerKey,
          voice_id_usado: resolved.voiceId,
          nombre_voz_usada: resolved.voiceName,
          palabras_finales: statsFixed.wordsCount,
          silabas_finales: statsFixed.syllablesCount,
          transportError: false,
          motivo_pendiente: pendingReason,
          mediciones: {
            startSeconds: measuredLiteral.startSeconds,
            endSeconds: measuredLiteral.endSeconds,
            protectedSeconds: measuredLiteral.protectedSec,
            trimmedDurationSeconds: measuredLiteral.pureVoiceSec,
          },
        },
        attempts: 1,
        reason: pendingReason,
        transportError: false,
        cycleDetected: false,
        needsStructuralRecovery: null,
        rawCandidates: [],
      };
    }
  }

  const literalBuilt = assembleBookendLiteralBlock1x({
    measured: measuredLiteral,
    copyText: currentCopy,
    emphasizedWords: bMeta.palabras_enfasis || [],
    needsFlow: isFlowScene,
    pauseBeforeFrames: bMeta.packingMode === 'voice-only' ? bMeta.pauseBeforeFrames : 0,
    pauseAfterFrames: bMeta.packingMode === 'voice-only' ? bMeta.pauseAfterFrames : 0,
    frameExactStage1: useFrameExactStage1,
    preferredDurationSec: bMeta.duracion_objetivo_seg ?? bMeta.duracion_seg ?? null,
    duracionFija: Boolean(bMeta.duracion_fija),
    allowedSeconds,
    sr: SR,
  });
  const { assembled: litAssembled, targetSec: litTargetSec, duracionMs: litDurMs, frameCount: litFrames } = literalBuilt;
  const litStats = countSpokenSyllablesInText(currentCopy);
  const minAllowedFlow = allowedSeconds[0] || 3;
  const maxAllowedFlow = allowedSeconds[allowedSeconds.length - 1] || 15;
  const hasInt4to15Policy =
    bMeta.policyVersion === 'flow-int-4-15-v7' ||
    bMeta.packingMode === 'continuous-flow-int-4-15' ||
    bMeta.flowSliderOffsetSec !== undefined;
  const litFlowDurationSec = isFlowScene
    ? (hasInt4to15Policy
        ? Math.max(
            4,
            Math.min(
              maxAllowedFlow,
              Math.ceil(Number(litTargetSec) - 1e-6) +
                (Number.isFinite(Number(bMeta.flowSliderOffsetSec)) ? Number(bMeta.flowSliderOffsetSec) : 1),
            ),
          )
        : Number.isInteger(Number(bMeta.flow_duracion_seg)) &&
            Number(bMeta.flow_duracion_seg) >= minAllowedFlow &&
            Number(bMeta.flow_duracion_seg) <= maxAllowedFlow
          ? Number(bMeta.flow_duracion_seg)
          : Number.isInteger(litTargetSec)
            ? litTargetSec
            : sceneTiming.computeFlowContainerTarget(litAssembled.finVozSeg, litAssembled.bufferProtegidoSeg, { allowedSeconds }))
    : null;
  const unchangedSemantic = {
    equivalent: true,
    preservesFacts: true,
    noAddedClaims: true,
    causalOrderPreserved: true,
    referentsIntact: true,
    transitionsCoherent: true,
    violations: [],
    method: 'unchanged_text',
  };
  const litTailGuide = isFlowScene
    ? sceneTiming.buildTailGuidance({
        endSeconds: litAssembled.finVozSeg,
        startSeconds: litAssembled.inicioVozSeg,
        targetSeconds: litTargetSec,
        wordCount: litStats.wordsCount,
        allowedSeconds,
      })
    : { tailSeconds: litAssembled.pausaFinalSeg, tailOk: true, tailStatus: 'ok', suggestedAdjustment: null };
  const calibratedBlock = {
    bloque: idx + 1,
    status: 'ready',
    revision,
    duracion_seg: litTargetSec,
    duracion_ms: litDurMs,
    frame_count_24fps: litFrames,
    ...(Number.isInteger(litFlowDurationSec) && litFlowDurationSec > 0 ? { flow_duracion_seg: litFlowDurationSec } : {}),
    ...(useFrameExactStage1 ? { frameExactStage1: true } : {}),
    needsFlow: isFlowScene,
    bookendLiteral: true,
    ...(bMeta.literalFlow1x ? { literalFlow1x: true } : {}),
    duracion_fija: Boolean(bMeta.duracion_fija),
    copy_original_bloque: origCopy,
    copy_bloque: currentCopy,
    copy_tts_con_tags: currentCopy,
    copy_modificado: false,
    rol: shortenTitleOrSceneName(bMeta.rol || `Escena ${idx + 1}`, `Escena ${idx + 1}`, 7),
    tono: bMeta.tono || resolved.voiceName,
    emocion_principal: resolved.registerKey,
    registro_voz: resolved.registerKey,
    ...(bMeta.emocion && typeof bMeta.emocion === 'object' ? { emocion: bMeta.emocion } : {}),
    voice_id_usado: resolved.voiceId,
    nombre_voz_usada: resolved.voiceName,
    voz_dedicada_clonada: resolved.matchedRegister,
    style_tts_en: style,
    palabras_enfasis: Array.isArray(bMeta.palabras_enfasis) ? bMeta.palabras_enfasis : [],
    palabras_finales: litStats.wordsCount,
    silabas_finales: litStats.syllablesCount,
    pases_calibracion: 1,
    attemptHistory: [
      {
        attempt: 1,
        copy: currentCopy,
        status: 'ready',
        sameCopyRetry: false,
        targetSec: litTargetSec,
        endSeconds: litAssembled.finVozSeg,
        protectedSeconds: litAssembled.bufferProtegidoSeg,
        tailSeconds: litAssembled.pausaFinalSeg,
        reason: null,
      },
    ],
    originalCandidate: {
      attempt: 1,
      copy: currentCopy,
      endSeconds: litAssembled.finVozSeg,
      protectedSeconds: litAssembled.bufferProtegidoSeg,
      pureVoiceSec: measuredLiteral.pureVoiceSec,
      semanticEquivalent: true,
    },
    candidates: [],
    cycleDetected: false,
    needsStructuralRecovery: null,
    transportError: false,
    semanticCheck: unchangedSemantic,
    motivo_pendiente: null,
    pausa_inicial_seg: litAssembled.pausaInicialSeg,
    inicio_voz_seg: litAssembled.inicioVozSeg,
    fin_voz_seg: litAssembled.finVozSeg,
    pausa_final_seg: litAssembled.pausaFinalSeg,
    tail_status: litTailGuide.tailStatus,
    ajuste_sugerido: litTailGuide.suggestedAdjustment,
    buffer_protegido_seg: litAssembled.bufferProtegidoSeg,
    silencio_anadido_seg: litAssembled.silencioAnadidoSeg,
    locucion_neta_seg: litAssembled.locucionNetaSeg,
    hablado_seg: litAssembled.habladoSeg,
    variacion_seg: litAssembled.variacionSeg,
    frases_y_pausas: litAssembled.frasesYPausas,
    palabras: litAssembled.palabras,
    mediciones: litAssembled.measurement,
  };
  return {
    status: 'ready',
    assembled: litAssembled,
    calibratedBlock,
    attempts: 1,
    reason: null,
    transportError: false,
    cycleDetected: false,
    needsStructuralRecovery: null,
    rawCandidates: [],
  };
}

async function buildMasterBlueprintAndWavs({
  apiKey,
  voiceId,
  rawScriptText,
  inputMode,
  resumePlan = null,
  resumeScenes = [],
  onPlan,
  onSceneProgress,
  revision = null,
  calibrationPolicy = null,
  packingMode = null,
  sceneEmotionOverrides = null,
  repairOnly = false,
  enableAutoRecovery = !repairOnly,
}) {
  updateJobStatus({ active: true, step: 1, totalSteps: 4, progress: 5, title: 'Etapa 1 · Preparando escenas',
    detail: 'Preparando la locución a velocidad original y sus pausas.', startedAt: Date.now() });
  const effectivePolicy =
    packingMode && (!calibrationPolicy || !calibrationPolicy.packingMode)
      ? { ...(calibrationPolicy || {}), packingMode }
      : calibrationPolicy;
  const initialAllowedSeconds = sceneTiming.resolveAllowedSeconds(
    effectivePolicy || resumePlan?.calibrationPolicy || {}
  );
  const safeScriptText =
    inputMode === 'json' || typeof unwrapPlainScriptText !== 'function'
      ? rawScriptText
      : unwrapPlainScriptText(rawScriptText);
  const plan = resumePlan || await analyzeAndAdaptCopyIntoTimedBlocks(apiKey, safeScriptText, voiceId, {
    allowedSeconds: initialAllowedSeconds,
    calibrationPolicy: effectivePolicy,
    packingMode: packingMode || effectivePolicy?.packingMode || null,
    audioFirst: effectivePolicy?.audioFirst !== false && typeof synthesizeSegmentCached === 'function',
  });
  if (!resumePlan && sceneEmotionOverrides && typeof sceneEmotionOverrides === 'object' && Array.isArray(plan?.bloques)) {
    for (let idx = 0; idx < plan.bloques.length; idx++) {
      const b = plan.bloques[idx];
      const ov = sceneEmotionOverrides[String(b?.bloque || idx + 1)];
      if (ov && typeof ov === 'object' && ov.emocion_principal && (!ov.copy || ov.copy === b.copy_bloque)) {
        b.emocion_principal = ov.emocion_principal;
        b.registro_voz = ov.registro_voz || ov.emocion_principal;
        if (ov.emocion_principal !== 'normal' && Array.isArray(plan._audioFirstCandidates) && plan._audioFirstCandidates[idx]) {
          plan._audioFirstCandidates[idx] = null;
        }
      }
    }
  }
  const audioFirstCandidates = Array.isArray(plan._audioFirstCandidates) ? plan._audioFirstCandidates : null;
  delete plan._audioFirstCandidates;
  if (!plan.calibrationPolicy) {
    plan.calibrationPolicy = {
      policyId: calibrationPolicy?.policyId || 'flow-3-15-v3',
      allowedSeconds: initialAllowedSeconds,
      maxTailSeconds: MAX_TAIL_SEC,
    };
  }
  const allowedSeconds = sceneTiming.resolveAllowedSeconds(
    plan.calibrationPolicy || effectivePolicy || {}
  );
  if (!plan.originalFullScript) {
    plan.originalFullScript = plan.bloques
      .map((b) => cleanSpokenCopyText(b.copy_original_bloque || b.copy_bloque || ''))
      .filter(Boolean)
      .join(' ');
  }
  if (onPlan) await onPlan(plan);

  const sceneEntries = [];
  for (let idx = 0; idx < plan.bloques.length; idx++) {
    const previous = resumeScenes[idx];
    let result;
    let wavBuffer;
    let rawCandidates = [];
    if (previous?.status === 'ready' && previous.wavBuffer) {
      const pcm = extractPcmFloat(previous.wavBuffer);
      const prevDur = Number(previous.calibratedBlock?.duracion_seg);
      const blockSpec = plan.bloques[idx] || {};
      const samplesPerFrame = Math.round(SR / 24);
      const prevValid =
        blockSpec.needsFlow === false
          ? pcm.length >= SR && pcm.length % samplesPerFrame === 0
          : blockSpec.bookendLiteral === true
            ? Number.isInteger(prevDur) && allowedSeconds.includes(prevDur) && pcm.length === prevDur * SR
            : sceneTiming.checkScene(pcm, prevDur, SR, true, { allowedSeconds }).valid ||
              (allowedSeconds.includes(prevDur) &&
                sceneTiming.checkScene(pcm, prevDur, SR, true, { allowedSeconds: sceneTiming.ALLOWED_SECONDS }).valid);
      if (prevValid) {
        result = { ...previous };
        delete result.wavBuffer;
        wavBuffer = previous.wavBuffer;
      }
    }
    if (!result && repairOnly && !previous?.freshVoiceTake) {
      throw new Error('El bloque conservado ' + (idx + 1) + ' ya no es válido. No se sustituirá.');
    }
    if (!result) {
      const prevSceneCopy = idx > 0 ? (sceneEntries[idx - 1]?.result?.calibratedBlock?.copy_bloque || plan.bloques[idx - 1]?.copy_bloque || '') : '';
      const nextSceneCopy = idx + 1 < plan.bloques.length ? (plan.bloques[idx + 1]?.copy_bloque || '') : '';
      const bMeta = {
        ...(plan.calibrationPolicy?.policyVersion ? { policyVersion: plan.calibrationPolicy.policyVersion } : {}),
        ...(plan.calibrationPolicy?.packingMode ? { packingMode: plan.calibrationPolicy.packingMode } : {}),
        ...(plan.calibrationPolicy?.flowSliderOffsetSec !== undefined
          ? { flowSliderOffsetSec: plan.calibrationPolicy.flowSliderOffsetSec }
          : {}),
        ...plan.bloques[idx],
        freshVoiceTake: previous?.freshVoiceTake === true,
        preserveCache: repairOnly,
        allowedSeconds,
        prevSceneCopy,
        nextSceneCopy,
        fullOriginalScript: plan.originalFullScript,
        enableStructuralPivot: enableAutoRecovery && !plan.bloques[idx]?.duracion_fija,
        detectCycles: enableAutoRecovery,
        audioFirstCandidate: audioFirstCandidates?.[idx] || null,
      };
      if (previous?.calibratedBlock?.copy_bloque) bMeta.copy_bloque = previous.calibratedBlock.copy_bloque;
      const generated = await synthesizeAndCalibrateSingleSceneBlock({
        apiKey,
        voiceId,
        bMeta,
        idx,
        totalBlocks: plan.bloques.length,
        revision,
      });
      rawCandidates = generated.rawCandidates || [];
      const { assembled, rawCandidates: _omittedCandidates, ...serializable } = generated;
      result = serializable;
      if (assembled) wavBuffer = encodeWavBuf(assembled.blockPcm, SR);
      if (onSceneProgress) await onSceneProgress({ index: idx, result, wavBuffer, totalScenes: plan.bloques.length });
    }
    sceneEntries.push({ block: { ...plan.bloques[idx] }, result, wavBuffer: wavBuffer || null, rawCandidates });
  }

  // Deterministic literal-only overlong (>15s) clause split without LLM rewrites
  if (enableAutoRecovery) {
    let cursor = 0;
    let splitOps = 0;
    const maxSplits = Math.max(4, sceneEntries.length * 2);
    while (cursor < sceneEntries.length && splitOps < maxSplits) {
      const current = sceneEntries[cursor];
      if (current.result.status === 'ready' || current.result.transportError || current.block.duracion_fija) {
        cursor++;
        continue;
      }
      const origCopy = cleanSpokenCopyText(current.block.copy_original_bloque || current.block.copy_bloque);
      const measuredEnd = Number(
        current.result.calibratedBlock?.mediciones?.endSeconds ||
        current.result.calibratedBlock?.fin_voz_seg ||
        0
      );
      if (measuredEnd <= allowedSeconds[allowedSeconds.length - 1] && current.result.needsStructuralRecovery !== 'split_long') {
        cursor++;
        continue;
      }
      let splitSpec = splitClauseAtSemanticBoundary(origCopy, measuredEnd);
      if (!splitSpec) {
        const fallbackPair = splitOverlongUnitTextWithoutLlm(origCopy, measuredEnd);
        if (fallbackPair && fallbackPair[0] && fallbackPair[1]) {
          splitSpec = {
            left: fallbackPair[0],
            right: fallbackPair[1],
            ratio: fallbackPair[0].length / Math.max(1, origCopy.length),
          };
        }
      }
      if (!splitSpec) {
        cursor++;
        continue;
      }
      splitOps++;
      const estDurA = chooseClosestTargetForAdaptation(null, Math.max(4, Math.round(measuredEnd * splitSpec.ratio)), 0, false, allowedSeconds);
      const estDurB = chooseClosestTargetForAdaptation(null, Math.max(4, Math.round(measuredEnd * (1 - splitSpec.ratio))), 0, false, allowedSeconds);
      const blockA = {
        ...current.block,
        rol: shortenTitleOrSceneName(current.block.rol || `Escena ${cursor + 1}A`, `Escena ${cursor + 1}A`, 4),
        duracion_objetivo_seg: estDurA,
        duracion_fija: false,
        bookendLiteral: true,
        copy_original_bloque: splitSpec.left,
        copy_bloque: splitSpec.left,
      };
      const blockB = {
        ...current.block,
        rol: shortenTitleOrSceneName(`${current.block.rol || 'Escena'} cont.`, `Escena ${cursor + 2}`, 4),
        duracion_objetivo_seg: estDurB,
        duracion_fija: false,
        bookendLiteral: true,
        copy_original_bloque: splitSpec.right,
        copy_bloque: splitSpec.right,
      };
      const genA = await synthesizeAndCalibrateSingleSceneBlock({ apiKey, voiceId, bMeta: { ...blockA, allowedSeconds }, idx: cursor, revision });
      const genB = await synthesizeAndCalibrateSingleSceneBlock({ apiKey, voiceId, bMeta: { ...blockB, allowedSeconds }, idx: cursor + 1, revision });
      if (genA.status === 'ready' && genB.status === 'ready') {
        const entryA = { block: blockA, result: { ...genA, assembled: undefined, rawCandidates: undefined }, wavBuffer: genA.assembled ? encodeWavBuf(genA.assembled.blockPcm, SR) : null, rawCandidates: [] };
        const entryB = { block: blockB, result: { ...genB, assembled: undefined, rawCandidates: undefined }, wavBuffer: genB.assembled ? encodeWavBuf(genB.assembled.blockPcm, SR) : null, rawCandidates: [] };
        sceneEntries.splice(cursor, 1, entryA, entryB);
        plan.bloques = sceneEntries.map((e, i) => ({
          ...e.block,
          bloque: i + 1,
          copy_bloque: e.result?.calibratedBlock?.copy_bloque || e.block.copy_bloque,
          duracion_objetivo_seg: Number(e.result?.calibratedBlock?.duracion_seg || e.block.duracion_objetivo_seg || 6),
        }));
        if (onPlan) await onPlan(plan);
        for (let i = 0; i < sceneEntries.length; i++) {
          sceneEntries[i].block.bloque = i + 1;
          sceneEntries[i].result.calibratedBlock.bloque = i + 1;
          if (i >= cursor && onSceneProgress) {
            await onSceneProgress({ index: i, result: sceneEntries[i].result, wavBuffer: sceneEntries[i].wavBuffer, totalScenes: sceneEntries.length });
          }
        }
        cursor += 2;
      } else {
        cursor++;
      }
    }
  }

  const globalStoryCheck = {
    ok: true,
    equivalent: true,
    method: 'unchanged_text',
    violations: [],
    hardCheck: null,
  };

  const sceneResults = sceneEntries.map((e, idx) => {
    e.result.calibratedBlock.bloque = idx + 1;
    return e.result;
  });

  if (sceneResults.some((result) => result.status !== 'ready')) {
    updateJobStatus({ active: false, step: 4, progress: 100, title: 'Etapa 1 · Hay escenas pendientes', detail: 'Las escenas válidas se conservaron. Reintenta las pendientes para obtener el JSON de Flow.' });
    return { status: 'pending', blueprint: null, cleanContinuousWavBuf: null, sceneResults, plan, globalStoryCheck };
  }

  plan.globalStoryCheck = globalStoryCheck;
  const blockPcmBuffers = sceneEntries
    .filter((e) => e.wavBuffer)
    .map((e) => extractPcmFloat(e.wavBuffer));

  const totalScenes = sceneResults.length;
  const escenas = sceneResults.map(({ calibratedBlock: b }, idx) => {
    const scNum = idx + 1;
    const scPad = String(scNum).padStart(2, '0');
    const durTag = Number.isInteger(b.duracion_seg)
      ? `${b.duracion_seg}s`
      : `${b.frame_count_24fps || Math.round(Number(b.duracion_seg || 0) * 24)}f`;
    const sceneObj = {
      escena: scNum,
      nombre_escena: shortenTitleOrSceneName(b.rol || `Escena ${scNum}`, `Escena ${scNum}`, 7),
    };
    sceneObj.nombre_video = `video_escena_${scPad}_${durTag}.mp4`;
    sceneObj.duracion_seg = b.duracion_seg;
    if (Number.isFinite(Number(b.duracion_ms))) {
      sceneObj.duracion_ms = Number(b.duracion_ms);
    }
    if (Number.isInteger(b.frame_count_24fps) && b.frame_count_24fps > 0) {
      sceneObj.frame_count_24fps = b.frame_count_24fps;
    }
    if (Number.isInteger(b.flow_duracion_seg) && b.flow_duracion_seg > 0) {
      sceneObj.flow_duracion_seg = b.flow_duracion_seg;
    }
    if (typeof b.needsFlow === 'boolean') {
      sceneObj.needsFlow = b.needsFlow;
    }
    sceneObj.copy = b.copy_bloque;
    if (b.emocion_principal && b.emocion_principal !== 'normal') {
      sceneObj.emocion_principal = b.emocion_principal;
    }
    if (b.registro_voz && b.registro_voz !== 'normal') {
      sceneObj.registro_voz = b.registro_voz;
    }
    if (b.emocion && typeof b.emocion === 'object') {
      sceneObj.emocion = b.emocion;
    }
    if (Array.isArray(b.palabras_enfasis) && b.palabras_enfasis.length > 0) {
      sceneObj.palabras_enfasis = b.palabras_enfasis;
    }
    if (plan.calibrationPolicy?.policyVersion === 'flow-int-4-15-v7') {
      if (Number.isFinite(Number(b.fin_voz_seg))) {
        sceneObj.tiempos_voz_seg = {
          inicio_voz: Number(Number(b.inicio_voz_seg || 0).toFixed(6)),
          fin_voz: Number(Number(b.fin_voz_seg).toFixed(6)),
          pausa_final: Number(Number(b.pausa_final_seg ?? Math.max(0, Number(b.duracion_seg || 0) - Number(b.fin_voz_seg))).toFixed(6)),
        };
      }
      if (typeof b.tail_status === 'string' && b.tail_status) {
        sceneObj.tail_status = b.tail_status;
      }
      if (b.ajuste_sugerido && typeof b.ajuste_sugerido === 'object') {
        sceneObj.ajuste_sugerido = b.ajuste_sugerido;
      }
    }
    return sceneObj;
  });
  const duracion_total_seg = Number(escenas.reduce((sum, s) => sum + Number(s.duracion_seg || 0), 0).toFixed(6));
  const blueprint = {
    titulo: shortenTitleOrSceneName(plan.tema || 'Presentación Flow', 'Presentación Flow', 7),
    duracion_total_seg,
    total_escenas: totalScenes,
    ...(plan.analisis_fuente ? { analisis_fuente: plan.analisis_fuente } : {}),
    ...(Array.isArray(plan.uniones) && plan.uniones.length > 0 ? { uniones: plan.uniones } : {}),
    escenas,
  };
  const master = new Float32Array(blockPcmBuffers.reduce((sum, pcm) => sum + pcm.length, 0));
  let offset = 0;
  for (const pcm of blockPcmBuffers) { master.set(pcm, offset); offset += pcm.length; }
  const mastered = masterVoicePcmBroadcast(master, SR, {
    targetLufs: -14.0,
    truePeakCeilingDb: -1.5,
    ffmpegBin: ffmpegPath,
  });
  blueprint.voiceMastering = mastered.report;
  updateJobStatus({ active: false, step: 4, progress: 100, title: 'Locución preparada', detail: `Máster de voz a 1.0× (${mastered.report.measuredLufs ?? -14} LUFS).` });
  return { status: 'ready', blueprint, cleanContinuousWavBuf: encodeWavBuf(mastered.samples, SR), sceneResults, plan, globalStoryCheck };
}

// ============================================================================
// FLOW VIDEO RETIMING & MONTAGE ENGINE (delegated to lib/montage-service.cjs)
// Adapts Flow video rhythm to match Ciro's 1.0x voice while keeping Ciro audio 100% intact
// ============================================================================

async function transcribeWithGeminiFallback(apiKey, wavBuf) {
  try {
    const localTranscript = await phoneticWorker.transcribeWavBufferLocalAsync(wavBuf);
    if (localTranscript) return localTranscript;
  } catch {
    // Fall back to Gemini API if local faster-whisper worker is unavailable
  }
  if (!apiKey) return '';
  const payload = {
    contents: [
      {
        parts: [
          {
            text:
              'Transcribe the exact Spanish words spoken in this audio. ' +
              'Return ONLY valid JSON: {"transcript": "..."}',
          },
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: wavBuf.toString('base64'),
            },
          },
        ],
      },
    ],
    generationConfig: { responseMimeType: 'application/json' },
  };

  try {
    const res = await googleApiRequest('/v1beta/models/' + encodeURIComponent(process.env.FABRICA_ANALYSIS_MODEL || 'example-analysis-model') + ':generateContent', 'POST', apiKey, payload);
    if (res.statusCode >= 200 && res.statusCode < 300) {
      const rawText = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
      try {
        const parsed = JSON.parse(rawText);
        if (parsed.transcript) return String(parsed.transcript).trim();
      } catch {
        if (rawText.trim()) return rawText.trim();
      }
    }
  } catch {
    // ignore fallback failure
  }
  return '';
}

const phoneticWorker = require('./lib/phonetic-align-worker.cjs');
const montageLib = require('./lib/montage-service.cjs');

const _resolvedMontageProjectsRoot = resolveActiveStudioWorkspaceRoots().projectsRoot;

const montageService = montageLib.createMontageService({
  core: productionCore,
  fabrica,
  dataDir: DATA_DIR,
  projectsRoot: _resolvedMontageProjectsRoot,
  episodesRoot: path.join(_resolvedMontageProjectsRoot, 'episodes'),
  phoneticWorker,
  updateJobStatus,
  readProjectsRaw,
  updateProjectRecord,
  readSessionMeta,
  saveSessionMeta,
  sessionFingerprint,
  invalidateFinal,
  requireCurrentProjectSession,
  findProjectByWavOrId,
  transcribeWithGeminiFallback,
  alignWordsInBufferSlice,
  telemetry: typeof projectTelemetry !== 'undefined' ? projectTelemetry : productionCore.telemetry,
});

function buildAcousticDtwRetimingPlanFallback(options) {
  return montageLib.buildAcousticDtwRetimingPlanFallback({
    ...options,
    wordAligner: alignWordsInBufferSlice,
  });
}

function buildFlowToCiroRetimingPlan(options) {
  return montageLib.buildFlowToCiroRetimingPlan({
    ...options,
    wordAligner: alignWordsInBufferSlice,
  });
}

function mergeSceneVideosWithContinuousAudio(options) {
  return montageService.mergeSceneVideosWithContinuousAudio(options);
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const activeMutationRequests = new Set();
const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = parsedUrl.pathname;
  const releaseProductionLocks = [];

  try {
    if (pathname.startsWith('/api/fabrica/')) {
      if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
        activeMutationRequests.add(req);
      }
      if (await handleFabricaRequest(req, res)) return;
    }
    if (pathname === '/api/projects/documents/export' && req.method === 'POST') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No encontrado');
    }
    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      if (pathname === '/api/cache/clear' && activeMutationRequests.size) return sendJson(res, 409, {error: {message: 'Espera a que terminen las operaciones activas antes de limpiar la caché.'}});
      activeMutationRequests.add(req);
      const isBinaryUpload = String(req.headers['content-type'] || '').toLowerCase().startsWith('application/octet-stream');
      let ids = [];
      if (isBinaryUpload) {
        const headerProjId = String(req.headers['x-project-id'] || '').trim();
        if (headerProjId) ids = [headerProjId];
      } else {
        const body = await parseJsonBody(req);
        ids = pathname === '/api/cache/clear' ? readProjectsRaw().map(project => project.id) : body.projectId ? [String(body.projectId)] : [];
      }
      const wsRoots = resolveActiveStudioWorkspaceRoots();
      for (const id of [...new Set(ids)].sort()) {
        if (pathname === '/api/projects/delete' && activeCalibrations.has(id)) continue;
        if (wsRoots.isolatedDataOnly) {
          if (/^[a-zA-Z0-9._-]+$/.test(id)) {
            const isoLockPath = path.join(wsRoots.projectsRoot, id, '.operation.lock');
            if (fs.existsSync(path.dirname(isoLockPath))) {
              releaseProductionLocks.push(
                fileLock.acquireFileLockSync(isoLockPath, {
                  coordinationRoot: DATA_DIR,
                  action: pathname,
                  timeoutMs: 1500,
                  busyMessage: 'Hay una operación activa en esta producción.',
                }),
              );
            }
          }
        } else {
          releaseProductionLocks.push(productionCore.lock(id, pathname));
        }
      }
    }
    // 0. Live job status endpoint for progress bar
    if (pathname === '/api/job-status' && req.method === 'GET') {
      return sendJson(res, 200, activeJobStatus);
    }
    // 1. Config endpoint
    if (pathname === '/api/config' && req.method === 'GET') {
      const latestSourcePath = path.join(VOICE_DIR, 'studio-sample-2.wav');
      const latestConsentPath = path.join(VOICE_DIR, 'studio-sample-1.wav');
      let latestSource = null;
      let latestConsent = null;

      if (fs.existsSync(latestSourcePath)) {
        const buf = fs.readFileSync(latestSourcePath);
        latestSource = {
          base64: buf.toString('base64'),
          durationSec: Math.max(0, (buf.length - 44) / (24000 * 2)),
          fileName: 'Voz_Ciro_Entrenamiento_Unido.wav',
        };
      }
      if (fs.existsSync(latestConsentPath)) {
        const buf = fs.readFileSync(latestConsentPath);
        latestConsent = {
          base64: buf.toString('base64'),
          durationSec: Math.max(0, (buf.length - 44) / (24000 * 2)),
          fileName: 'Consentimiento_voz_24kHz.wav',
        };
      }

      let latestBlueprintData = null;
      try {
        const bpFiles = fs
          .readdirSync(DATA_DIR)
          .filter((f) => f.startsWith('blueprint_voz_ciro_flow_') && f.endsWith('.json'))
          .sort()
          .reverse();
        if (bpFiles.length > 0) {
          const latestJsonName = bpFiles[0];
          const bpObj = JSON.parse(fs.readFileSync(path.join(DATA_DIR, latestJsonName), 'utf8'));
          const derivedWav = latestJsonName
            .replace(/^blueprint_voz_ciro_flow_/, 'tts_voz_ciro_1x_fiel_')
            .replace(/\.json$/, '.wav');
          const contName = bpObj.output_files?.continuous_1x_wav || (fs.existsSync(path.join(DATA_DIR, derivedWav)) ? derivedWav : '');
          const sessionMeta = contName ? readSessionMeta(contName) : null;
          latestBlueprintData = {
            blueprint: bpObj,
            jsonFileName: latestJsonName,
            jsonUrl: `/history/${encodeURIComponent(latestJsonName)}`,
            continuousFileName: contName,
            sceneWavs: sessionMeta?.sceneWavs || [],
            sessionMeta,
          };
        }
      } catch {
        latestBlueprintData = null;
      }

      return sendJson(res, 200, {
        apiKey: '',
        hasDefaultApiKey: Boolean(getDefaultGeminiApiKey()),
        model: (process.env.FABRICA_TTS_MODEL || 'example-tts-model'),
        defaultVoiceName: 'Voz Ciro',
        localVoices: readLocalVoices(),
        voiceRegistersSpec: VOICE_REGISTERS_SPEC,
        projects: listHydratedProjects(),
        history: listHistoryFiles(),
        latestSource,
        latestConsent,
        latestBlueprintData,
      });
    }

    // 1a-proj. Project Management Endpoints (/api/projects, /api/projects/update, /api/projects/delete, /api/projects/resource/*)
    if (pathname === '/api/projects' && req.method === 'GET') {
      return sendJson(res, 200, {
        projects: listHydratedProjects(),
      });
    }

    if (pathname === '/api/projects' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const workflowKey = body.workflowKey;
      if (workflowKey !== undefined && (typeof workflowKey !== 'string' || !/^[a-f0-9]{64}$/.test(workflowKey))) {
        return sendJson(res, 400, { error: { message: 'Identificador de encargo inválido.' } });
      }
      const name = String(body.name || 'Nuevo Proyecto').trim() || 'Nuevo Proyecto';
      const description = String(body.description || '').trim();
      const scriptText = String(body.scriptText || '').trim();
      const voiceId = String(body.voiceId || 'voice_vlep7gug981e').trim();
      const rawMinutes = Number(body.targetMinutes);
      const targetMinutes = Number.isFinite(rawMinutes) && rawMinutes >= 0.2
        ? (rawMinutes < 1 ? Number(Math.max(0.2, rawMinutes).toFixed(2)) : Math.max(1, Math.min(20, Math.round(rawMinutes))))
        : 3;
      const sourceUrl = String(body.sourceUrl || '').trim().slice(0, 400);
      const nowIso = new Date().toISOString();
      const newProj = {
        id: workflowKey ? `proj_wf_${workflowKey}` : `proj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        ...(workflowKey ? { workflowKey } : {}),
        description,
        targetMinutes,
        ...(sourceUrl ? { sourceUrl } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        voiceId,
        scriptText,
        inputMode: 'text',
        masterWavFileName: '',
        jsonFileName: '',
        resources: [],
      };
      const release = fileLock.acquireFileLockSync(PROJECTS_LOCK_FILE, {
        coordinationRoot: DATA_DIR,
        action: 'projects.create',
        timeoutMs: 5000,
      });
      let project = newProj;
      let created = false;
      try {
        const list = productionCore.read(PROJECTS_FILE, []);
        if (!Array.isArray(list)) throw new Error('El catálogo de proyectos no es válido.');
        const existing = workflowKey && list.find(p => p.id === newProj.id && p.workflowKey === workflowKey);
        const wsRootsForCreate = resolveActiveStudioWorkspaceRoots();
        const projectDir = wsRootsForCreate.isolatedDataOnly
          ? path.join(wsRootsForCreate.projectsRoot, newProj.id)
          : productionCore.projectDir(newProj.id);
        if (existing) {
          if (!fs.lstatSync(projectDir, {throwIfNoEntry: false})?.isDirectory()) {
            throw new Error('La carpeta del proyecto existente no es válida.');
          }
          project = existing;
        } else {
          fs.mkdirSync(path.dirname(projectDir), { recursive: true });
          const directory = workflowKey && fs.lstatSync(projectDir, {throwIfNoEntry: false});
          if (directory) {
            if (!directory.isDirectory() || fs.readdirSync(projectDir).length !== 0) {
              throw new Error('Ya existen archivos para ese encargo sin una entrada en el catálogo.');
            }
          } else {
            fs.mkdirSync(projectDir);
          }
          try {
            writeProjectsRaw([newProj, ...list]);
          } catch (error) {
            try {
              fs.rmdirSync(projectDir);
            } catch (cleanupError) {
              console.error('No se pudo retirar la carpeta del alta fallida.', cleanupError);
            }
            throw error;
          }
          created = true;
        }
      } finally {
        release();
      }
      return sendJson(res, created ? 201 : 200, {
        created,
        project: hydrateProject(project),
        projects: listHydratedProjects(),
      });
    }

    if (pathname === '/api/projects/update' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      if (!projectId) {
        return sendJson(res, 400, { error: { message: 'Falta projectId.' } });
      }
      if (activeCalibrations.has(projectId)) return sendJson(res, 409, { error: { message: 'Espera a que termine la preparación antes de editar este proyecto.' } });
      let invalidatedSource = false;
      const updated = updateProjectRecord(projectId, (p) => {
        const sourceChanged = (typeof body.scriptText === 'string' && body.scriptText !== p.scriptText) ||
          (typeof body.voiceId === 'string' && body.voiceId.trim() && body.voiceId.trim() !== p.voiceId);
        if (sourceChanged) invalidatedSource = true;
        if (sourceChanged && (p.masterWavFileName || p.calibration)) {
          archiveProjectRevision(p);
          p.calibration = { status: 'stale', revision: null, scenes: [], plan: null };
        }
        if (typeof body.name === 'string' && body.name.trim()) p.name = body.name.trim();
        if (typeof body.description === 'string') p.description = body.description.trim();
        if (typeof body.scriptText === 'string') p.scriptText = body.scriptText;
        if (typeof body.voiceId === 'string' && body.voiceId.trim()) p.voiceId = body.voiceId.trim();
        if (typeof body.inputMode === 'string') p.inputMode = body.inputMode;
        if (body.targetMinutes !== undefined) {
          const m = Number(body.targetMinutes);
          if (Number.isFinite(m) && m >= 0.2) {
            p.targetMinutes = m < 1 ? Number(Math.max(0.2, m).toFixed(2)) : Math.max(1, Math.min(20, Math.round(m)));
          }
        }
        return p;
      });
      if (!updated) {
        return sendJson(res, 404, { error: { message: 'Proyecto no encontrado.' } });
      }
      if (invalidatedSource && typeof invalidateProjectManifestOnVoiceOrScriptChange === 'function') {
        invalidateProjectManifestOnVoiceOrScriptChange(projectId);
      }
      return sendJson(res, 200, {
        project: updated,
        projects: listHydratedProjects(),
      });
    }

    if (pathname === '/api/projects/delete' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      if (!projectId) {
        return sendJson(res, 400, { error: { message: 'Falta projectId.' } });
      }
      if (activeCalibrations.has(projectId)) {
        return sendJson(res, 409, {
          error: {
            code: 'CALIBRATION_IN_PROGRESS',
            message: 'Espera a que termine la preparación de voz antes de eliminar este proyecto.',
          },
        });
      }
      const workspaceRoots = resolveActiveStudioWorkspaceRoots();
      const remaining = withProjectsLockSync('projects.delete', () => {
        const list = readProjectsRaw();
        const target = list.find((p) => p.id === projectId);
        if (!target) return null;

        const nextRemaining = list.filter((p) => p.id !== projectId);
        const otherWavs = new Set(nextRemaining.map((p) => p.masterWavFileName).filter(Boolean));
        const otherProtectedDataFiles = new Set(PROTECTED_STUDIO_DATA_FILES);
        const otherStamps = new Set();
        const registerProtectedProjectFiles = (projEntry) => {
          if (!projEntry) return;
          for (const fName of [projEntry.masterWavFileName, projEntry.jsonFileName]) {
            if (typeof fName === 'string' && fName.trim()) {
              otherProtectedDataFiles.add(path.basename(fName.trim()));
            }
          }
          if (projEntry.masterWavFileName) {
            const st = getSessionStampFromWav(projEntry.masterWavFileName).trim();
            if (st) {
              otherStamps.add(st);
              otherProtectedDataFiles.add(`session_meta_${st}.json`);
              otherProtectedDataFiles.add(`blueprint_voz_ciro_flow_${st}.json`);
            }
          }
          for (const r of projEntry.resources || []) {
            if (r?.fileName) otherProtectedDataFiles.add(path.basename(String(r.fileName)));
          }
          for (const sc of projEntry.calibration?.scenes || []) {
            if (sc?.wavFileName) otherProtectedDataFiles.add(path.basename(String(sc.wavFileName)));
          }
        };
        for (const other of nextRemaining) {
          registerProtectedProjectFiles(other);
          for (const rev of other?.previousRevisions || []) {
            registerProtectedProjectFiles(rev);
          }
        }

        // Gather all project/episode/stage3 references before committing projects.json or deleting on disk
        const projectsRoot = workspaceRoots.projectsRoot;
        const episodesRoot = workspaceRoots.episodesRoot;
        const exportsRoot = workspaceRoots.exportsRoot;
        const projectHash = crypto.createHash('sha256').update(String(projectId)).digest('hex').slice(0, 32);
        const stage3PointerFile = path.join(DATA_DIR, 'stage3', 'projects', `${projectHash}.json`);
        const stage3LockFile = path.join(DATA_DIR, 'stage3', 'locks', `${projectHash}.lock`);
        const targetManifestFile = path.join(projectsRoot, projectId, 'manifest.json');
        const targetManifest = productionCore.read(targetManifestFile, null);
        const targetPointer = productionCore.read(stage3PointerFile, null);
        const targetJobId = typeof targetPointer?.jobId === 'string' && /^s3-[a-z0-9-]{1,100}$/.test(targetPointer.jobId)
          ? targetPointer.jobId
          : null;
        const targetJobFile = targetJobId ? path.join(DATA_DIR, 'stage3', 'jobs', targetJobId, 'job.json') : null;
        const targetJob = targetJobFile ? productionCore.read(targetJobFile, null) : null;

        const candidateEpisodeIds = new Set();
        if (typeof targetManifest?.episodeId === 'string' && targetManifest.episodeId.trim()) {
          candidateEpisodeIds.add(targetManifest.episodeId.trim());
        }
        if (Array.isArray(targetManifest?.episodeHistory)) {
          for (const hist of targetManifest.episodeHistory) {
            if (typeof hist?.episodeId === 'string' && hist.episodeId.trim()) {
              candidateEpisodeIds.add(hist.episodeId.trim());
            }
          }
        }
        if (typeof targetJob?.episodeId === 'string' && targetJob.episodeId.trim()) {
          candidateEpisodeIds.add(targetJob.episodeId.trim());
        }

        const retainedEpisodeIds = new Set();
        for (const other of nextRemaining) {
          if (!other?.id) continue;
          const otherManifest = productionCore.read(path.join(projectsRoot, other.id, 'manifest.json'), null);
          if (typeof otherManifest?.episodeId === 'string' && otherManifest.episodeId.trim()) {
            retainedEpisodeIds.add(otherManifest.episodeId.trim());
          }
          if (Array.isArray(otherManifest?.episodeHistory)) {
            for (const hist of otherManifest.episodeHistory) {
              if (typeof hist?.episodeId === 'string' && hist.episodeId.trim()) {
                retainedEpisodeIds.add(hist.episodeId.trim());
              }
            }
          }
          const otherHash = crypto.createHash('sha256').update(String(other.id)).digest('hex').slice(0, 32);
          const otherPtr = productionCore.read(path.join(DATA_DIR, 'stage3', 'projects', `${otherHash}.json`), null);
          if (typeof otherPtr?.jobId === 'string' && /^s3-[a-z0-9-]{1,100}$/.test(otherPtr.jobId)) {
            const otherJob = productionCore.read(path.join(DATA_DIR, 'stage3', 'jobs', otherPtr.jobId, 'job.json'), null);
            if (typeof otherJob?.episodeId === 'string' && otherJob.episodeId.trim()) {
              retainedEpisodeIds.add(otherJob.episodeId.trim());
            }
          }
        }

        const targetJobIds = new Set();
        if (targetJobId) targetJobIds.add(targetJobId);
        const stage3JobsDir = path.join(DATA_DIR, 'stage3', 'jobs');
        if (fs.existsSync(stage3JobsDir)) {
          try {
            for (const ent of fs.readdirSync(stage3JobsDir, { withFileTypes: true })) {
              if (!ent.isDirectory() || !/^s3-[a-z0-9-]{1,100}$/.test(ent.name)) continue;
              const jobDoc = productionCore.read(path.join(stage3JobsDir, ent.name, 'job.json'), null);
              if (jobDoc?.projectId === projectId) {
                targetJobIds.add(ent.name);
                if (typeof jobDoc?.episodeId === 'string' && jobDoc.episodeId.trim()) {
                  candidateEpisodeIds.add(jobDoc.episodeId.trim());
                }
              }
            }
          } catch {}
        }

        // Write updated projects.json BEFORE deleting projects/<id>/ and on-disk artifacts while holding projects.json.lock
        writeProjectsRaw(nextRemaining);

        if (target.masterWavFileName && !otherWavs.has(target.masterWavFileName)) {
          const rawWavName = path.basename(String(target.masterWavFileName).trim());
          const rawJsonName = target.jsonFileName ? path.basename(String(target.jsonFileName).trim()) : '';
          const stamp = getSessionStampFromWav(rawWavName).trim();
          const hasCanonicalTtsStamp = Boolean(
            stamp &&
            /^(?:tts_voz_ciro_1x_fiel_|tts_voz_ciro_).+\.wav$/.test(rawWavName) &&
            !otherStamps.has(stamp),
          );
          const relatedFiles = fs
            .readdirSync(DATA_DIR)
            .filter((f) => {
              if (otherProtectedDataFiles.has(f)) return false;
              for (const keptStamp of otherStamps) {
                if (keptStamp && f.includes(keptStamp)) return false;
              }
              if (rawWavName && f === rawWavName) return true;
              if (rawJsonName && f === rawJsonName) return true;
              if (!stamp) return false;
              if (
                f === `blueprint_voz_ciro_flow_${stamp}.json` ||
                f === `session_meta_${stamp}.json` ||
                f.startsWith(`scene_wav_${stamp}_`)
              ) {
                return true;
              }
              return hasCanonicalTtsStamp && f.includes(stamp);
            });
          for (const rf of relatedFiles) {
            try {
              const fullRf = path.join(DATA_DIR, rf);
              if (fs.lstatSync(fullRf, { throwIfNoEntry: false })?.isFile()) {
                fs.unlinkSync(fullRf);
              }
            } catch {}
          }
        }

        for (const resItem of target.resources || []) {
          const safeResName = resItem?.fileName ? path.basename(String(resItem.fileName)) : '';
          if (
            safeResName &&
            safeResName === resItem.fileName &&
            !otherProtectedDataFiles.has(safeResName) &&
            fs.existsSync(path.join(DATA_DIR, safeResName))
          ) {
            try {
              fs.unlinkSync(path.join(DATA_DIR, safeResName));
            } catch {}
          }
        }

        const resolvedDataDir = path.resolve(DATA_DIR);
        const safeRemoveInside = (baseDir, relEntry) => {
          if (!baseDir || !relEntry || !/^[a-zA-Z0-9._-]+$/.test(relEntry)) return;
          const resolvedBase = path.resolve(baseDir);
          const resolvedTarget = path.resolve(resolvedBase, relEntry);
          if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return;
          if (resolvedTarget === resolvedDataDir || resolvedDataDir.startsWith(resolvedTarget + path.sep)) return;
          for (const protectedRoot of workspaceRoots.protectedRealProjectsRoots || []) {
            const normProtected = path.resolve(protectedRoot);
            if (resolvedTarget === normProtected || resolvedTarget.startsWith(normProtected + path.sep)) {
              return;
            }
          }
          try {
            fs.rmSync(resolvedTarget, { recursive: true, force: true });
          } catch {}
        };

        // Release per-project .operation.lock BEFORE removing <projectsRoot>/<projectId>/ on disk
        while (releaseProductionLocks.length > 0) {
          const releaseOpLock = releaseProductionLocks.pop();
          try { releaseOpLock(); } catch {}
        }

        safeRemoveInside(projectsRoot, projectId);
        safeRemoveInside(exportsRoot, projectId);
        for (const epId of candidateEpisodeIds) {
          if (!retainedEpisodeIds.has(epId)) {
            safeRemoveInside(episodesRoot, epId);
          }
        }
        try { fs.rmSync(stage3PointerFile, { force: true }); } catch {}
        try { fs.rmSync(stage3LockFile, { force: true }); } catch {}
        for (const jid of targetJobIds) {
          safeRemoveInside(stage3JobsDir, jid);
        }

        return nextRemaining;
      });
      if (!remaining) {
        return sendJson(res, 404, { error: { message: 'Proyecto no encontrado.' } });
      }

      if (!workspaceRoots.isolatedDataOnly) {
        try {
          const { cleanFlowRuntimeArtifacts } = require('../../packages/core/flow/state.cjs');
          cleanFlowRuntimeArtifacts({
            projectId,
            timeoutMs: 0,
            cfg: productionCore.cfg,
          });
        } catch {}

        try {
          if (typeof productionCore.editorial?.removeInProductionTopicForProject === 'function') {
            productionCore.editorial.removeInProductionTopicForProject(projectId, { cfg: productionCore.cfg });
          }
        } catch {}
      }

      return sendJson(res, 200, {
        deletedId: projectId,
        projects: listHydratedProjects(),
        history: listHistoryFiles(),
      });
    }

    // 1b. Serve generated audio, video (.mp4 with Range support), and JSON files from saved_data
    if (pathname.startsWith('/history/') && req.method === 'GET') {
      let requestedPath;
      try {
        requestedPath = decodeURIComponent(pathname.slice('/history/'.length));
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad Request');
      }
      if (requestedPath.includes('\0')) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Bad Request');
      }
      const requested = path.basename(requestedPath);
      let fullPath = path.join(DATA_DIR, requested), allowedRoot = DATA_DIR;
      if (!fs.existsSync(fullPath) || requestedPath !== requested) {
        const allowedSamples = new Set(['studio-sample-2.wav', 'studio-sample-1.wav',
          ...VOICE_REGISTERS_SPEC.map(register => `source_register_${register.key}.wav`),
          ...readLocalVoices().flatMap(voice => [voice.sourceFile, voice.consentFile]).filter(Boolean)]);
        fullPath = allowedSamples.has(requestedPath) ? path.resolve(VOICE_DIR, requestedPath) : '';
        allowedRoot = VOICE_DIR;
      }
      if (fullPath && fs.existsSync(fullPath) && fs.realpathSync(fullPath).startsWith(fs.realpathSync(allowedRoot) + path.sep)) {
        const ext = path.extname(fullPath).toLowerCase();
        const cType = MIME_TYPES[ext] || (ext === '.json' ? 'application/json; charset=utf-8' : 'audio/wav');
        const stat = fs.statSync(fullPath);
        const rangeHeader = req.headers.range;
        if (rangeHeader) {
          const parsedRange = parseRange(rangeHeader, stat.size);
          if (parsedRange === false) {
            res.writeHead(416, {
              'Content-Range': `bytes */${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Cache-Control': 'no-store',
            });
            return res.end();
          }
          if (parsedRange) {
            const { start, end } = parsedRange;
            const chunkSize = end - start + 1;
            res.writeHead(206, {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': chunkSize,
              'Content-Type': cType,
              'Cache-Control': 'no-store',
            });
            const stream = fs.createReadStream(fullPath, { start, end });
            stream.on('error', () => {
              if (!res.headersSent) { res.writeHead(500); res.end(); } else res.destroy();
            });
            res.on('close', () => stream.destroy());
            return stream.pipe(res);
          }
        }
        res.writeHead(200, {
          'Content-Type': cType,
          'Content-Length': stat.size,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        });
        const stream = fs.createReadStream(fullPath);
        stream.on('error', () => {
          if (!res.headersSent) { res.writeHead(500); res.end(); } else res.destroy();
        });
        res.on('close', () => stream.destroy());
        return stream.pipe(res);
      }
      res.writeHead(404);
      return res.end('Not found');
    }

    // 1c. Convert .m4a / any audio file to 24kHz 16-bit mono WAV using macOS native afconvert
    if (pathname === '/api/convert-audio' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const { fileBase64, fileName } = body;
      if (!fileBase64) {
        return sendJson(res, 400, { error: { message: 'Falta el archivo de audio.' } });
      }
      const ext = path.extname(fileName || '.m4a') || '.m4a';
      const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const inputPath = path.join(DATA_DIR, `tmp_in_${stamp}${ext}`);
      const outputPath = path.join(DATA_DIR, `tmp_out_${stamp}.wav`);

      fs.writeFileSync(inputPath, Buffer.from(fileBase64, 'base64'));

      return new Promise((resolve) => {
        execFile(
          ffmpegPath,
          ['-v', 'error', '-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', outputPath],
          (err) => {
            try {
              if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
              if (err || !fs.existsSync(outputPath)) {
                sendJson(res, 500, {
                  error: { message: `No se pudo convertir el archivo ${ext}: ${err?.message || 'Error desconocido'}` },
                });
                return resolve();
              }
              const wavBuffer = fs.readFileSync(outputPath);
              fs.unlinkSync(outputPath);
              const durationSec = extractPcmFloat(wavBuffer).length / SR;
              sendJson(res, 200, {
                wavBase64: wavBuffer.toString('base64'),
                durationSec,
                fileName: (fileName || 'audio').replace(/\.[^.]+$/, '') + '_24kHz.wav',
              });
              resolve();
            } catch (cleanupErr) {
              sendJson(res, 500, { error: { message: cleanupErr.message } });
              resolve();
            }
          }
        );
      });
    }

    // 2. List voices
    if (pathname === '/api/voices' && req.method === 'GET') {
      const apiKey = req.headers['x-gemini-api-key'] || getDefaultGeminiApiKey();
      const localVoices = readLocalVoices();
      const result = await googleApiRequest('/v1beta/voices', 'GET', apiKey);
      if (result.statusCode >= 200 && result.statusCode < 300 && Array.isArray(result.data.voices)) {
        const replicatedRemote = result.data.voices.filter((v) => v.type !== 'prebuilt');
        return sendJson(res, 200, {
          localVoices,
          remoteReplicatedVoices: replicatedRemote,
        });
      }
      return sendJson(res, result.statusCode || 500, {
        localVoices,
        error: result.data?.error || result.data,
      });
    }

    // 2b. Delete a voice
    if (pathname === '/api/voices/delete' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const apiKey =
        body.apiKey ||
        req.headers['x-gemini-api-key'] ||
        getDefaultGeminiApiKey();
      const voiceId = (body.voiceId || '').trim();
      if (!voiceId) {
        return sendJson(res, 400, { error: { message: 'Falta voiceId.' } });
      }
      if (voiceId.startsWith('voice_')) {
        await googleApiRequest(`/v1beta/voices/${encodeURIComponent(voiceId)}`, 'DELETE', apiKey);
      }
      const updated = removeLocalVoice(voiceId);
      return sendJson(res, 200, { localVoices: updated });
    }

    // 3. Clone / Create Replicated Voice (independent voices or explicit Ciro register)
    if (pathname === '/api/voices/clone' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const apiKey =
        body.apiKey ||
        req.headers['x-gemini-api-key'] ||
        getDefaultGeminiApiKey();
      if (body.registerKey !== undefined && body.registerKey !== null && typeof body.registerKey !== 'string') {
        return sendJson(res, 400, {
          error: {
            code: 'INVALID_REGISTER_KEY',
            message: 'Registro de voz inválido. Claves permitidas: normal, susurrando, triste, alegre, riendo, gritando.',
          },
        });
      }
      const rawRegisterKey = body.registerKey === undefined || body.registerKey === null ? '' : body.registerKey;
      const registerKey = rawRegisterKey.trim().toLowerCase();
      if (rawRegisterKey !== '' && (!VOICE_REGISTER_KEY_RE.test(registerKey) || !ALLOWED_VOICE_REGISTER_KEYS.has(registerKey))) {
        return sendJson(res, 400, {
          error: {
            code: 'INVALID_REGISTER_KEY',
            message: 'Registro de voz inválido. Claves permitidas: normal, susurrando, triste, alegre, riendo, gritando.',
          },
        });
      }
      const regSpec = VOICE_REGISTERS_SPEC.find((r) => r.key === registerKey);
      const displayName = (body.displayName || regSpec?.displayName || 'Voz Ciro').trim();
      const model = body.model || (process.env.FABRICA_TTS_MODEL || 'example-tts-model');
      const store = body.store !== undefined ? Boolean(body.store) : true;
      let sourceAudioBase64 = body.sourceAudioBase64;
      let consentAudioBase64 = body.consentAudioBase64;

      if (!registerKey && !body.displayName?.trim()) {
        return sendJson(res, 400, { error: { message: 'Escribe un nombre para la nueva voz.' } });
      }

      if (!sourceAudioBase64 || !consentAudioBase64) {
        return sendJson(res, 400, {
          error: { message: 'Falta el archivo de muestra de voz (source_audio) o el consentimiento.' },
        });
      }

      try {
        const source = await convertAnyMediaToWav24kBuffer(sourceAudioBase64, 'source.wav');
        const consent = await convertAnyMediaToWav24kBuffer(consentAudioBase64, 'consent.wav');
        const problem = validateVoicePair(source, consent);
        if (problem) return sendJson(res, 400, { error: { message: problem } });
        sourceAudioBase64 = source.cleanWavBuf.toString('base64');
        consentAudioBase64 = consent.cleanWavBuf.toString('base64');
      } catch {
        return sendJson(res, 400, { error: { message: 'No se pudieron leer ambas grabaciones.' } });
      }

      const pairId = crypto.randomUUID();
      const sourceSaveName = `source_${pairId}.wav`;
      const consentFile = `consent_${pairId}.wav`;
      const resolvedVoiceDir = path.resolve(VOICE_DIR);
      const resolvedSourceSavePath = path.resolve(resolvedVoiceDir, sourceSaveName);
      if (
        path.basename(sourceSaveName) !== sourceSaveName ||
        !resolvedSourceSavePath.startsWith(resolvedVoiceDir + path.sep)
      ) {
        return sendJson(res, 400, {
          error: { code: 'INVALID_REGISTER_KEY', message: 'Ruta de muestra de voz fuera de VOICE_DIR.' },
        });
      }


      const payload = {
        store,
        voice: {
          model,
          type: 'replicated',
          display_name: displayName,
          replicated: {
            source_audio: {
              mime_type: 'audio/wav',
              data: sourceAudioBase64,
            },
            consent_audio: {
              mime_type: 'audio/wav',
              data: consentAudioBase64,
            },
          },
        },
      };

      const apiRes = await googleApiRequest('/v1beta/voices', 'POST', apiKey, payload);

      if (apiRes.statusCode >= 200 && apiRes.statusCode < 300) {
        const created = apiRes.data;
        const voiceIdentifier = created?.id || created?.key || created?.name;
        if (!voiceIdentifier) return sendJson(res, 502, { error: { message: 'Gemini no devolvió un identificador de voz.' } });
        fs.writeFileSync(resolvedSourceSavePath, Buffer.from(sourceAudioBase64, 'base64'), { mode: 0o600 });
        fs.writeFileSync(path.join(VOICE_DIR, consentFile), Buffer.from(consentAudioBase64, 'base64'), { mode: 0o600 });
        const savedEntry = {
          id: voiceIdentifier,
          display_name: created.display_name || displayName,
          registerKey: registerKey || undefined,
          model: created.model || model,
          type: created.type || 'replicated',
          store,
          createdAt: new Date().toISOString(),
          sourceFile: sourceSaveName,
          consentFile,
          independent: !registerKey,
          rawResponse: created,
        };
        const updatedLocalVoices = saveLocalVoice(savedEntry);
        return sendJson(res, 200, {
          voice: created,
          voiceId: voiceIdentifier,
          registerKey: registerKey || null,
          localVoices: updatedLocalVoices,
        });
      }

      const rawError = apiRes.data?.error || apiRes.data;
      return sendJson(res, apiRes.statusCode || 400, {
        error: {
          message: extractReadableGoogleError(rawError),
          raw: rawError,
        },
      });
    }

    // 7. Transcribe uploaded audio/video into clean Spanish script (and attach resource to project if projectId provided)
    if (pathname === '/api/transcribe-media' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const apiKey =
        body.apiKey ||
        req.headers['x-gemini-api-key'] ||
        getDefaultGeminiApiKey();
      const projectId = String(body.projectId || '').trim();
      const resourceId = String(body.resourceId || '').trim();
      let { fileBase64, fileName } = body;
      const sourceSnapshot = projectId ? readProjectsRaw().find(p => p.id === projectId) : null;
      if (projectId && !sourceSnapshot) return sendJson(res, 404, { error: { message: 'Proyecto no encontrado.' } });
      if (projectId && activeCalibrations.has(projectId)) return sendJson(res, 409, { error: { message: 'Espera a que termine la preparación antes de cambiar la narración.' } });
      const sourceFingerprint = p => JSON.stringify([p?.scriptText, p?.voiceId, p?.masterWavFileName, p?.calibration?.revision, p?.calibration?.status]);
      const expectedSource = sourceFingerprint(sourceSnapshot);

      if (!fileBase64 && projectId && resourceId) {
        const projRaw = readProjectsRaw().find((p) => p.id === projectId);
        const resItem = (projRaw?.resources || []).find((r) => r.id === resourceId);
        if (resItem?.fileName && fs.existsSync(path.join(DATA_DIR, resItem.fileName))) {
          fileBase64 = fs.readFileSync(path.join(DATA_DIR, resItem.fileName)).toString('base64');
          fileName = resItem.name || resItem.fileName;
        }
      }

      if (!fileBase64) {
        return sendJson(res, 400, { error: { message: 'Sube un archivo de audio o video (.mp4, .mov, .mp3, .m4a, .wav).' } });
      }

      req._startedJobStatus = true;
      req._jobProjectId = projectId || null;
      updateJobStatus({
        active: true,
        projectId,
        jobType: 'transcribe',
        step: 1,
        totalSteps: 3,
        progress: 22,
        title: 'Paso 1/3 · Extrayendo audio a 24 kHz WAV',
        detail: `Procesando archivo ${fileName || 'multimedia'}...`,
        startedAt: Date.now(),
      });

      const { cleanWavBuf, durationSec } = await convertAnyMediaToWav24kBuffer(fileBase64, fileName);

      updateJobStatus({
        active: true,
        projectId,
        jobType: 'transcribe',
        step: 2,
        totalSteps: 3,
        progress: 64,
        title: 'Paso 2/3 · Transcribiendo locución con Gemini IA',
        detail: `Reconociendo palabras y puntuación (${durationSec.toFixed(1)}s de audio)...`,
      });

      const { transcript, summaryTopic } = await transcribeWavBufferToSpanish(apiKey, cleanWavBuf);

      let updatedProj = null;
      if (projectId) {
        const currentSource = readProjectsRaw().find(p => p.id === projectId);
        if (!currentSource || activeCalibrations.has(projectId) || sourceFingerprint(currentSource) !== expectedSource) {
          updateJobStatus({ active: false, title: 'Transcripción no aplicada', detail: 'El guion o su preparación cambió durante la transcripción.' });
          return sendJson(res, 409, { error: { message: 'El proyecto cambió mientras se transcribía. Repite la transcripción para no sobrescribir el guion vigente.' } });
        }
        let newResObj = null;
        if (!resourceId && body.fileBase64) {
          const ext = path.extname(fileName || '.m4a').toLowerCase() || '.m4a';
          const isVideo = ['.mp4', '.mov', '.webm', '.mkv'].includes(ext);
          const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const storedFileName = `proj_res_${projectId}_${stamp}${ext}`;
          const rawBuf = Buffer.from(body.fileBase64, 'base64');
          fs.writeFileSync(path.join(DATA_DIR, storedFileName), rawBuf);
          newResObj = {
            id: `res_${stamp}`,
            name: fileName || storedFileName,
            kind: 'audio_ref',
            mediaType: isVideo ? 'video' : 'audio',
            fileName: storedFileName,
            url: `/history/${encodeURIComponent(storedFileName)}`,
            sizeKb: Math.max(1, Math.round(rawBuf.length / 1024)),
            durationSec: Number(durationSec.toFixed(2)),
            transcript,
            createdAt: new Date().toISOString(),
          };
        }
        let scriptChangedByTranscript = false;
        updatedProj = updateProjectRecord(projectId, (p) => {
          if (transcript && transcript !== p.scriptText) {
            scriptChangedByTranscript = true;
            if (p.masterWavFileName || p.calibration) archiveProjectRevision(p);
            p.calibration = { status: 'stale', revision: null, scenes: [], plan: null };
            p.scriptText = transcript;
          }
          p.inputMode = `media_file (${fileName || 'audio'})`;
          if (newResObj) {
            p.resources = [newResObj, ...(p.resources || [])];
          } else if (resourceId) {
            p.resources = (p.resources || []).map((r) => (r.id === resourceId ? { ...r, transcript } : r));
          }
          return p;
        });
        if (scriptChangedByTranscript && typeof invalidateProjectManifestOnVoiceOrScriptChange === 'function') {
          invalidateProjectManifestOnVoiceOrScriptChange(projectId);
        }
      }

      updateJobStatus({
        active: false,
        projectId,
        jobType: 'transcribe',
        step: 3,
        totalSteps: 3,
        progress: 100,
        title: 'Transcripción completada',
        detail: `✓ ${fileName || 'Audio'} transcrito (${durationSec.toFixed(1)}s).`,
      });

      return sendJson(res, 200, {
        transcript,
        summaryTopic,
        durationSec: Number(durationSec.toFixed(2)),
        referenceWavBase64: cleanWavBuf.toString('base64'),
        project: updatedProj,
        projects: listHydratedProjects(),
      });
    }

    // 8. Smart Context Analysis + 1.0x Faithful Voice Synthesis + Exact JSON Blueprint (9-10s Flow scenes)
    if (pathname === '/api/smart-blueprint' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const apiKey =
        body.apiKey ||
        req.headers['x-gemini-api-key'] ||
        getDefaultGeminiApiKey();
      const projectId = String(body.projectId || '').trim();
      const project = readProjectsRaw().find(p => p.id === projectId);
      if (!project) return sendJson(res, 404, { error: { message: 'Proyecto no encontrado.' } });
      const voiceId = String(body.voiceId || project.voiceId || 'auto');
      let scriptText = unwrapPlainScriptText(String(body.text ?? project.scriptText ?? '').trim());
      let inputMode = body.inputMode || project.inputMode || 'text';
      if (!scriptText && body.fileBase64) {
        inputMode = 'media_transcription';
        const { cleanWavBuf } = await convertAnyMediaToWav24kBuffer(body.fileBase64, body.fileName || 'input.mp4');
        scriptText = (await transcribeWavBufferToSpanish(apiKey, cleanWavBuf)).transcript;
      }
      if (!scriptText) return sendJson(res, 400, { error: { message: 'Ingresa el guion o un archivo para transcribir.' } });
      if (typeof productionCore !== 'undefined' && typeof productionCore?.stageAudits?.assertStageAuditGate === 'function') {
        try {
          productionCore.stageAudits.assertStageAuditGate({ projectId, stage: 'research', purpose: 'voice', cfg: productionCore.cfg });
        } catch (gateErr) {
          return sendJson(res, gateErr.statusCode || 409, {
            error: { code: gateErr.code || 'STAGE_AUDIT_REQUIRED', message: gateErr.message },
          });
        }
      }
      if (typeof activeCalibrations === 'undefined' || !activeCalibrations.has(projectId)) {
        req._startedJobStatus = true;
        req._jobProjectId = projectId;
      }
      const result = await runProjectCalibration({ projectId, apiKey, voiceId, scriptText, inputMode, resume: body.resume === true });
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/smart-blueprint/scene-emotion' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      const project = readProjectsRaw().find(p => p.id === projectId);
      if (!project) return sendJson(res, 404, { error: { message: 'Proyecto no encontrado.' } });
      const current = hydrateProject(project);
      const sceneNumber = Number(body.sceneNumber || body.escena);
      const sceneIndex = current.blueprint?.escenas?.findIndex(s => Number(s.escena) === sceneNumber) ?? -1;
      if (sceneIndex < 0) return sendJson(res, 400, { error: { message: 'Primero completa la preparación de voz.' } });
      if (current.blueprint?.storyPartition) {
        if (body.copy !== undefined || body.durationSec !== undefined || body.duracion_seg !== undefined) {
          return sendJson(res, 409, {
            error: {
              code: 'STORY_PARTITION_LOCKED',
              message:
                'Este episodio anterior tiene bloques de voz y cortes vinculados. Conserva su reloj e inicia otro proyecto si quieres cambiar la narración.',
            },
          });
        }
        const nextEmotion = normalizeEmotionRegisterKey(
          body.emotion || body.emocion_principal || current.blueprint.escenas[sceneIndex]?.emocion_principal || 'normal',
        );
        const nextBp = structuredClone(current.blueprint);
        const bpScene = nextBp.escenas[sceneIndex];
        if (nextEmotion === 'normal') {
          delete bpScene.emocion_principal;
          delete bpScene.registro_voz;
        } else {
          bpScene.emocion_principal = nextEmotion;
          bpScene.registro_voz = nextEmotion;
        }
        if (current.jsonFileName) {
          fs.writeFileSync(path.join(DATA_DIR, current.jsonFileName), JSON.stringify(nextBp, null, 2), 'utf8');
        }
        const emotionOverrideRecord = {
          emocion_principal: nextEmotion,
          registro_voz: nextEmotion,
        };
        const beatKey =
          Array.isArray(bpScene.sourceBeatIds) && bpScene.sourceBeatIds.length > 0
            ? bpScene.sourceBeatIds.join('+')
            : null;
        const nextOverrides = {
          ...(project.sceneEmotionOverrides && typeof project.sceneEmotionOverrides === 'object'
            ? project.sceneEmotionOverrides
            : {}),
          [String(sceneNumber)]: emotionOverrideRecord,
          ...(bpScene.sceneContentHash ? { [`hash:${bpScene.sceneContentHash}`]: emotionOverrideRecord } : {}),
          ...(beatKey ? { [`beat:${beatKey}`]: emotionOverrideRecord } : {}),
        };
        const updatedProj = typeof updateProjectRecord === 'function'
          ? updateProjectRecord(projectId, (p) => {
              p.sceneEmotionOverrides = nextOverrides;
              return p;
            })
          : hydrateProject(project);
        const tv = bpScene.tiempos_voz_seg || null;
        const tailVal = tv && Number.isFinite(Number(tv.pausa_final)) ? Number(tv.pausa_final) : null;
        return sendJson(res, 200, {
          status: 'ready',
          projectId,
          sceneNumber,
          inPlaceEmotionOnly: true,
          sceneEmotionOverrides: nextOverrides,
          blueprint: nextBp,
          updatedScene: bpScene,
          updatedSceneTiming: tv
            ? {
                scene: sceneNumber,
                durationSec: bpScene.duracion_seg,
                speechStartSec: tv.inicio_voz ?? 0,
                speechEndSec: tv.fin_voz ?? null,
                tailSeconds: tailVal,
                tailOk: tailVal !== null ? tailVal <= sceneTiming.MAX_TAIL_SECONDS : true,
                tailStatus: bpScene.tail_status || (tailVal !== null && tailVal > sceneTiming.MAX_TAIL_SECONDS ? 'tail_too_long' : 'ok'),
                suggestedAdjustment: bpScene.ajuste_sugerido || null,
              }
            : null,
          project: updatedProj,
          projects: listHydratedProjects(),
        });
      }
      const scenes = structuredClone(current.blueprint.escenas);
      const changed = scenes[sceneIndex];
      changed.emocion_principal = normalizeEmotionRegisterKey(body.emotion || body.emocion_principal || changed.emocion_principal);
      changed.registro_voz = changed.emocion_principal;
      if (body.copy !== undefined) {
        const cleanedSceneCopy =
          typeof cleanSpokenCopyText === 'function'
            ? cleanSpokenCopyText(String(body.copy))
            : String(body.copy).replace(/\s+/g, ' ').trim();
        if (!cleanedSceneCopy) {
          return sendJson(res, 400, { error: { message: 'El texto de la escena no puede estar vacío.' } });
        }
        changed.copy = cleanedSceneCopy;
        changed.copy_original = cleanedSceneCopy;
      }
      if (body.durationSec !== undefined || body.duracion_seg !== undefined) {
        const duration = Number(body.durationSec ?? body.duracion_seg);
        if (changed.needsFlow === false) {
          if (!Number.isFinite(duration) || duration <= 0) {
            return sendJson(res, 400, { error: { message: 'La duración de la escena visual debe ser mayor a 0.' } });
          }
          const frames = Math.max(24, Math.round(duration * 24));
          changed.frame_count_24fps = frames;
          changed.duracion_seg = Number((frames / 24).toFixed(6));
          changed.duracion_ms = Math.round((frames * 1000) / 24);
        } else {
          const policyAllowed = project.calibration?.calibrationPolicy?.allowedSeconds || sceneTiming.ALLOWED_SECONDS;
          if (!policyAllowed.includes(duration)) {
            return sendJson(res, 400, {
              error: { message: `La duración debe ser un entero permitido (${policyAllowed.join(', ')} segundos).` },
            });
          }
          changed.duracion_seg = duration;
          changed.duracion_ms = duration * 1000;
          changed.frame_count_24fps = duration * 24;
        }
      }
      const rawPlainScript = typeof unwrapPlainScriptText === 'function'
        ? unwrapPlainScriptText(String(project.scriptText || ''))
        : String(project.scriptText || '').trim();
      const plainScriptText =
        body.copy !== undefined
          ? scenes.map(s => String(s.copy || '').trim()).filter(Boolean).join(' ')
          : (rawPlainScript || scenes.map(s => String(s.copy || '').trim()).filter(Boolean).join(' '));
      if (typeof resolveActiveStudioWorkspaceRoots === 'function') {
        const dir = path.join(resolveActiveStudioWorkspaceRoots().projectsRoot, projectId);
        if (voiceAlignment.approval(dir, plainScriptText)) {
          productionCore.stageAudits.assertStageAuditGate({ projectId, stage: 'research', purpose: 'voice', cfg: productionCore.cfg });
        }
      }
      const nextSceneEmotionOverrides = {
        ...(project.sceneEmotionOverrides && typeof project.sceneEmotionOverrides === 'object' ? project.sceneEmotionOverrides : {}),
        [String(sceneNumber)]: {
          emocion_principal: changed.emocion_principal,
          registro_voz: changed.registro_voz,
          ...(body.copy !== undefined ? { copy: changed.copy } : {}),
          ...(body.durationSec !== undefined || body.duracion_seg !== undefined ? { duracion_seg: changed.duracion_seg } : {}),
        },
      };
      if (typeof updateProjectRecord === 'function') {
        updateProjectRecord(projectId, (p) => {
          p.sceneEmotionOverrides = nextSceneEmotionOverrides;
          if (typeof p.scriptText === 'string' && p.scriptText.trim().startsWith('{')) {
            p.scriptText = plainScriptText;
          }
          return p;
        });
      }
      const explicitDurationRequested = body.durationSec !== undefined || body.duracion_seg !== undefined;
      let resumePlan;
      let resumeScenes;
      if (project.calibration?.status === 'ready' && project.calibration.plan) {
        resumePlan = structuredClone(project.calibration.plan);
        if (body.copy !== undefined) {
          resumePlan.originalFullScript = plainScriptText;
        }
        resumeScenes = structuredClone(project.calibration.scenes);
        const block = resumePlan.bloques[sceneIndex];
        Object.assign(block, {
          duracion_objetivo_seg: changed.duracion_seg,
          ...(Number.isFinite(Number(changed.duracion_ms)) ? { duracion_ms: Number(changed.duracion_ms) } : {}),
          ...(Number.isInteger(changed.frame_count_24fps) ? { frame_count_24fps: changed.frame_count_24fps } : {}),
          duracion_fija: explicitDurationRequested ? changed.needsFlow !== false : Boolean(!block.bookendLiteral && changed.needsFlow !== false),
          emocion_principal: changed.emocion_principal,
          registro_voz: changed.emocion_principal,
          copy_bloque: changed.copy,
          copy_original_bloque: changed.copy_original || changed.copy,
        });
        resumeScenes[sceneIndex] = { status: 'pending', calibratedBlock: {}, reason: 'Escena modificada.' };
      } else {
        resumePlan = {
          tema: current.blueprint.titulo || project.name || 'Proyecto Voz Ciro',
          originalFullScript: plainScriptText,
          bloques: scenes.map((s, idx) => ({
            bloque: idx + 1,
            rol: s.nombre_escena || `Escena ${idx + 1}`,
            duracion_objetivo_seg: Number(s.duracion_seg || 5),
            ...(Number.isFinite(Number(s.duracion_ms)) ? { duracion_ms: Number(s.duracion_ms) } : {}),
            ...(Number.isInteger(s.frame_count_24fps) ? { frame_count_24fps: s.frame_count_24fps } : {}),
            ...(typeof s.needsFlow === 'boolean' ? { needsFlow: s.needsFlow, bookendLiteral: true } : {}),
            duracion_fija: idx === sceneIndex ? (explicitDurationRequested ? s.needsFlow !== false : false) : s.needsFlow !== false,
            emocion_principal: s.emocion_principal || 'normal',
            registro_voz: s.registro_voz || s.emocion_principal || 'normal',
            copy_original_bloque: s.copy_original || s.copy || '',
            copy_bloque: s.copy || '',
          })),
        };
        resumeScenes = scenes.map((_, idx) => ({
          status: 'pending',
          calibratedBlock: {},
          reason: idx === sceneIndex ? 'Escena modificada.' : 'Revalidación.',
        }));
      }
      const singleScenePolicy = project.calibration?.calibrationPolicy
        ? {
            ...project.calibration.calibrationPolicy,
            packToMaxDuration: body.preserveSceneCount === false ? Boolean(project.calibration.calibrationPolicy.packToMaxDuration) : false,
          }
        : null;
      if (typeof activeCalibrations === 'undefined' || !activeCalibrations.has(projectId)) {
        req._startedJobStatus = true;
        req._jobProjectId = projectId;
      }
      const result = await runProjectCalibration({
        projectId,
        apiKey:
          body.apiKey ||
          req.headers['x-gemini-api-key'] ||
          getDefaultGeminiApiKey(),
        voiceId: project.voiceId || 'auto',
        scriptText: plainScriptText,
        inputMode: 'text',
        resumePlan,
        resumeScenes,
        calibrationPolicy: singleScenePolicy,
      });
      const updatedCalBlock = result.calibration?.scenes?.[sceneIndex]?.calibratedBlock || null;
      return sendJson(res, 200, {
        ...result,
        sceneNumber,
        sceneEmotionOverrides: nextSceneEmotionOverrides,
        updatedScene: result.blueprint?.escenas?.[sceneIndex] || null,
        updatedSceneTiming: updatedCalBlock
          ? {
              scene: sceneNumber,
              durationSec: updatedCalBlock.duracion_seg,
              speechStartSec: updatedCalBlock.inicio_voz_seg,
              speechEndSec: updatedCalBlock.fin_voz_seg,
              tailSeconds: updatedCalBlock.pausa_final_seg,
              tailOk: Number(updatedCalBlock.pausa_final_seg ?? 0) <= sceneTiming.MAX_TAIL_SECONDS,
              tailStatus: updatedCalBlock.tail_status || (Number(updatedCalBlock.pausa_final_seg ?? 0) <= sceneTiming.MAX_TAIL_SECONDS ? 'ok' : 'tail_too_long'),
              suggestedAdjustment: updatedCalBlock.ajuste_sugerido || null,
            }
          : null,
      });
    }

    // 8b. POST /api/flow-video-retime, /api/flow-video-retime-batch & /api/montage/run — Delegated to lib/montage-service.cjs
    if (pathname === '/api/montage/run' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      if (!projectId) {
        return sendJson(res, 400, { error: { message: 'Falta projectId para ejecutar el montaje.' } });
      }
      const apiKey = body.apiKey || req.headers['x-gemini-api-key'] || getDefaultGeminiApiKey();
      req._startedJobStatus = true;
      req._jobProjectId = projectId;
      const result = await montageService.runMontage(projectId, {
        allowMissingScenes: body.allowMissingScenes === true,
        force: body.force === true,
        selectedTakes: body.selectedTakes,
        selectedWavFileName: body.selectedWavFileName || '',
        apiKey,
        skipLock: true,
      });
      return sendJson(res, 200, {
        ...result,
        projects: listHydratedProjects(),
      });
    }

    if ((pathname === '/api/flow-video-retime' || pathname === '/api/flow-video-retime-batch') && req.method === 'POST') {
      const isBinaryUpload =
        pathname === '/api/flow-video-retime' &&
        String(req.headers['content-type'] || '').toLowerCase().startsWith('application/octet-stream');

      if (pathname === '/api/flow-video-retime-batch') {
        const body = await parseJsonBody(req);
        const apiKey = body.apiKey || req.headers['x-gemini-api-key'] || getDefaultGeminiApiKey();
        const projectId = String(body.projectId || '').trim();
        if (!projectId) {
          return sendJson(res, 400, { error: { message: 'Falta projectId para sincronización en lote.' } });
        }
        const plan = montageService.inspectMontagePlan(projectId);
        const readyFlowItems = plan.scenes
          .filter((s) => s.needsFlow && s.flowItem?.status === 'ready' && s.flowItem.file)
          .map((s) => s.flowItem);
        const requiredFlowCount = plan.scenes.filter((s) => s.needsFlow).length;
        const hasRecordedMissing = plan.missingVideoScenes.length > 0;

        if (!readyFlowItems.length) {
          if (body.allowEmptyFlow === true || hasRecordedMissing || requiredFlowCount === 0) {
            const missingFlowScenes = plan.scenes
              .filter((s) => s.needsFlow && s.status !== 'synced' && s.status !== 'synced_manual')
              .map((s) => s.scene);
            return sendJson(res, 200, {
              projectId,
              syncedCount: 0,
              scenes: [],
              missingFlowScenes,
              projects: listHydratedProjects(),
            });
          }
          return sendJson(res, 409, {
            error: { message: 'No hay clips de Flow vigentes registrados en el proyecto para sincronizar.' },
          });
        }

        const tel = typeof projectTelemetry !== 'undefined' ? projectTelemetry : null;
        const syncTargets = body.force === true ? readyFlowItems : plan.pendingSyncScenes.map((s) => s.flowItem);
        const batchStep = tel?.beginProjectStep(projectId, {
          stage: 'montage',
          stepKey: 'montage.sync-batch',
          label: `Sincronizando ${syncTargets.length} escenas con Voz 1.0x`,
          detail: syncTargets[0] ? `Escena ${syncTargets[0].scene} (1/${syncTargets.length})` : 'Todas vigentes',
        }) || null;
        try {
          req._startedJobStatus = true;
          req._jobProjectId = projectId;
          const syncOut = await montageService.syncPendingScenes(projectId, {
            plan,
            force: body.force === true,
            apiKey,
            jobType: 'retime',
          });
          const batchResults = syncOut.results.map((singleRes) => ({
            scene: singleRes.escena,
            takeId: singleRes.take?.takeId || null,
            fluidezPct: singleRes.take?.fluidezPct ?? null,
            errorResidualMs: singleRes.take?.errorResidualMs ?? null,
            omisiones: singleRes.retiming?.omisiones_flow_detectadas || [],
          }));
          tel?.endProjectStep(batchStep, {
            status: 'ok',
            detail: `${batchResults.length} escenas sincronizadas`,
            meta: { timing: syncOut.timing },
          });
          return sendJson(res, 200, {
            projectId,
            syncedCount: batchResults.length,
            scenes: batchResults,
            timing: syncOut.timing,
            projects: listHydratedProjects(),
          });
        } catch (batchErr) {
          tel?.endProjectStep(batchStep, { status: 'failed', detail: batchErr?.message || 'Error' });
          throw batchErr;
        }
      }

      let singlePayload;
      if (isBinaryUpload) {
        const videoBuffer = await parseRawBinaryBody(req);
        if (!Buffer.isBuffer(videoBuffer) || videoBuffer.length === 0) {
          return sendJson(res, 400, { error: { message: 'El archivo de video recibido está vacío.' } });
        }
        const safeDecode = (v, fallback = '') => {
          if (!v) return fallback;
          try { return decodeURIComponent(String(v)); } catch { return String(v); }
        };
        singlePayload = {
          projectId: String(req.headers['x-project-id'] || '').trim(),
          targetScene: String(req.headers['x-scene'] || 'auto').trim() || 'auto',
          videoFileName: safeDecode(req.headers['x-file-name'], 'flow_clip.mp4'),
          selectedWavFileName: safeDecode(req.headers['x-master-wav'], ''),
          apiKey: String(req.headers['x-gemini-api-key'] || getDefaultGeminiApiKey() || ''),
          videoBuffer,
        };
      } else {
        const body = await parseJsonBody(req);
        singlePayload = {
          ...body,
          apiKey: body.apiKey || req.headers['x-gemini-api-key'] || getDefaultGeminiApiKey(),
        };
      }

      const singleTel = typeof projectTelemetry !== 'undefined' ? projectTelemetry : null;
      const singleStep = singlePayload.projectId
        ? singleTel?.beginProjectStep(singlePayload.projectId, {
            stage: 'montage',
            stepKey: 'montage.sync',
            label:
              singlePayload.targetScene && singlePayload.targetScene !== 'auto'
                ? `Sincronizando Escena ${singlePayload.targetScene} con Voz 1.0x`
                : 'Sincronizando toma de Flow con Voz 1.0x',
            detail: String(singlePayload.videoFileName || ''),
          }) || null
        : null;
      try {
        req._startedJobStatus = true;
        req._jobProjectId = singlePayload.projectId || null;
        updateJobStatus({
          active: true,
          projectId: singlePayload.projectId,
          jobType: 'retime',
          step: 1,
          totalSteps: 4,
          progress: 14,
          title: 'Paso 1/4 · Extrayendo audio 16 kHz del clip Flow',
          detail: `Analizando ${singlePayload.videoFileName || 'video.mp4'}...`,
          startedAt: Date.now(),
        });
        const single = await montageService.syncSingleScene(singlePayload);
        updateJobStatus({
          active: false,
          projectId: single.projectId,
          jobType: 'retime',
          step: 4,
          totalSteps: 4,
          progress: 100,
          title: `¡Escena ${single.escena} sincronizada!`,
          detail: `✓ ${single.take?.label || 'Toma'} lista (${single.take?.fluidezPct ?? 94}% fluidez).`,
        });
        singleTel?.endProjectStep(singleStep, {
          status: 'ok',
          detail: `Escena ${single.escena} (${single.take?.fluidezPct ?? 94}% fluidez)`,
          meta: { timing: single.timing },
        });
        return sendJson(res, 200, {
          ...single,
          projects: listHydratedProjects(),
        });
      } catch (retimeErr) {
        singleTel?.endProjectStep(singleStep, { status: 'failed', detail: retimeErr?.message || 'Error' });
        throw retimeErr;
      }
    }

    if (['/api/flow-scene-take/select', '/api/flow-scene-take/delete'].includes(pathname) && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const project = requireCurrentProjectSession(String(body.projectId || ''), body.selectedWavFileName || '');
      const safeWav = project.masterWavFileName;
      const meta = readSessionMeta(safeWav);
      const scKey = String(body.escena || '');
      const takeId = String(body.takeId || '');
      const takes = meta.takesByScene[scKey] || [];
      const take = takes.find(t => t.takeId === takeId);
      if (!take) return sendJson(res, 404, { error: { message: 'No se encontró la toma solicitada en esta revisión.' } });
      if (pathname.endsWith('/select')) {
        if (meta.selectedTakeByScene[scKey] !== takeId) invalidateFinal(meta);
        meta.selectedTakeByScene[scKey] = takeId;
      } else {
        // Retain physical files so historical revisions remain recoverable.
        meta.takesByScene[scKey] = takes.filter(t => t.takeId !== takeId);
        if (meta.selectedTakeByScene[scKey] === takeId) {
          invalidateFinal(meta);
          if (meta.takesByScene[scKey].length) meta.selectedTakeByScene[scKey] = meta.takesByScene[scKey][0].takeId;
          else delete meta.selectedTakeByScene[scKey];
        }
      }
      saveSessionMeta(safeWav, meta);
      const updated = updateProjectRecord(project.id, p => p);
      return sendJson(res, 200, { project: updated, projects: listHydratedProjects(), sessionMeta: meta });
    }

    if (pathname === '/api/flow-video-merge' && req.method === 'POST') {
      const body = await parseJsonBody(req);
      const mergeProjectId = String(body.projectId || '');
      req._startedJobStatus = true;
      req._jobProjectId = mergeProjectId || null;
      const merged = await montageService.mergeProject(mergeProjectId, {
        selectedWavFileName: body.selectedWavFileName || '',
        selectedTakes: body.selectedTakes || {},
        allowMissingScenes: body.allowMissingScenes === true,
      });
      return sendJson(res, 200, {
        ...merged,
        projects: listHydratedProjects(),
      });
    }


    // 4e. POST /api/cache/clear — Remove only regenerable TTS cache and temporary conversion files.
    if (pathname === '/api/cache/clear' && req.method === 'POST') {
      let removedCount = 0;
      if (fs.existsSync(CACHE_DIR)) {
        for (const f of fs.readdirSync(CACHE_DIR)) {
          try {
            fs.unlinkSync(path.join(CACHE_DIR, f));
            removedCount++;
          } catch {
            // ignore unlink errors
          }
        }
      }
      if (fs.existsSync(DATA_DIR)) {
        for (const f of fs.readdirSync(DATA_DIR)) {
          if (f.startsWith('tmp_')) {
            try {
              fs.unlinkSync(path.join(DATA_DIR, f));
              removedCount++;
            } catch {
              // ignore unlink errors
            }
          }
        }
      }
      return sendJson(res, 200, {
        cleared: true,
        removedFiles: removedCount,
        history: listHistoryFiles(),
      });
    }

    // 5. Static files
    let decodedPathname;
    try {
      decodedPathname = decodeURIComponent(pathname);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Bad Request');
    }
    if (decodedPathname.includes('\0')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }
    const relStaticPath = decodedPathname === '/'
      ? 'index.html'
      : decodedPathname === '/library' && req.method === 'GET'
        ? 'library.html'
        : decodedPathname.replace(/^\/+/, '');
    if (relStaticPath.split(/[\\/]/).includes('..')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }
    const resolvedPublicDir = path.resolve(PUBLIC_DIR);
    const filePath = path.resolve(resolvedPublicDir, relStaticPath);
    if (filePath !== resolvedPublicDir && !filePath.startsWith(resolvedPublicDir + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    let realFilePath = null;
    try {
      realFilePath = fs.realpathSync(filePath);
    } catch {
      realFilePath = null;
    }
    if (!realFilePath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No encontrado');
    }
    if (!realFilePath.startsWith(PUBLIC_DIR_REAL + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }
    let staticStat = null;
    try {
      staticStat = fs.statSync(realFilePath);
    } catch {
      staticStat = null;
    }
    if (staticStat && staticStat.isFile()) {
      const ext = path.extname(realFilePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
      const stream = fs.createReadStream(realFilePath);
      stream.on('error', () => {
        if (!res.headersSent) { res.writeHead(500); res.end(); } else res.destroy();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('No encontrado');
    }
  } catch (err) {
    const otherJobActive =
      activeCalibrations.size > 0 ||
      [...activeMutationRequests].some((otherReq) => otherReq !== req && otherReq._startedJobStatus) ||
      Boolean(
        activeJobStatus?.active &&
        activeJobStatus?.projectId &&
        req._jobProjectId &&
        activeJobStatus.projectId !== req._jobProjectId,
      );
    if (req._startedJobStatus && !otherJobActive) {
      updateJobStatus({
        active: false,
        title: 'Error en operación',
        detail: err.message || 'Error interno del servidor',
      });
    }
    if (!res.headersSent) {
      sendJson(res, err.statusCode || 500, {
        error: { message: err.message || 'Error interno del servidor' },
        ...(Array.isArray(err.missingScenes) ? { missingScenes: err.missingScenes } : {}),
      });
    } else {
      try { res.end(); } catch {}
    }
  } finally {
    for (const release of releaseProductionLocks.reverse()) release();
    activeMutationRequests.delete(req);
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 900000;

function acquireStudioServerLock(port = Number(PORT), opts = {}) {
  const numericPort = Number(port);
  const allowMulti = opts.allowMulti ?? (process.env.STUDIO_ALLOW_MULTI === '1');
  if (allowMulti || numericPort === 0) {
    const noop = () => {};
    noop.bypassed = true;
    noop.lockPath = null;
    return noop;
  }
  const defaultRuntimeDir =
    fabrica.runtimeRoot ||
    (process.env.FABRICA_WORKSPACE_ROOT
      ? path.join(process.env.FABRICA_WORKSPACE_ROOT, '.runtime')
      : path.join(fabrica.root, '.runtime'));
  const runtimeDir = path.resolve(opts.runtimeDir || defaultRuntimeDir);
  const lockPath = opts.lockPath ? path.resolve(opts.lockPath) : path.join(runtimeDir, 'studio-server.lock');
  const host = opts.host || HOST;
  const startedAt = new Date().toISOString();
  return fileLock.acquireFileLockSync(lockPath, {
    action: 'studio.server',
    timeoutMs: opts.timeoutMs ?? 0,
    busyCode: 'STUDIO_ALREADY_RUNNING',
    busyMessage: (holder) => {
      const activeHost = holder?.host || '127.0.0.1';
      const activePort = holder?.port ?? '?';
      const activePid = holder?.pid ?? '?';
      return `Ya hay una instancia activa de Estudio Voz Ciro en http://${activeHost}:${activePort} (PID ${activePid}). Detén la existente o usa STUDIO_ALLOW_MULTI=1.`;
    },
    registerExitCleanup: opts.registerExitCleanup !== false,
    pidAlive: opts.pidAlive,
    extra: {
      port: Number.isFinite(numericPort) ? numericPort : PORT,
      host,
      startedAt,
    },
  });
}

if (require.main === module) {
  let releaseServerLock = null;
  try {
    productionCore.editorial.upgradeDefaultVoice({cfg: productionCore.cfg});
    releaseServerLock = acquireStudioServerLock(Number(PORT), { host: HOST });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const cleanupAndExit = () => {
    try { releaseServerLock?.(); } catch {}
    const closing = require('../../packages/core/tiktok.cjs').studio.closeAll().catch(() => {});
    server.close(() => closing.then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGINT', cleanupAndExit);
  process.once('SIGTERM', cleanupAndExit);
  server.once('close', () => {
    try { releaseServerLock?.(); } catch {}
  });
  server.once('error', (err) => {
    try { releaseServerLock?.(); } catch {}
    console.error(err);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`🎙️ Estudio Voz Ciro ejecutándose en http://${HOST}:${PORT}`);
  });
}
module.exports = { server, HOST, repairProjectVoice, reuseProjectVoice, applyPresenterPlan, acquireStudioServerLock, montageService, readProjectsRaw, hydrateProject, readSessionMeta, sessionFingerprint, isCurrentFinal, invalidateFinal, unwrapPlainScriptText, emitStage1EpisodeArtifacts, alignStage1VoiceClockAsync, enrichFlowBlueprintWithVideoNames, mergeSceneVideosWithContinuousAudio, buildFlowToCiroRetimingPlan, buildAcousticDtwRetimingPlanFallback, normalizeEmotionRegisterKey, updateJobStatus, getActiveJobStatus: () => ({ ...activeJobStatus }), activeCalibrations, activeMutationRequests, resolveActiveStudioWorkspaceRoots, invalidateProjectManifestOnVoiceOrScriptChange };
