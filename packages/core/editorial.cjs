'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const defaultCfg = require('./config.cjs');
const fileLock = require('./file-lock.cjs');
const telemetryModule = require('./telemetry.cjs');
const sceneTiming = require('../../apps/studio/lib/scene-timing.js');

const REAL_REPO_ROOT = path.resolve(defaultCfg.root);
const REAL_REPO_EDITORIAL_ROOT = path.join(REAL_REPO_ROOT, 'library', 'editorial');

const WORDS_PER_MINUTE = 180;
const SYLLABLES_PER_SEC = 5.75;
const DURATION_TOLERANCE_RATIO = 0.12;
const MIN_DURATION_SLACK_SEC = 10;
const MIN_DURATION_SLACK_UP_SEC = 30;
const MIN_TARGET_MINUTES = 0.2;
const MAX_TARGET_MINUTES = 20;


function computeDurationBounds(mins) {
  const targetSec = Number((mins * 60).toFixed(2));
  const targetWords = Math.round(mins * WORDS_PER_MINUTE);
  if (mins < 1) {
    const slackDownSec = Number(Math.min(MIN_DURATION_SLACK_SEC, Math.max(4, targetSec / 3)).toFixed(2));
    const slackUpSec = Number(Math.min(MIN_DURATION_SLACK_UP_SEC, Math.max(9, targetSec * 0.6)).toFixed(2));
    const minSec = Number(Math.max(8, targetSec - slackDownSec).toFixed(2));
    const maxSec = Number((targetSec + slackUpSec).toFixed(2));
    const slackWordsDown = Math.max(15, Math.round(targetWords * (20 / 45)));
    const slackWordsUp = Math.max(20, Math.round(targetWords * (25 / 45)));
    const minWords = Math.max(20, targetWords - slackWordsDown);
    const maxWords = targetWords + slackWordsUp;
    return {
      targetMinutes: mins,
      targetSec,
      slackDownSec,
      slackUpSec,
      minSec,
      maxSec,
      targetWords,
      minWords,
      maxWords,
    };
  }
  const slackDownSec = Number(Math.max(MIN_DURATION_SLACK_SEC, targetSec * DURATION_TOLERANCE_RATIO).toFixed(2));
  const slackUpSec = Number(Math.max(MIN_DURATION_SLACK_UP_SEC, targetSec * DURATION_TOLERANCE_RATIO).toFixed(2));
  const minSec = Number(Math.max(30, targetSec - slackDownSec).toFixed(2));
  const maxSec = Number((targetSec + slackUpSec).toFixed(2));
  const slackWordsDown = Math.max(25, Math.round((slackDownSec / 60) * WORDS_PER_MINUTE));
  const slackWordsUp = Math.max(25, Math.round((slackUpSec / 60) * WORDS_PER_MINUTE));
  const minWords = Math.max(60, targetWords - slackWordsDown);
  const maxWords = targetWords + slackWordsUp;
  return {
    targetMinutes: mins,
    targetSec,
    slackDownSec,
    slackUpSec,
    minSec,
    maxSec,
    targetWords,
    minWords,
    maxWords,
  };
}

const SPANISH_STOPWORDS = new Set([
  'a', 'al', 'algo', 'algunas', 'algunos', 'ante', 'antes', 'asi', 'aun', 'aunque',
  'bajo', 'bien', 'cada', 'casi', 'como', 'con', 'contra', 'cual', 'cuando', 'de',
  'del', 'desde', 'donde', 'dos', 'el', 'ella', 'ellas', 'ellos', 'en', 'entre',
  'era', 'eres', 'es', 'esa', 'esas', 'ese', 'eso', 'esos', 'esta', 'estaba',
  'estado', 'estan', 'estar', 'estas', 'este', 'esto', 'estos', 'fue', 'fueron',
  'ha', 'hace', 'hacen', 'hacer', 'hacia', 'han', 'hasta', 'hay', 'la', 'las',
  'le', 'les', 'lo', 'los', 'mas', 'me', 'mi', 'mis', 'mucho', 'muy', 'nada',
  'ni', 'no', 'nos', 'nosotros', 'nuestra', 'nuestro', 'o', 'otra', 'otro', 'para',
  'pero', 'poco', 'por', 'porque', 'puede', 'pueden', 'que', 'quien', 'se', 'sea',
  'segun', 'ser', 'si', 'siempre', 'sin', 'sobre', 'solo', 'son', 'su', 'sus',
  'tambien', 'tan', 'tanto', 'te', 'tener', 'tiene', 'tienen', 'todo', 'todos',
  'tu', 'tus', 'un', 'una', 'unas', 'uno', 'unos', 'va', 'vamos', 'van', 'vez', 'y', 'ya',
]);

const DEFAULT_STYLE_PROFILE = path.join(__dirname, '../production/voice.md');
// The initial Studio installation copied this exact default into the library.
const PREVIOUS_DEFAULT_VOICE = '825e227b0554e8ad1d5b818147038dc165bcd3ed95c01f6cf696b9f8017b151d';

const DEFAULT_PILLARS_DOC = {
  schemaVersion: 'editorial-pillars-1',
  updatedAt: null,
  rotationPolicy: {
    avoidSamePillarConsecutively: true,
    lookbackWindow: 4,
    preferLeastRecent: true,
  },
  pillars: [
    {
      id: 'dev-automatizacion',
      name: 'Agentes, Codex, Skills y RAG',
      description: 'Uso real de agentes (ChatGPT, Codex, MCP), skills de IA, contexto, RAG y arquitectura práctica.',
      weight: 1.0,
      researchAngles: [],
      sourceSeeds: [],
    },
    {
      id: 'tendencias-noticias',
      name: 'Modelos de IA y Big Tech',
      description: 'Lanzamientos y guerra de modelos entre OpenAI, Anthropic, Google DeepMind, DeepSeek y NVIDIA.',
      weight: 1.0,
      researchAngles: [],
      sourceSeeds: [],
    },
    {
      id: 'ia-vida-trabajo',
      name: 'IA práctica: trabajo y estudio',
      description: 'Uso concreto de ChatGPT, Codex y agentes en trabajo, archivos reales y estudio vs. modo manual.',
      weight: 1.0,
      researchAngles: [],
      sourceSeeds: [],
    },
    {
      id: 'negocios-errores',
      name: 'Empresas Tech, dinero y fallos',
      description: 'Economía de IA, data centers, costos de APIs y errores públicos de empresas tecnológicas.',
      weight: 1.0,
      researchAngles: [],
      sourceSeeds: [],
    },
    {
      id: 'psicologia-tech',
      name: 'Curiosidades y aprendizaje en IA',
      description: 'Curiosidades de IA y computación, cómo aprenden los modelos y aprendizaje real con tecnología.',
      weight: 1.0,
      researchAngles: [],
      sourceSeeds: [],
    },
  ],
};

function fail(message, statusCode = 409) {
  throw Object.assign(new Error(message), { statusCode });
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function resolveEnv(opts = {}) {
  const cfg = opts.cfg || defaultCfg;
  const libraryRoot = path.resolve(opts.libraryRoot || cfg.libraryRoot || defaultCfg.libraryRoot);
  const editorialRoot = path.resolve(opts.editorialRoot || path.join(libraryRoot, 'editorial'));
  const projectsRoot = path.resolve(opts.projectsRoot || cfg.projectsRoot || defaultCfg.projectsRoot);
  const studioData = path.resolve(opts.studioData || cfg.studioData || defaultCfg.studioData);
  const deliveryDir = path.resolve(opts.deliveryDir || cfg.deliveryDir || defaultCfg.deliveryDir);
  return {
    cfg,
    libraryRoot,
    editorialRoot,
    styleFile: path.join(editorialRoot, 'style-profile.md'),
    voiceSamplesDir: path.join(editorialRoot, 'voice-samples'),
    calibrationDir: path.join(editorialRoot, 'calibration'),
    pillarsFile: path.join(editorialRoot, 'pillars.json'),
    registryFile: path.join(editorialRoot, 'topics-registry.json'),
    episodicLessonsFile: path.join(editorialRoot, 'episodic-lessons.json'),
    projectsRoot,
    studioData,
    deliveryDir,
  };
}

function isProtectedRealEditorialInTest(editorialRoot, opts = {}) {
  if (!process.env.NODE_TEST_CONTEXT || opts.allowRealLibraryWriteInTest) return false;
  const resolved = path.resolve(editorialRoot);
  return resolved === REAL_REPO_EDITORIAL_ROOT || resolved.startsWith(REAL_REPO_EDITORIAL_ROOT + path.sep);
}

function resolveEditorialCoordinationRoot(env) {
  const cfgRoot = path.resolve(env?.cfg?.root || REAL_REPO_ROOT);
  const edRoot = path.resolve(env?.editorialRoot || REAL_REPO_EDITORIAL_ROOT);
  if (edRoot === cfgRoot || edRoot.startsWith(cfgRoot + path.sep)) {
    return cfgRoot;
  }
  return path.dirname(edRoot);
}

function withEditorialFileLockSync(env, lockName, action, opts, fn) {
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    return fn();
  }
  const coordinationRoot = resolveEditorialCoordinationRoot(env);
  const lockPath = path.join(coordinationRoot, '.runtime', `${lockName}.lock`);
  const lockOpts = {
    cfg: env.cfg,
    coordinationRoot,
    action,
    timeoutMs: 5000,
    reentrant: true,
    busyCode: 'EDITORIAL_LOCK_BUSY',
  };
  const maintToken =
    opts?.maintenanceToken ||
    (typeof fileLock.localMaintenanceTokenFor === 'function'
      ? fileLock.localMaintenanceTokenFor(lockPath, lockOpts)
      : null);
  if (maintToken) lockOpts.maintenanceToken = maintToken;
  return fileLock.withFileLockSync(lockPath, lockOpts, fn);
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function atomicWriteText(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmp, String(content ?? ''), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readJsonSafe(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function ensureEditorialFiles(opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) return env;
  withEditorialFileLockSync(env, 'topics-registry', 'editorial.ensure', opts, () => {
    if (!fs.existsSync(env.pillarsFile)) {
      atomicWriteJson(env.pillarsFile, { ...DEFAULT_PILLARS_DOC, updatedAt: new Date().toISOString() });
    }
    if (!fs.existsSync(env.registryFile)) {
      atomicWriteJson(env.registryFile, {
        schemaVersion: 'editorial-topics-registry-1',
        updatedAt: new Date().toISOString(),
        topics: [],
      });
    }
  });
  return env;
}

function activeStyleProfileFile(opts = {}) {
  const {styleFile} = resolveEnv(opts);
  return fs.lstatSync(styleFile, {throwIfNoEntry:false}) ? styleFile : DEFAULT_STYLE_PROFILE;
}

function readProfileText(file) {
  if (!fs.lstatSync(file, {throwIfNoEntry:false})?.isFile()) fail('El perfil de voz debe ser un archivo local.');
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) fail('El perfil de voz está vacío.');
  return text;
}

function readStyleProfile(opts = {}) {
  return readProfileText(activeStyleProfileFile(opts));
}

function upgradeDefaultVoice(opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) return false;
  if (!fs.lstatSync(env.styleFile, {throwIfNoEntry:false})?.isFile()) return false;
  return withEditorialFileLockSync(env, 'style-profile', 'editorial.voice.upgrade', opts, () => {
    // Keep only user overrides in the library. Never touch a project snapshot.
    if (!fs.lstatSync(env.editorialRoot, {throwIfNoEntry:false})?.isDirectory()
        || !fs.lstatSync(env.styleFile, {throwIfNoEntry:false})?.isFile()
        || sha256(fs.readFileSync(env.styleFile)) !== PREVIOUS_DEFAULT_VOICE) return false;
    readProfileText(DEFAULT_STYLE_PROFILE);
    fs.unlinkSync(env.styleFile);
    return true;
  });
}

function saveStyleProfile(markdownText, opts = {}) {
  const text = String(markdownText ?? '').trim();
  if (text.length < 40) fail('El perfil de estilo es demasiado corto (mínimo 40 caracteres).', 400);
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    fail('Seguridad: no se permite sobrescribir library/editorial/ real en pruebas. Usa FABRICA_LIBRARY_ROOT temporal.', 403);
  }
  withEditorialFileLockSync(env, 'style-profile', 'editorial.voice.save', opts, () => {
    atomicWriteText(env.styleFile, text + '\n');
  });
  return { ok: true, file: env.styleFile, bytes: Buffer.byteLength(text + '\n', 'utf8'), sha256: sha256(text + '\n') };
}

function readVoiceSamples(opts = {}) {
  const env = resolveEnv(opts);
  if (!fs.existsSync(env.voiceSamplesDir)) return [];
  const entries = fs.readdirSync(env.voiceSamplesDir, { withFileTypes: true })
    .filter((ent) => ent.isFile() && !ent.name.startsWith('.') && /\.(md|txt)$/i.test(ent.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return entries.map((ent) => {
    const file = path.join(env.voiceSamplesDir, ent.name);
    const content = fs.readFileSync(file, 'utf8').trim();
    return {
      id: ent.name.replace(/\.(md|txt)$/i, ''),
      fileName: ent.name,
      file,
      bytes: Buffer.byteLength(content, 'utf8'),
      content,
    };
  });
}

function readCalibrationPairs(opts = {}) {
  const env = resolveEnv(opts);
  if (!fs.existsSync(env.calibrationDir)) return [];
  const entries = fs.readdirSync(env.calibrationDir, { withFileTypes: true })
    .filter((ent) => ent.isFile() && !ent.name.startsWith('.') && /\.(md|txt)$/i.test(ent.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  return entries.map((ent) => {
    const file = path.join(env.calibrationDir, ent.name);
    const content = fs.readFileSync(file, 'utf8').trim();
    return {
      id: ent.name.replace(/\.(md|txt)$/i, ''),
      fileName: ent.name,
      file,
      bytes: Buffer.byteLength(content, 'utf8'),
      content,
    };
  });
}

function addVoiceSample({ title = '', text = '', notes = '', slug = null } = {}, opts = {}) {
  const cleanTitle = String(title || '').trim();
  const cleanText = String(text || '').trim();
  const cleanNotes = String(notes || '').trim();
  if (!cleanTitle) fail('Falta título para la muestra de voz.', 400);
  if (cleanText.length < 40) fail('El texto de la muestra de voz es demasiado corto (mínimo 40 caracteres).', 400);
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    fail('Seguridad: no se permite sobrescribir library/editorial/ real en pruebas. Usa FABRICA_LIBRARY_ROOT temporal.', 403);
  }
  fs.mkdirSync(env.voiceSamplesDir, { recursive: true });
  const existing = readVoiceSamples(opts);
  const maxNum = existing.reduce((acc, s) => {
    const m = /^(\d+)-/.exec(s.fileName);
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  const nextPrefix = String(maxNum + 1).padStart(3, '0');
  const safeSlug = slugifyTopic(slug || cleanTitle).slice(0, 60);
  const fileName = `${nextPrefix}-${safeSlug}.md`;
  const file = path.join(env.voiceSamplesDir, fileName);
  const metrics = estimateScriptMetrics(cleanText);
  const today = new Date().toISOString().slice(0, 10);
  const lines = [
    `# Muestra ${nextPrefix} — ${cleanTitle}`,
    '',
    `- **Fuente:** Guion original escrito por el autor`,
    `- **Fecha:** ${today}`,
    `- **Duración estimada (\`1.0x\`):** ~${metrics.estimatedMinutes} min (${metrics.wordCount} palabras)`,
  ];
  if (cleanNotes) {
    lines.push(`- **Notas de estilo:** ${cleanNotes}`);
  }
  lines.push('', '---', '', '## Texto original del autor', '', cleanText, '');
  const content = lines.join('\n');
  atomicWriteText(file, content);
  return {
    ok: true,
    id: `${nextPrefix}-${safeSlug}`,
    fileName,
    file,
    wordCount: metrics.wordCount,
    estimatedDurationSec: metrics.estimatedDurationSec,
    totalSamples: existing.length + 1,
  };
}

function readPillars(opts = {}) {
  const env = resolveEnv(opts);
  const parsed = readJsonSafe(env.pillarsFile, null);
  if (parsed && Array.isArray(parsed.pillars) && parsed.pillars.length > 0) return parsed;
  return DEFAULT_PILLARS_DOC;
}

function readRegistry(opts = {}) {
  const env = resolveEnv(opts);
  const parsed = readJsonSafe(env.registryFile, null);
  if (parsed && Array.isArray(parsed.topics)) return parsed;
  return {
    schemaVersion: 'editorial-topics-registry-1',
    updatedAt: null,
    topics: [],
  };
}

function saveRegistry(doc, opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    return { skippedInTest: true, doc };
  }
  return withEditorialFileLockSync(env, 'topics-registry', 'editorial.registry.save', opts, () => {
    const normalized = {
      schemaVersion: 'editorial-topics-registry-1',
      updatedAt: new Date().toISOString(),
      topics: Array.isArray(doc?.topics) ? doc.topics : [],
    };
    atomicWriteJson(env.registryFile, normalized);
    return { skippedInTest: false, doc: normalized };
  });
}

function normalizeSpanishText(raw) {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemLightSpanish(word) {
  if (word.length <= 4) return word;
  if (word.endsWith('ciones')) return word.slice(0, -4);
  if (word.endsWith('cion')) return word.slice(0, -2);
  if (word.endsWith('mente') && word.length > 7) return word.slice(0, -5);
  if (word.endsWith('es') && word.length > 5 && !/[aeiou]es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && word.length > 4 && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function tokenizeSpanish(raw) {
  const norm = normalizeSpanishText(raw);
  if (!norm) return [];
  const out = [];
  for (const tok of norm.split(' ')) {
    if (!tok) continue;
    if (tok.length <= 1 && tok !== 'ia' && tok !== 'ai') continue;
    if (SPANISH_STOPWORDS.has(tok)) continue;
    out.push(stemLightSpanish(tok));
  }
  return out;
}

function toSet(arr) {
  return new Set(arr);
}

function toBigrams(tokens) {
  const set = new Set();
  for (let i = 0; i < tokens.length - 1; i += 1) {
    set.add(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return set;
}

function jaccard(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const item of setA) {
    if (setB.has(item)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function overlapRatio(setA, setB) {
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const item of setA) {
    if (setB.has(item)) inter += 1;
  }
  return inter / Math.min(setA.size, setB.size);
}

const CONCEPT_SYNONYM_CLUSTERS = [
  ['c_entry_career', /\b(junior|juniors|recien\s+graduad|primer\s+empleo|entry\s+level|principiant|practicant|becari|trainee|sin\s+experiencia)\b/gi],
  ['c_hiring_job', /\b(entrevista|entrevistas|contratacion|reclutamiento|vacante|vacantes|empleo|empleos|puesto|despido|mercado\s+laboral|oferta\s+laboral|colapso\s+del\s+primer\s+empleo|perdiendo\s+entrevistas)\b/gi],
  ['c_software_dev', /\b(programador|programadores|desarrollador|desarrolladores|ingeniero\s+de\s+software|software|codigo|programacion|devs?|frontend|backend)\b/gi],
  ['c_ai_coding', /\b(copilot|cursor|codex|claude\s+code|vibe\s+coding|asistente\s+de\s+codigo|generar\s+codigo|usar\s+ia|era\s+de\s+copilot)\b/gi],
  ['c_datacenter_infra', /\b(data\s+centers?|centros?\s+de\s+datos|servidores|hiperescalador|stargate|gpu\s+cluster|infraestructura\s+ia)\b/gi],
  ['c_trades_construction', /\b(electricista|electricistas|obrero|obreros|construccion|plomero|soldador|oficios\s+tecnicos|mano\s+de\s+obra)\b/gi],
  ['c_housing_rent', /\b(alquiler|alquileres|renta|rentas|vivienda|viviendas|inmobiliari|casas\s+rodantes)\b/gi],
  ['c_security_breach', /\b(vulnerabilidad|vulnerabilidades|hackeo|filtracion|seguridad|inyeccion\s+sql|cwe|owasp|brecha\s+de\s+datos)\b/gi],
  ['c_api_cost_billing', /\b(factura|costos?\s+de\s+api|tokens?\s+caros|presupuesto\s+cloud|quemar\s+dinero|tarifa)\b/gi],
];

function extractConceptClusterSet(rawText) {
  const norm = normalizeSpanishText(rawText);
  const hits = new Set();
  if (!norm) return hits;
  for (const [clusterId, regex] of CONCEPT_SYNONYM_CLUSTERS) {
    regex.lastIndex = 0;
    if (regex.test(norm)) hits.add(clusterId);
  }
  return hits;
}

const nativeEmbedVecCache = new Map();
let cachedSemanticEmbedBinary = undefined;

function ensureNativeSemanticEmbedBinary() {
  if (cachedSemanticEmbedBinary !== undefined) return cachedSemanticEmbedBinary;
  if (process.platform !== 'darwin' || process.env.FABRICA_DISABLE_NATIVE_EMBED === '1') {
    cachedSemanticEmbedBinary = null;
    return null;
  }
  const swiftSrc = path.join(REAL_REPO_ROOT, 'apps/studio/scripts/semantic-embed.swift');
  if (!fs.existsSync(swiftSrc)) {
    cachedSemanticEmbedBinary = null;
    return null;
  }
  try {
    const sha12 = sha256(fs.readFileSync(swiftSrc)).slice(0, 12);
    const cacheDir = path.join(REAL_REPO_ROOT, '.runtime/vision');
    const binPath = path.join(cacheDir, `semantic-embed-${sha12}`);
    if (fs.existsSync(binPath)) {
      cachedSemanticEmbedBinary = binPath;
      return binPath;
    }
    fs.mkdirSync(cacheDir, {recursive: true});
    const {spawnSync} = require('node:child_process');
    const tmpBin = `${binPath}.${process.pid}.${Date.now()}.tmp`;
    const comp = spawnSync('xcrun', ['swiftc', '-O', swiftSrc, '-o', tmpBin], {timeout: 45000});
    if (comp.status === 0 && fs.existsSync(tmpBin)) {
      fs.chmodSync(tmpBin, 0o755);
      fs.renameSync(tmpBin, binPath);
      cachedSemanticEmbedBinary = binPath;
      return binPath;
    }
    try {
      fs.rmSync(tmpBin, {force: true});
    } catch {}
  } catch {}
  cachedSemanticEmbedBinary = null;
  return null;
}

function getNativeEmbeddingsBatch(texts = []) {
  const cleanList = texts.map(t => normalizeSpanishText(t));
  const missing = [];
  for (const t of cleanList) {
    if (t && !nativeEmbedVecCache.has(t)) missing.push(t);
  }
  if (missing.length > 0) {
    const bin = ensureNativeSemanticEmbedBinary();
    if (bin) {
      try {
        const {spawnSync} = require('node:child_process');
        const uniqueMissing = [...new Set(missing)];
        const res = spawnSync(bin, [], {
          input: JSON.stringify({texts: uniqueMissing, language: 'es'}),
          encoding: 'utf8',
          timeout: 8000,
        });
        if (res.status === 0 && res.stdout) {
          const parsed = JSON.parse(res.stdout.trim());
          if (parsed?.ok && Array.isArray(parsed.vectors) && parsed.vectors.length === uniqueMissing.length) {
            for (let i = 0; i < uniqueMissing.length; i++) {
              nativeEmbedVecCache.set(uniqueMissing[i], parsed.vectors[i]);
            }
          }
        }
      } catch {}
    }
  }
  return cleanList.map(t => nativeEmbedVecCache.get(t) || null);
}

function cosineDot(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let nA = 0;
  let nB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    nA += vecA[i] * vecA[i];
    nB += vecB[i] * vecB[i];
  }
  if (nA <= 1e-12 || nB <= 1e-12) return 0;
  return Math.max(0, Math.min(1, dot / Math.sqrt(nA * nB)));
}

function computeSemanticSimilarity(textA, textB) {
  const normA = normalizeSpanishText(textA);
  const normB = normalizeSpanishText(textB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const clustersA = extractConceptClusterSet(normA);
  const clustersB = extractConceptClusterSet(normB);
  let clusterScore = 0;
  if (clustersA.size >= 2 && clustersB.size >= 2) {
    let shared = 0;
    for (const c of clustersA) if (clustersB.has(c)) shared += 1;
    if (shared >= 3) {
      clusterScore = Math.max(0.84, overlapRatio(clustersA, clustersB) * 0.92);
    } else if (shared >= 2 && jaccard(clustersA, clustersB) >= 0.66) {
      clusterScore = 0.78;
    }
  }

  let nlCosine = 0;
  const tokA = tokenizeSpanish(normA);
  const tokB = tokenizeSpanish(normB);
  const embedInputA = tokA.length >= 4 ? tokA.join(' ') : normA;
  const embedInputB = tokB.length >= 4 ? tokB.join(' ') : normB;
  const [vecA, vecB] = getNativeEmbeddingsBatch([embedInputA, embedInputB]);
  if (vecA && vecB) {
    nlCosine = cosineDot(vecA, vecB);
  }
  // NLEmbedding Spanish sentence vectors have an isotropic baseline ~0.78-0.88 on 40+ word tech paragraphs;
  // evaluate on stopword-stripped content tokens and require >= 0.88 (or >= 0.91 without concept cluster overlap)
  const effectiveNlFloor = clusterScore > 0 ? 0.85 : 0.885;
  const calibratedNl =
    nlCosine >= 0.92
      ? 0.86 + Math.min(0.14, (nlCosine - 0.92) * 1.75)
      : nlCosine >= effectiveNlFloor
        ? 0.74 + ((nlCosine - effectiveNlFloor) / Math.max(0.01, 0.92 - effectiveNlFloor)) * 0.11
        : 0;
  return Number(Math.min(1, Math.max(clusterScore, calibratedNl)).toFixed(3));
}

function slugifyTopic(raw) {
  const base = normalizeSpanishText(raw).replace(/\s+/g, '-').slice(0, 72).replace(/^-+|-+$/g, '');
  return base || `tema-${crypto.randomUUID().slice(0, 8)}`;
}

function parseListOption(input) {
  if (Array.isArray(input)) {
    return input.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof input === 'string') {
    return input
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function extractCitedSourcesFromResearch(markdownText) {
  const raw = String(markdownText || '');
  const lines = raw.split(/\r?\n/);
  const seen = new Set();
  const citedSources = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const matches = line.match(/https?:\/\/[^\s)>\]"']+/gi);
    if (!matches) continue;
    for (const rawUrl of matches) {
      const cleaned = rawUrl.replace(/[.,;:!?]+$/, '');
      try {
        const parsed = new URL(cleaned);
        if (!['http:', 'https:'].includes(parsed.protocol)) continue;
        const host = (parsed.hostname || '').toLowerCase();
        if (!host || !host.includes('.')) continue;
        if (host === 'example.com' || host === 'www.example.com' || host === 'localhost' || host === '127.0.0.1') continue;
        const key = parsed.href;
        if (seen.has(key)) continue;
        seen.add(key);
        // Extract title/excerpt hint from markdown link text or surrounding line
        const mdLinkRe = new RegExp(`\\[([^\\]]{2,160})\\]\\(${cleaned.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}`, 'i');
        const linkMatch = line.match(mdLinkRe);
        const strippedLine = line
          .replace(rawUrl, '')
          .replace(/^\s*[-*•\d.)]+\s*/, '')
          .replace(/\[\]\(\)/g, '')
          .replace(/[*_`[\]()]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const title = (linkMatch?.[1] || strippedLine.split(/[—–|:]\s+/)[0] || host.replace(/^www\./, '')).slice(0, 140).trim();
        const nextLine = (lines[i + 1] || '').trim();
        const excerptSource =
          strippedLine.length > title.length + 12
            ? strippedLine
            : (nextLine && !/^https?:\/\//i.test(nextLine) && !/^#+\s/.test(nextLine) ? nextLine.replace(/^\s*[-*>]\s*/, '') : strippedLine);
        const excerptHint = excerptSource.replace(/\s+/g, ' ').trim().slice(0, 220);
        const kind =
          /arxiv\.org|doi\.org|nature\.com|science\.org|ieee\.org|acm\.org|biorxiv|medrxiv|pubmed/i.test(host)
            ? 'paper'
            : /x\.com|twitter\.com|bsky\.app|linkedin\.com|reddit\.com/i.test(host)
              ? 'social'
              : /\.gov\b|\.edu\b|sec\.gov|nsa\.gov|nist\.gov|who\.int/i.test(host)
                ? 'official'
                : 'article';
        citedSources.push({
          url: key,
          domain: host.replace(/^www\./, ''),
          title: title || host.replace(/^www\./, ''),
          excerptHint,
          kind,
        });
      } catch {}
    }
  }
  return citedSources;
}

function extractUrlsFromMarkdown(markdownText) {
  return extractCitedSourcesFromResearch(markdownText).map((s) => s.url);
}

function resolveDurationTier(targetMinutes) {
  const mins = Number(targetMinutes);
  if (Number.isFinite(mins) && mins > 0 && mins < 1) return 'pilot_short';
  if (!Number.isFinite(mins) || mins <= 2.5) return 'short_1_2m';
  if (mins <= 5.5) return 'mid_3_5m';
  if (mins <= 10.5) return 'long_6_10m';
  return 'extended_11_20m';
}

function classifyEditorialInput({ inputText = '', fromRadar = false } = {}) {
  const text = String(inputText ?? '').trim();
  if (fromRadar && !text) return { inputKind: 'radar', inputWords: 0 };
  if (!text) return { inputKind: 'radar', inputWords: 0 };
  const words = text.split(/\s+/).filter(Boolean).length;
  const looksStructured =
    /^\s*[-*•]\s+/m.test(text) ||
    /(?:^|\n)\s*(?:fuente|canal|tesis|datos|huecos|[aá]ngulo)\s*:/i.test(text) ||
    /https?:\/\//i.test(text);
  if (words > 80 || looksStructured) {
    return { inputKind: 'dossier', inputWords: words };
  }
  return { inputKind: 'topic', inputWords: words };
}

function extractStructuredInputMeta(rawText = '') {
  const raw = String(rawText ?? '').trim();
  if (!raw) return { isJson: false, title: '', thesis: '' };
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const title = String(
          parsed?.analysis?.videoTitleSummary ||
          parsed?.videoTitleSummary ||
          parsed?.title ||
          parsed?.video?.title ||
          parsed?.snippet?.title ||
          ''
        ).trim();
        const thesis = String(
          parsed?.analysis?.coreThesis ||
          parsed?.coreThesis ||
          parsed?.thesis ||
          parsed?.analysis?.coreTakeawayInPlainSpanish ||
          ''
        ).trim();
        return { isJson: true, title, thesis };
      }
    } catch {}
    const fallbackLine = raw.split(/\r?\n/)[0].replace(/^[#{\s]+/, '').trim();
    return { isJson: true, title: fallbackLine, thesis: '' };
  }
  return { isJson: false, title: raw.split(/\r?\n/)[0].trim(), thesis: '' };
}

// Attribution is structural. The independent reviewer checks meaning and
// coverage against the passages retrieved by the coordinator.
function validateStory(brief, scriptText, creative = false, requireNarrativeBasis = false) {
  if (typeof brief.singlePromise !== 'string' || !brief.singlePromise.trim()) fail('Falta singlePromise.', 400);
  if (typeof brief.presenter !== 'boolean') fail('Falta presenter (booleano).', 400);
  const rows = creative && brief.evidence === undefined ? [] : brief.evidence;
  if (!Array.isArray(rows)) fail('Falta el registro evidence de afirmaciones.', 400);
  const today = new Date().toISOString().slice(0, 10);
  const ids = new Set();
  const evidence = rows.map((item, index) => {
    // Author the minimum in creative. Persist the same evidence shape for every reader.
    const {scriptQuote, source = null, id = creative ? `f${index + 1}` : undefined,
      kind = creative ? 'fact' : undefined, claim = creative ? scriptQuote : undefined} = item || {};
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) {
      fail('Identificador de evidencia inválido o duplicado.', 400);
    }
    ids.add(id);
    if (!['fact', 'interpretation', 'hypothesis', 'metaphor'].includes(kind) ||
        typeof claim !== 'string' || !claim.trim() || typeof scriptQuote !== 'string' ||
        (scriptQuote !== '' && (!scriptQuote.trim() || !scriptText.includes(scriptQuote)))) {
      fail('Afirmación o cita literal del guion inválida en ' + id, 400);
    }
    if (!source && kind !== 'fact') return {id, kind, claim, scriptQuote, source: null};
    const {url, date = creative ? today : undefined, fragment} = source || {};
    const parsed = typeof url === 'string' && URL.canParse(url) ? new URL(url) : null;
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port ||
        typeof fragment !== 'string' || !fragment.trim() || typeof date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date || date > today) {
      fail('La evidencia ' + id + ' requiere URL HTTPS, fragmento textual y fecha de consulta válida.', 400);
    }
    return {id, kind, claim, scriptQuote, source: {url: parsed.href, date, fragment: fragment.trim()}};
  });
  const story = {singlePromise: brief.singlePromise.trim(), presenter: brief.presenter, evidence};
  if (requireNarrativeBasis || brief.narrativeBasis !== undefined) {
    const {opening, payoff, sha256: digest} = brief.narrativeBasis || {};
    const script = scriptText.trim();
    if (typeof opening !== 'string' || !opening.trim() || !script.startsWith(opening)) {
      fail('narrativeBasis.opening debe citar literalmente el inicio del guion.', 400);
    }
    if (typeof payoff !== 'string' || !payoff.trim() || !script.includes(payoff)) {
      fail('narrativeBasis.payoff debe citar un pasaje literal del guion.', 400);
    }
    if (script.includes('\0') || story.singlePromise.includes('\0') ||
        digest !== sha256(script + '\0' + story.singlePromise)) {
      fail('narrativeBasis.sha256 no corresponde al guion y a singlePromise.', 400);
    }
    story.narrativeBasis = {opening, payoff, sha256: digest};
  }
  return story;
}

function researchSources(markdown, evidence = []) {
  const linked = Array.isArray(evidence) ? evidence.map(item => item?.source?.url).filter(Boolean) : [];
  return [...new Set([...extractUrlsFromMarkdown(markdown), ...linked])];
}

function estimateScriptMetrics(scriptText, { targetMinutes = null, storyBeats = [] } = {}) {
  const raw = String(scriptText || '').trim();
  const plain = raw.replace(/\r\n/g, '\n');
  const words = plain ? plain.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const syllableCount = wordCount > 0 ? sceneTiming.countSpanishSyllables(plain) : 0;

  const estimatedWordsSec = wordCount / (WORDS_PER_MINUTE / 60);
  const estimatedSyllablesSec = syllableCount / SYLLABLES_PER_SEC;
  const estimatedDurationSec = wordCount > 0
    ? Number((estimatedWordsSec * 0.5 + estimatedSyllablesSec * 0.5 +
        storyBeats.reduce((total, beat) => total + beat.durationMs, 0) / 1000).toFixed(2))
    : 0;

  const oralWarnings = [];
  if (/https?:\/\//i.test(plain)) {
    oralWarnings.push('El guion contiene una URL cruda; mueve enlaces a research.md.');
  }
  if (/^\s*#{1,6}\s+/m.test(plain)) {
    oralWarnings.push('El guion contiene encabezados Markdown (#); deja únicamente texto hablado.');
  }
  if (/^\s*[-*•]\s+/m.test(plain)) {
    oralWarnings.push('El guion contiene listas con viñetas; redáctalo en prosa hablada continua.');
  }
  if (/\[[^\]]{3,40}\]/.test(plain)) {
    oralWarnings.push('El guion incluye acotaciones entre corchetes; mantén solo lo que Ciro dice en voz alta.');
  }
  let target = null;
  if (targetMinutes !== null && targetMinutes !== undefined && targetMinutes !== '') {
    const mins = Number(targetMinutes);
    if (Number.isFinite(mins) && mins >= MIN_TARGET_MINUTES && mins <= MAX_TARGET_MINUTES) {
      const bounds = computeDurationBounds(mins);
      const withinTarget = estimatedDurationSec >= bounds.minSec && estimatedDurationSec <= bounds.maxSec;
      const deltaSec = Number((estimatedDurationSec - bounds.targetSec).toFixed(2));
      const deltaPct = bounds.targetSec > 0 ? Number(((deltaSec / bounds.targetSec) * 100).toFixed(1)) : 0;
      target = {
        ...bounds,
        withinTarget,
        deltaSec,
        deltaPct,
      };
    }
  }

  return {
    wordCount,
    syllableCount,
    wordsPerMinuteRef: WORDS_PER_MINUTE,
    syllablesPerSecRef: SYLLABLES_PER_SEC,
    estimatedDurationSec,
    estimatedMinutes: Number((estimatedDurationSec / 60).toFixed(2)),
    oralWarnings,
    target,
  };
}

function suggestNextPillar(opts = {}) {
  const pillarsDoc = readPillars(opts);
  const registry = readRegistry(opts);
  const topics = Array.isArray(registry.topics)
    ? [...registry.topics].sort((a, b) => Date.parse(b.deliveredAt || b.createdAt || 0) - Date.parse(a.deliveredAt || a.createdAt || 0))
    : [];
  const lookback = Number(pillarsDoc.rotationPolicy?.lookbackWindow) || 4;
  const recentSlice = topics.slice(0, lookback);
  const latestPillar = topics[0]?.pillar || null;

  const ranked = (pillarsDoc.pillars || []).map((pillar) => {
    const allCount = topics.filter((t) => t.pillar === pillar.id).length;
    const recentCount = recentSlice.filter((t) => t.pillar === pillar.id).length;
    const lastUsedIdx = topics.findIndex((t) => t.pillar === pillar.id);
    const recencyScore = lastUsedIdx === -1 ? 1000 : lastUsedIdx;
    const isLatest = latestPillar === pillar.id;
    const priorityScore = Number(
      (
        (pillar.weight || 1) * 10
        + recencyScore * 3
        - recentCount * 8
        - allCount * 2
        - (isLatest && pillarsDoc.rotationPolicy?.avoidSamePillarConsecutively ? 25 : 0)
      ).toFixed(2),
    );
    return {
      id: pillar.id,
      name: pillar.name,
      description: pillar.description,
      totalVideos: allCount,
      recentVideos: recentCount,
      videosSinceLastUse: lastUsedIdx === -1 ? null : lastUsedIdx,
      cooldownActive: Boolean(isLatest && pillarsDoc.rotationPolicy?.avoidSamePillarConsecutively),
      priorityScore,
      researchAngles: pillar.researchAngles || [],
      sourceSeeds: pillar.sourceSeeds || [],
    };
  });

  ranked.sort((a, b) => b.priorityScore - a.priorityScore || a.totalVideos - b.totalVideos);
  return {
    recommendedPillar: ranked[0] || null,
    latestPillar,
    totalRegisteredVideos: topics.length,
    rankedPillars: ranked,
  };
}

function checkTopicDuplication(candidate = {}, opts = {}) {
  const registry = readRegistry(opts);
  const topics = Array.isArray(registry.topics) ? registry.topics : [];
  const title = String(candidate.title || '').trim();
  const thesis = String(candidate.thesis || '').trim();
  const pillar = String(candidate.pillar || '').trim();
  const keyTerms = parseListOption(candidate.keyTerms ?? candidate.terms);
  const examples = parseListOption(candidate.examplesUsed ?? candidate.examples);
  const excludeProjectId = candidate.excludeProjectId || opts.excludeProjectId || null;
  const excludeTopicId = candidate.excludeTopicId || opts.excludeTopicId || null;

  const candSlug = title ? slugifyTopic(title) : '';
  const candTitleTokens = tokenizeSpanish(title);
  const candTitleSet = toSet(candTitleTokens);
  const candTitleBi = toBigrams(candTitleTokens);

  const candThesisTokens = tokenizeSpanish(`${title} ${thesis}`);
  const candThesisSet = toSet(candThesisTokens);
  const candThesisBi = toBigrams(candThesisTokens);

  const candTermSet = toSet(keyTerms.flatMap((t) => tokenizeSpanish(t)));
  const candExampleSets = examples.map((ex) => ({ raw: ex, tokens: toSet(tokenizeSpanish(ex)) })).filter((e) => e.tokens.size > 0);

  const matches = [];
  const repeatedExamples = [];
  let maxScore = 0;
  let exactOrHardDuplicate = false;

  for (const existing of topics) {
    if (!existing) continue;
    if (excludeProjectId && existing.projectId === excludeProjectId) continue;
    if (excludeTopicId && existing.id === excludeTopicId) continue;

    const exTitleTokens = tokenizeSpanish(existing.title || '');
    const exTitleSet = toSet(exTitleTokens);
    const exTitleBi = toBigrams(exTitleTokens);

    const exThesisTokens = tokenizeSpanish(`${existing.title || ''} ${existing.thesis || ''} ${existing.angle || ''}`);
    const exThesisSet = toSet(exThesisTokens);
    const exThesisBi = toBigrams(exThesisTokens);

    const exTermSet = toSet((existing.keyTerms || []).flatMap((t) => tokenizeSpanish(t)));

    const titleSim = Math.max(
      jaccard(candTitleSet, exTitleSet),
      jaccard(candTitleBi, exTitleBi),
      candTitleSet.size >= 2 && exTitleSet.size >= 2 ? overlapRatio(candTitleSet, exTitleSet) * 0.85 : 0,
    );
    const thesisSim = Math.max(
      jaccard(candThesisSet, exThesisSet),
      jaccard(candThesisBi, exThesisBi),
    );
    const termOverlap = overlapRatio(candTermSet, exTermSet);

    const matchedExamplesHere = [];
    for (const exItem of existing.examplesUsed || []) {
      const exTokens = toSet(tokenizeSpanish(exItem));
      if (!exTokens.size) continue;
      for (const candEx of candExampleSets) {
        const exSim = Math.max(jaccard(candEx.tokens, exTokens), overlapRatio(candEx.tokens, exTokens) * 0.9);
        if (exSim >= 0.45) {
          matchedExamplesHere.push({
            candidateExample: candEx.raw,
            existingExample: exItem,
            fromTopic: existing.title,
            similarity: Number(exSim.toFixed(3)),
          });
        }
      }
      // Also check if candidate title/thesis directly recycles a previous signature example
      if (exTokens.size >= 2 && overlapRatio(candThesisSet, exTokens) >= 0.65) {
        matchedExamplesHere.push({
          candidateExample: title || thesis,
          existingExample: exItem,
          fromTopic: existing.title,
          similarity: Number(overlapRatio(candThesisSet, exTokens).toFixed(3)),
        });
      }
    }
    for (const me of matchedExamplesHere) repeatedExamples.push(me);

    const semanticSim = computeSemanticSimilarity(
      `${title} ${thesis}`,
      `${existing.title || ''} ${existing.thesis || ''} ${existing.angle || ''}`,
    );
    const slugMatch = Boolean(candSlug && existing.slug && candSlug === existing.slug);
    const lexicalScore = Number(
      Math.min(
        1,
        Math.max(
          slugMatch ? 1 : 0,
          titleSim,
          thesisSim,
          titleSim * 0.55 + thesisSim * 0.45,
          thesisSim * 0.5 + termOverlap * 0.35 + titleSim * 0.15,
        ),
      ).toFixed(3),
    );
    const lexicalMax = Math.max(titleSim, thesisSim, termOverlap);
    const semanticContribution =
      semanticSim >= 0.85
        ? semanticSim * 0.78
        : semanticSim >= 0.78 && lexicalMax >= 0.15
          ? semanticSim * 0.58
          : 0;
    const combinedScore = Number(
      Math.min(1, Math.max(lexicalScore, semanticContribution)).toFixed(3),
    );

    if (combinedScore > maxScore) maxScore = combinedScore;
    if (slugMatch || titleSim >= 0.7 || thesisSim >= 0.52 || semanticSim >= 0.85 || lexicalScore >= 0.52) {
      exactOrHardDuplicate = true;
    }

    if (
      combinedScore >= 0.24 ||
      semanticSim >= 0.78 ||
      (semanticSim >= 0.72 && lexicalMax >= 0.15) ||
      termOverlap >= 0.5 ||
      matchedExamplesHere.length > 0
    ) {
      matches.push({
        topicId: existing.id,
        title: existing.title,
        pillar: existing.pillar,
        status: existing.status,
        thesis: existing.thesis,
        score: combinedScore,
        titleSim: Number(titleSim.toFixed(3)),
        thesisSim: Number(thesisSim.toFixed(3)),
        semanticSim,
        termOverlap: Number(termOverlap.toFixed(3)),
        matchedExamplesCount: matchedExamplesHere.length,
      });
    }
  }

  matches.sort((a, b) => b.score - a.score);

  const pillarStatus = suggestNextPillar(opts);
  const pillarCooldownWarning = Boolean(
    pillar && pillarStatus.latestPillar && pillarStatus.latestPillar === pillar,
  );

  let verdict = 'clear';
  let recommendation = 'Sin coincidencias en el historial.';
  if (exactOrHardDuplicate) {
    verdict = 'duplicate_blocked';
    recommendation = `Tema demasiado parecido a "${matches[0]?.title || 'un video previo'}". En la selección automática considera otra propuesta.`;
  } else if (matches.length > 0 || repeatedExamples.length > 0) {
    verdict = 'overlap_warning';
    recommendation = repeatedExamples.length > 0
      ? `Hay solapamiento parcial o ejemplos reciclados de "${matches[0]?.title || repeatedExamples[0].fromTopic}". Considera otras posibilidades.`
      : `Existe afinidad parcial con "${matches[0].title}". Considera otras posibilidades.`;
  }

  return {
    ok: verdict !== 'duplicate_blocked',
    verdict,
    score: maxScore,
    matches,
    repeatedExamples,
    pillarCooldownWarning,
    recommendedPillar: pillarStatus.recommendedPillar?.id || null,
    recommendation,
  };
}

function projectResearchDir(projectId, opts = {}) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(String(projectId || ''))) {
    fail('Identificador de proyecto inválido.', 400);
  }
  const env = resolveEnv(opts);
  return path.join(env.projectsRoot, projectId, '00-guion');
}

// Radar chooses the subject only when the user has not supplied one.
function autonomousRadar(request) {
  return request?.mode === 'radar' && !request.topic?.trim() && !request.inputFile && !request.videoId;
}

// A caller cannot lower a project's review policy through CLI flags or an HTTP payload.
// Projects created before delivery modes retain their existing publication policy.
function workflowRequest(projectId, opts = {}) {
  const project = path.dirname(projectResearchDir(projectId, opts));
  const file = path.join(project, 'work/workflow-request.json');
  if (!fs.existsSync(file)) return null;
  if (fs.realpathSync(file) !== path.join(fs.realpathSync(project), 'work/workflow-request.json')) {
    fail('La solicitud del flujo no puede ser un enlace.', 409);
  }
  const request = readJsonSafe(file);
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      !['creative', 'publication', undefined].includes(request.delivery)) {
    fail('Solicitud de producción inválida.', 409);
  }
  return request;
}

// A partial snapshot must never switch an episode back to the live library.
function checkEditorialSnapshot(file, expected) {
  if (!fs.lstatSync(file, {throwIfNoEntry:false})?.isFile()) {
    fail(`Falta la copia local de ${path.basename(file)}.`);
  }
  const bytes = fs.readFileSync(file);
  if (!bytes.toString('utf8').trim() || sha256(bytes) !== expected) {
    fail(`La copia de ${path.basename(file)} está vacía o no coincide con la huella del proyecto.`);
  }
}

function narrativeProfile(projectId, opts = {}) {
  const project = path.dirname(projectResearchDir(projectId, opts));
  const work = path.join(project, 'work');
  const pin = path.join(work, 'direction-profile.json');
  const pinStat = fs.lstatSync(pin, {throwIfNoEntry:false});
  if (fs.lstatSync(work, {throwIfNoEntry:false})?.isSymbolicLink() || (pinStat && !pinStat.isFile())) {
    fail('El perfil de dirección no puede ser un enlace.', 409);
  }
  const settings = pinStat ? readJsonSafe(pin) : {};
  if (settings?.pendingAuthorship !== undefined) {
    fail('Reanuda el proyecto para terminar de fijar el perfil de autoría.');
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.narrative !== undefined && settings.narrative !== true) ||
      (settings.naturalDuration !== undefined && typeof settings.naturalDuration !== 'boolean') ||
      (settings.audiovisual !== undefined && typeof settings.audiovisual !== 'boolean') ||
      (settings.narrativeVersion !== undefined && (settings.narrativeVersion !== 2 || !settings.audiovisual)) ||
      ((settings.naturalDuration || settings.audiovisual) && !settings.narrative)) {
    fail('Perfil de dirección inválido.', 409);
  }
  const guideFile = path.join(work, 'narrative.md');
  const voiceFile = path.join(work, 'voice-profile.md');
  const {narrativeGuideSha256, voiceProfileSha256, narrativeVersion} = settings;
  // Bind the copies to the draft even between promotion and its first publication seal.
  const draft = readJsonSafe(path.join(project, '00-guion/meta.json'));
  if ((draft?.voiceProfileSha256 !== undefined || draft?.narrativeGuideSha256 !== undefined) &&
      (voiceProfileSha256 !== draft.voiceProfileSha256 || narrativeGuideSha256 !== draft.narrativeGuideSha256 ||
       narrativeVersion !== draft.narrativeVersion)) {
    fail('El perfil de autoría no coincide con el borrador guardado.');
  }
  const pinned = narrativeGuideSha256 !== undefined || voiceProfileSha256 !== undefined ||
    [guideFile, voiceFile].some(file => fs.lstatSync(file, {throwIfNoEntry:false}));
  if (narrativeVersion === 2 && !pinned) fail('Falta el perfil de autoría del proyecto.', 409);
  if (!settings.narrative) {
    const request = workflowRequest(projectId, opts);
    if (pinned || (request?.mode && request.mode !== 'manual_script' && !request.testPresenter && !request.reuseVoice &&
        !fs.existsSync(path.join(project, '00-guion/manual-script.txt')))) {
      fail('Falta la guía narrativa para la escritura del guion.', 409);
    }
    return null;
  }
  const file = pinned ? guideFile : path.join(__dirname, '../production/narrative-legacy.md');
  if (pinned) {
    checkEditorialSnapshot(file, narrativeGuideSha256);
    checkEditorialSnapshot(voiceFile, voiceProfileSha256);
  } else if (!fs.lstatSync(file, {throwIfNoEntry:false})?.isFile() || !fs.readFileSync(file, 'utf8').trim()) {
    fail('La guía narrativa no está disponible o está vacía.', 409);
  }
  return {
    file,
    ...(pinned && {voiceFile, narrativeGuideSha256, voiceProfileSha256}),
    ...(narrativeVersion && {narrativeVersion}),
    naturalDuration: settings.naturalDuration === true,
    ...(settings.audiovisual && {audiovisual: true}),
  };
}

function readProjectResearch(projectId, { currentScriptText = null, cfg = null, libraryRoot = null, projectsRoot = null, studioData = null } = {}) {
  const opts = { ...(cfg ? { cfg } : {}), ...(libraryRoot ? { libraryRoot } : {}), ...(projectsRoot ? { projectsRoot } : {}), ...(studioData ? { studioData } : {}) };
  const dir = projectResearchDir(projectId, opts);
  const briefFile = path.join(dir, 'brief.json');
  const researchFile = path.join(dir, 'research.md');
  const scriptFile = path.join(dir, 'script-draft.md');
  const metaFile = path.join(dir, 'meta.json');

  const hasArtifacts = fs.existsSync(metaFile) || fs.existsSync(briefFile) || fs.existsSync(scriptFile);
  const cleanCurrentScript = String(currentScriptText || '').trim();

  if (!hasArtifacts) {
    return {
      present: false,
      status: cleanCurrentScript ? 'skipped' : 'pending',
      mode: cleanCurrentScript ? 'manual' : null,
      title: null,
      pillar: null,
      thesis: null,
      angle: null,
      targetMinutes: null,
      estimatedDurationSec: null,
      wordCount: cleanCurrentScript ? cleanCurrentScript.split(/\s+/).filter(Boolean).length : 0,
      sourcesCount: 0,
      sources: [],
      keyTerms: [],
      examplesUsed: [],
      dedupVerdict: null,
      promotedAt: null,
      registryTopicId: null,
      brief: null,
      researchMarkdown: '',
      scriptDraft: '',
      metrics: null,
    };
  }

  const brief = readJsonSafe(briefFile, {});
  const meta = readJsonSafe(metaFile, {});
  const researchMarkdown = fs.existsSync(researchFile) ? fs.readFileSync(researchFile, 'utf8') : '';
  const scriptDraft = fs.existsSync(scriptFile) ? fs.readFileSync(scriptFile, 'utf8') : '';
  const sources = researchSources(researchMarkdown, brief.evidence);
  const targetMinutes = narrativeProfile(projectId, opts)?.naturalDuration ? null : brief?.targetMinutes ?? null;
  const metrics = estimateScriptMetrics(scriptDraft, { targetMinutes, storyBeats: brief?.storyBeats });
  const draftSha = scriptDraft.trim() ? sha256(scriptDraft.trim()) : null;
  const currentSha = cleanCurrentScript ? sha256(cleanCurrentScript) : null;

  let status = 'drafting';
  if (meta?.promotedAt && meta?.promotedScriptSha256) {
    if (!currentSha) {
      status = 'drafting';
    } else if (currentSha === meta.promotedScriptSha256 && draftSha === meta.promotedScriptSha256) {
      status = 'ready';
    } else if (draftSha !== meta.promotedScriptSha256) {
      status = 'drafting';
    } else {
      status = 'stale';
    }
  } else if (currentSha && draftSha && currentSha === draftSha) {
    status = 'ready';
  }

  return {
    present: true,
    status,
    mode: brief?.mode || meta?.mode || 'autonomous',
    title: brief?.title || meta?.title || null,
    pillar: brief?.pillar || null,
    thesis: brief?.thesis || brief?.singlePromise || null,
    angle: brief?.angle || null,
    differentiationNote: brief?.differentiationNote || null,
    targetMinutes,
    estimatedDurationSec: metrics.estimatedDurationSec,
    wordCount: metrics.wordCount,
    sourcesCount: sources.length,
    sources,
    keyTerms: Array.isArray(brief?.keyTerms) ? brief.keyTerms : [],
    examplesUsed: Array.isArray(brief?.examplesUsed) ? brief.examplesUsed : [],
    dedupVerdict: meta?.dedup?.verdict || null,
    promotedAt: meta?.promotedAt || null,
    registryTopicId: meta?.registryTopicId || null,
    updatedAt: meta?.updatedAt || null,
    brief,
    researchMarkdown,
    scriptDraft,
    metrics,
  };
}

function readStudioProjectsIndex(env) {
  const file = path.join(env.studioData, 'projects.json');
  const list = readJsonSafe(file, []);
  return { file, list: Array.isArray(list) ? list : [] };
}

function upsertTopicInRegistry(topicEntry, opts = {}) {
  const env = ensureEditorialFiles(opts);
  return withEditorialFileLockSync(env, 'topics-registry', 'editorial.registry.upsert', opts, () => {
    const registry = readRegistry(opts);
    const topics = Array.isArray(registry.topics) ? [...registry.topics] : [];
    const idx = topicEntry.projectId
      ? findTopicMatchIndex(topics, topicEntry.projectId, topicEntry.title)
      : topics.findIndex(t => (topicEntry.id && t.id === topicEntry.id) || (topicEntry.slug && t.slug === topicEntry.slug));
    if (idx >= 0) {
      const prev = topics[idx];
      topics[idx] = {
        ...prev,
        ...topicEntry,
        id: prev.id || topicEntry.id,
        createdAt: prev.createdAt || topicEntry.createdAt || new Date().toISOString(),
        deliveredAt: topicEntry.deliveredAt ?? prev.deliveredAt ?? null,
        status: prev.status === 'delivered' && topicEntry.status === 'in_production' ? prev.status : (topicEntry.status || prev.status),
      };
      saveRegistry({ ...registry, topics }, opts);
      return topics[idx];
    }
    const inserted = {
      ...topicEntry,
      id: topicEntry.id || `topic_${topicEntry.slug || slugifyTopic(topicEntry.title)}`,
      createdAt: topicEntry.createdAt || new Date().toISOString(),
      deliveredAt: topicEntry.deliveredAt || null,
    };
    topics.push(inserted);
    saveRegistry({ ...registry, topics }, opts);
    return inserted;
  });
}

function promoteProjectResearchToVoice(projectId, opts = {}) {
  const env = resolveEnv(opts);
  const review = require('./stage-audits.cjs').assertStageAuditGate({projectId, stage: 'research', purpose: 'voice', cfg: env.cfg});
  if (!review.applicable) fail('Falta el guion revisado para preparar la voz.', 409);
  const dir = projectResearchDir(projectId, opts);
  const scriptFile = path.join(dir, 'script-draft.md');
  const metaFile = path.join(dir, 'meta.json');
  if (!fs.existsSync(scriptFile)) {
    fail('No existe borrador de guion en Etapa 0 (00-guion/script-draft.md).', 404);
  }
  const cleanScript = fs.readFileSync(scriptFile, 'utf8').trim();
  if (!cleanScript) fail('El borrador de guion de Etapa 0 está vacío.', 400);

  const nowIso = new Date().toISOString();
  const prevMeta = readJsonSafe(metaFile, {});
  const savedBrief = readJsonSafe(path.join(dir, 'brief.json'), {});
  const projectsIndexFile = path.join(env.studioData, 'projects.json');
  const { syncedTitle } = fileLock.withFileLockSync(
    `${projectsIndexFile}.lock`,
    { action: 'editorial.promote', timeoutMs: 3000, busyCode: 'PROJECTS_INDEX_BUSY', coordinationRoot: env.studioData },
    () => {
      const { list } = readStudioProjectsIndex(env);
      const idx = list.findIndex((p) => p && p.id === projectId);
      if (idx < 0) fail(`Producción no encontrada en projects.json: ${projectId}`, 404);
      const nextTitle = list[idx].workflowKey ? '' : String(prevMeta?.title || savedBrief?.title || '').trim();
      list[idx] = {
        ...list[idx],
        ...(nextTitle ? { name: nextTitle.slice(0, 120) } : {}),
        scriptText: cleanScript,
        updatedAt: nowIso,
      };
      atomicWriteJson(projectsIndexFile, list);
      return { syncedTitle: nextTitle };
    },
  );

  const projManifestFile = path.join(env.projectsRoot, projectId, 'manifest.json');
  if (syncedTitle && fs.existsSync(projManifestFile)) {
    try {
      const manifestLockPath = `${projManifestFile}.lock`;
      const manifestLockOpts = {
        cfg: env.cfg,
        coordinationRoot: env.projectsRoot,
        action: 'editorial.promote.manifest',
        timeoutMs: 3000,
        reentrant: true,
      };
      const maintToken =
        opts?.maintenanceToken ||
        (typeof fileLock.localMaintenanceTokenFor === 'function'
          ? fileLock.localMaintenanceTokenFor(manifestLockPath, manifestLockOpts)
          : null);
      if (maintToken) manifestLockOpts.maintenanceToken = maintToken;
      fileLock.withFileLockSync(manifestLockPath, manifestLockOpts, () => {
        if (!fs.existsSync(projManifestFile)) return;
        const curManifest = JSON.parse(fs.readFileSync(projManifestFile, 'utf8'));
        if (curManifest && typeof curManifest === 'object') {
          atomicWriteJson(projManifestFile, {
            ...curManifest,
            name: syncedTitle.slice(0, 120),
          });
        }
      });
    } catch {}
  }

  const promotedSha = sha256(cleanScript);
  atomicWriteJson(metaFile, {
    ...prevMeta,
    promotedAt: nowIso,
    promotedScriptSha256: promotedSha,
    updatedAt: nowIso,
  });

  const research = readProjectResearch(projectId, { ...opts, currentScriptText: cleanScript });
  return {
    ok: true,
    projectId,
    promotedAt: nowIso,
    wordCount: research.wordCount,
    estimatedDurationSec: research.estimatedDurationSec,
    research,
  };
}

function validateResearchScript(scriptText, targetMinutes, allowDurationDrift = false, storyBeats) {
  const metrics = estimateScriptMetrics(scriptText, { targetMinutes, storyBeats });
  if (!allowDurationDrift && metrics.target && !metrics.target.withinTarget) {
    fail(
      `El guion estimado dura ${metrics.estimatedDurationSec}s (${metrics.wordCount} pal.), fuera de la banda objetivo para ${targetMinutes} min (${metrics.target.minSec}s–${metrics.target.maxSec}s / ~${metrics.target.targetWords} pal.). Ajusta la extensión antes de guardar.`,
      400,
    );
  }
  return metrics;
}

function researchDraftMetrics(metrics, targetMinutes) {
  return {
    wordCount: metrics.wordCount,
    syllableCount: metrics.syllableCount,
    estimatedDurationSec: metrics.estimatedDurationSec,
    durationTier: resolveDurationTier(targetMinutes),
  };
}

// Resolve anchors once against the literal script. All consumers use the same word boundary.
function storyMoments(beats, script) {
  if (!Array.isArray(beats)) fail('storyBeats debe ser una lista.', 400);
  const words = script.trim().split(/\s+/u);
  const anchors = new Set(), ids = new Set();
  return beats.map(beat => {
    const {id, purpose, after, durationMs, sound, source, subtitles} = beat || {};
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || ids.has(id) ||
        typeof purpose !== 'string' || !purpose.trim() || typeof after !== 'string' || !after.trim() ||
        !Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > MAX_TARGET_MINUTES * 60000 ||
        !(durationMs ? ['dialogue','music','ambience','sfx','silence'].includes(sound) : sound === 'voice'))
      fail('Momento audiovisual inválido o id repetido en storyBeats: ' + id, 400);
    ids.add(id);
    let afterWord = after === 'START' ? 0 : words.length;
    if (!['START','END'].includes(after)) {
      const phrase = after.trim().split(/\s+/u);
      const matches = words.flatMap((_, i) => phrase.every((word, j) => words[i+j] === word) ? [i+phrase.length] : []);
      if (matches.length !== 1) fail('Usa una frase literal única en after para ' + id, 400);
      afterWord = matches[0];
    }
    if (durationMs && anchors.has(afterWord)) fail('Combina las pausas en la misma ancla de ' + id, 400);
    if (durationMs) anchors.add(afterWord);
    const row = {id, purpose:purpose.trim(), after, afterWord, durationMs, sound};
    if (source) {
      const {file,url,sha256,durationMs:total,startMs,endMs} = source;
      if (typeof file !== 'string' || !/^assets\/[\w-]+\.(mp4|webm|jpg|jpeg|png|webp)$/.test(file) ||
          !/^https:\/\/[^\s]+$/u.test(url) || !/^[a-f0-9]{64}$/.test(sha256))
        fail('Falta una fuente audiovisual sellada en ' + id, 400);
      row.source = {file, url, sha256};
      if (/\.(mp4|webm)$/.test(file)) {
        if (![total,startMs,endMs].every(Number.isSafeInteger) || startMs < 0 || startMs >= endMs || endMs > total)
          fail('Intervalo de fuente inválido en ' + id, 400);
        Object.assign(row.source,{durationMs:total,startMs,endMs});
      }
    }
    if (sound === 'dialogue') {
      const length = row.source?.endMs - row.source?.startMs;
      if (!(length > 0 && length <= durationMs) || !Array.isArray(subtitles) || !subtitles.length)
        fail('El diálogo necesita una reserva suficiente y subtítulos en ' + id, 400);
      let previous = 0;
      row.subtitles = subtitles.map(cue => {
        const {startMs,endMs,text} = cue || {};
        if (![startMs,endMs].every(Number.isSafeInteger) || startMs < previous || endMs - startMs < 34 ||
            endMs > length || typeof text !== 'string' || !text.trim())
          fail('Subtítulo fuera del recorte o superpuesto en ' + id, 400);
        previous = endMs;
        return {startMs,endMs,text:text.trim()};
      });
    }
    return row;
  }).sort((a,b) => a.afterWord - b.afterWord);
}

// Validate word boundaries only after resolving the author's literal anchors.
// These three labels describe a passage. They never add silence to the voice.
function validateNarrativeMode(mode, story) {
  if (mode === 'other') return;
  if (mode !== 'explanation') fail('narrativeMode debe ser explanation u other.', 400);
  if (!story.openingVisual) fail('Falta openingVisual para comprender la primera acción.', 400);
  const markers = new Map((story.storyBeats || []).map(beat => [beat.id, beat]));
  for (const id of ['bridge', 'cause', 'effect']) {
    if (markers.get(id)?.durationMs !== 0)
      fail('Incluye en storyBeats el id ' + id + ' con durationMs 0 y sound voice.', 400);
  }
  if (!markers.get('bridge').afterWord)
    fail('bridge debe marcar el fin de la primera conexión con la voz.', 400);
  if (markers.get('cause').afterWord >= markers.get('effect').afterWord)
    fail('El comienzo de la demostración (cause) debe preceder a su consecuencia (effect).', 400);
}

function saveProjectResearch(
  projectId,
  {
    brief = {},
    researchMarkdown = '',
    scriptText = '',
    allowOverlap = false,
    allowDurationDrift = false,
  } = {},
  opts = {},
) {
  const request = workflowRequest(projectId, opts);
  const creative = request?.delivery === 'creative';
  const env = creative ? resolveEnv(opts) : ensureEditorialFiles(opts);
  const telemetry = telemetryModule.createTelemetry({ cfg: env.cfg, projectsRoot: env.projectsRoot, studioData: env.studioData });
  const stepHandle = telemetry.isValidProjectId(projectId)
    ? telemetry.beginProjectStep(projectId, {
        stage: 'research',
        stepKey: 'research.save',
        label: 'Guardando investigación y guion (Etapa 0)',
        detail: String(brief?.title || '').slice(0, 60),
      })
    : null;

  try {
    const { list } = readStudioProjectsIndex(env);
    const project = list.find((p) => p && p.id === projectId);
    if (!project) fail(`Producción no encontrada: ${projectId}`, 404);

    if (request) {
      brief = {
        ...brief,
        targetMinutes: request.minutes ?? brief.targetMinutes,
        presenter: request.presenter ?? brief.presenter ?? false,
        mode: autonomousRadar(request) ? 'autonomous' : 'directed',
      };
    }
    const mode = brief.mode === 'directed' ? 'directed' : 'autonomous';
    // A generic project name is not a unique editorial title when promoting a cut.
    const title = String(brief?.title || (creative && brief.singlePromise) || project.name || '').trim();
    const pillar = String(brief.pillar || '').trim() || null;
    const angle = String(brief?.angle || '').trim();
    const targetMinutes = Number(brief?.targetMinutes);
    const keyTerms = parseListOption(brief?.keyTerms ?? brief?.terms);
    const examplesUsed = parseListOption(brief?.examplesUsed ?? brief?.examples);
    const differentiationNote = String(brief?.differentiationNote || '').trim();
    const dir = projectResearchDir(projectId, opts);
    const original = path.join(dir, 'manual-script.txt');
    const manualScript = fs.existsSync(original);
    if (manualScript && fs.readFileSync(original, 'utf8') !== scriptText) {
      fail('El guion manual debe coincidir literalmente con el original.', 409);
    }

    if (!title) fail('brief.title es obligatorio en Etapa 0.', 400);
    if (!creative && pillar) {
      const validPillarIds = new Set((readPillars(opts).pillars || []).map((p) => p.id));
      if (!validPillarIds.has(pillar)) {
        fail(`brief.pillar inválido ("${pillar}"). Pilares válidos: ${[...validPillarIds].join(', ')}.`, 400);
      }
    }
    const importedVoice = manualScript && request?.reuseVoice;
    if (!Number.isFinite(targetMinutes) || targetMinutes <= 0 ||
        (!importedVoice && targetMinutes < MIN_TARGET_MINUTES) || targetMinutes > MAX_TARGET_MINUTES) {
      fail(`brief.targetMinutes debe estar entre ${MIN_TARGET_MINUTES} y ${MAX_TARGET_MINUTES} minutos.`, 400);
    }

    const cleanResearch = String(researchMarkdown || '').trim();
    const cleanScript = String(scriptText || '').trim();
    if (!creative && !cleanResearch) fail('research.md no puede estar vacío en Etapa 0.', 400);
    if (!cleanScript) fail('El borrador de guion (script-draft.md) no puede estar vacío.', 400);

    const script = manualScript ? scriptText : cleanScript + '\n';
    const profile = !manualScript && narrativeProfile(projectId, opts);
    let story;
    try {
      story = validateStory(brief, script, creative, Boolean(profile));
      // This note belongs to the staging of this script, never to the spoken text or the evidence.
      if (profile && typeof brief.openingVisual === 'string' && brief.openingVisual.trim()) {
        story.openingVisual = brief.openingVisual.trim();
      }
      if (profile?.audiovisual && brief.storyBeats !== undefined)
        story.storyBeats = storyMoments(brief.storyBeats, script);
      if (profile?.narrativeVersion === 2) {
        validateNarrativeMode(brief.narrativeMode, story);
        story.narrativeMode = brief.narrativeMode;
      }
    } catch (error) {
      // Only malformed author metadata can be repaired without changing the spoken words.
      if (creative && !manualScript && error.statusCode === 400) error.code = 'CREATIVE_METADATA_INVALID';
      throw error;
    }
    const thesis = profile ? story.singlePromise : String(brief.thesis || story.singlePromise).trim();
    const sources = researchSources(cleanResearch, story.evidence);
    const metrics = manualScript || creative
      ? estimateScriptMetrics(script, {targetMinutes,storyBeats:story.storyBeats})
      : validateResearchScript(cleanScript, targetMinutes, allowDurationDrift, story.storyBeats);
    if (!manualScript && !creative && metrics.oralWarnings.length > 0) {
      fail('Higiene oral fallida en script-draft.md. ' + metrics.oralWarnings.join(' '), 400);
    }

    const dedup = creative || manualScript || mode === 'directed' ? null : checkTopicDuplication(
      {
        title,
        thesis,
        pillar,
        keyTerms,
        examplesUsed,
        excludeProjectId: projectId,
      },
      opts,
    );
    if (dedup?.verdict === 'duplicate_blocked' || (dedup?.verdict === 'overlap_warning' && !allowOverlap)) {
      fail(dedup.recommendation, 409);
    }

    fs.mkdirSync(dir, { recursive: true });

    const nowIso = new Date().toISOString();
    const normalizedBrief = {
      schemaVersion: 'editorial-brief-3',
      ...story,
      manualScript,
      mode,
      title,
      targetMinutes,
      ...(!creative && {
        requestedTopic: brief?.requestedTopic ? String(brief.requestedTopic).trim() : null,
        pillar, thesis, angle: angle || null, differentiationNote: differentiationNote || null,
        keyTerms, examplesUsed, citedSources: extractCitedSourcesFromResearch(cleanResearch),
      }),
      updatedAt: nowIso,
    };

    const topicSlug = slugifyTopic(title);
    const defaultTopicId = `topic_${projectId}`;
    const prevMeta = readJsonSafe(path.join(dir, 'meta.json'), {});
    const meta = {
      schemaVersion: 'editorial-stage0-meta-1',
      projectId,
      title,
      mode,
      registryTopicId: creative ? null : prevMeta?.registryTopicId || defaultTopicId,
      sourcesCount: sources.length,
      dedup: dedup && {
        verdict: dedup.verdict,
        score: dedup.score,
        checkedAt: nowIso,
      },
      metrics: researchDraftMetrics(metrics, targetMinutes),
      promotedAt: prevMeta?.promotedAt || null,
      promotedScriptSha256: prevMeta?.promotedScriptSha256 || null,
      updatedAt: nowIso,
    };

    // Persist 00-guion/* locally BEFORE mutating global topics-registry.json
    const briefText = JSON.stringify(normalizedBrief, null, 2) + '\n';
    if (creative) {
      meta.creativeScriptSha256 = sha256(script);
      meta.creativeBriefSha256 = sha256(briefText);
      if (!manualScript) meta.creativeAuthorId = brief.creativeAuthorId;
    }
    if (profile?.voiceFile) {
      meta.narrativeGuideSha256 = profile.narrativeGuideSha256;
      meta.voiceProfileSha256 = profile.voiceProfileSha256;
      if (profile.narrativeVersion) meta.narrativeVersion = profile.narrativeVersion;
    }
    atomicWriteText(path.join(dir, 'brief.json'), briefText);
    if (cleanResearch) atomicWriteText(path.join(dir, 'research.md'), cleanResearch + '\n');
    atomicWriteText(path.join(dir, 'script-draft.md'), script);
    atomicWriteJson(path.join(dir, 'meta.json'), meta);

    const registeredTopic = creative ? null : upsertTopicInRegistry(
      {
        id: defaultTopicId,
        slug: topicSlug,
        title,
        pillar,
        thesis,
        angle: angle || null,
        keyTerms,
        examplesUsed,
        mode,
        targetMinutes,
        actualDurationSec: null,
        wordCount: metrics.wordCount,
        status: 'in_production',
        projectId,
        sources,
        createdAt: project.createdAt || nowIso,
      },
      opts,
    );

    if (registeredTopic?.id && registeredTopic.id !== meta.registryTopicId) {
      meta.registryTopicId = registeredTopic.id;
      atomicWriteJson(path.join(dir, 'meta.json'), meta);
    }

    if (stepHandle) {
      telemetry.endProjectStep(stepHandle, {
        status: 'ok',
        detail: `${pillar ? pillar + ' · ' : ''}${metrics.wordCount} pal (~${metrics.estimatedDurationSec}s) · ${sources.length} fuentes`,
      });
    }

    const research = readProjectResearch(projectId, { ...opts, currentScriptText: project.scriptText || '' });

    return {
      ok: true,
      projectId,
      promoted: false,
      registryTopic: registeredTopic,
      dedup,
      metrics,
      research,
    };
  } catch (err) {
    if (stepHandle) {
      telemetry.endProjectStep(stepHandle, { status: 'failed', detail: err.message });
    }
    throw err;
  }
}

function updateProjectResearchDraft(projectId, { scriptText = null, researchMarkdown = null } = {}, opts = {}) {
  const env = resolveEnv(opts);
  const { list } = readStudioProjectsIndex(env);
  const project = list.find((p) => p && p.id === projectId);
  if (!project) fail(`Producción no encontrada: ${projectId}`, 404);

  const dir = projectResearchDir(projectId, opts);
  const metaFile = path.join(dir, 'meta.json');
  const scriptFile = path.join(dir, 'script-draft.md');
  const researchFile = path.join(dir, 'research.md');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const nowIso = new Date().toISOString();
  if (typeof scriptText === 'string') {
    if (fs.existsSync(path.join(dir, 'manual-script.txt'))) fail('El guion manual está protegido.', 409);
    atomicWriteText(scriptFile, scriptText.trim() + '\n');
  }
  if (typeof researchMarkdown === 'string') {
    atomicWriteText(researchFile, researchMarkdown.trim() + '\n');
  }
  const prevMeta = readJsonSafe(metaFile, { schemaVersion: 'editorial-stage0-meta-1', projectId });
  const currentDraft = fs.existsSync(scriptFile) ? fs.readFileSync(scriptFile, 'utf8') : '';
  const brief = readJsonSafe(path.join(dir, 'brief.json'), {});
  const rawTargetMinutes = Number(brief?.targetMinutes);
  const targetMinutes = Number.isFinite(rawTargetMinutes) && rawTargetMinutes > 0 ? rawTargetMinutes : null;
  const metrics = estimateScriptMetrics(currentDraft, { targetMinutes, storyBeats: brief.storyBeats });
  const effectiveMinutes = targetMinutes || 2;
  const computedDraftMetrics = researchDraftMetrics(metrics, effectiveMinutes);
  if (!targetMinutes && prevMeta?.metrics?.durationTier) {
    computedDraftMetrics.durationTier = prevMeta.metrics.durationTier;
  }
  atomicWriteJson(metaFile, {
    ...prevMeta,
    metrics: {
      ...(prevMeta?.metrics && typeof prevMeta.metrics === 'object' ? prevMeta.metrics : {}),
      ...computedDraftMetrics,
    },
    updatedAt: nowIso,
  });
  return {
    ok: true,
    projectId,
    research: readProjectResearch(projectId, { ...opts, currentScriptText: project.scriptText || '' }),
  };
}

function readDeliverySidecar(folderPath) {
  if (!folderPath) return null;
  const sidecarPath = path.join(folderPath, '.fabrica-delivery.json');
  const parsed = readJsonSafe(path.join(path.dirname(folderPath), '.fabrica', path.basename(folderPath) + '.json'), null)
    || readJsonSafe(sidecarPath, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  return parsed;
}

function mergeDeliveredShas(existing, ...shas) {
  const merged = [];
  const seen = new Set();
  for (const val of [...(Array.isArray(existing) ? existing : []), ...shas]) {
    if (typeof val === 'string' && val.trim() && !seen.has(val.trim())) {
      seen.add(val.trim());
      merged.push(val.trim());
    }
  }
  return merged;
}

function findTopicMatchIndex(topics, projectId, title, { mp4Sha256 = null, deliveredDir = null } = {}) {
  if (projectId) {
    const byProject = topics.findIndex((t) => t && t.projectId === projectId);
    if (byProject >= 0) return byProject;
  }
  if (mp4Sha256) {
    const bySha = topics.findIndex(
      (t) =>
        t &&
        (t.deliveredSha256 === mp4Sha256 ||
          (Array.isArray(t.deliveredShas) && t.deliveredShas.includes(mp4Sha256))),
    );
    if (bySha >= 0) return bySha;
  }
  if (deliveredDir) {
    const resolvedDir = path.resolve(deliveredDir);
    const byDir = topics.findIndex((t) => t && t.deliveredDir && path.resolve(t.deliveredDir) === resolvedDir);
    if (byDir >= 0) return byDir;
  }
  const slug = title ? slugifyTopic(title) : null;
  if (slug) {
    const bySlug = topics.findIndex(t => t && t.slug === slug && (!projectId || !t.projectId));
    if (bySlug >= 0) return bySlug;
  }
  return -1;
}

function markTopicDelivered({
  projectId = null,
  projectName = null,
  durationSec = null,
  wordCount = null,
  deliveredAt = null,
  deliveredSha256 = null,
  deliveredDir = null,
} = {}, opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    return { ok: true, skippedInTest: true };
  }
  ensureEditorialFiles(opts);
  return withEditorialFileLockSync(env, 'topics-registry', 'editorial.registry.deliver', opts, () => {
    const registry = readRegistry(opts);
    const topics = Array.isArray(registry.topics) ? [...registry.topics] : [];
    const cleanName = projectName ? String(projectName).replace(/\s+\([a-f0-9]{8}\)$/i, '').trim() : null;
    const slug = cleanName ? slugifyTopic(cleanName) : null;
    const idx = findTopicMatchIndex(topics, projectId, cleanName, {
      mp4Sha256: deliveredSha256,
      deliveredDir,
    });
    const nowIso = deliveredAt || new Date().toISOString();
    if (idx >= 0) {
      const prev = topics[idx];
      const nextShas = mergeDeliveredShas(prev.deliveredShas, prev.deliveredSha256, deliveredSha256);
      topics[idx] = {
        ...prev,
        ...(projectId && !prev.projectId ? { projectId } : {}),
        ...(Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? { actualDurationSec: Number(Number(durationSec).toFixed(2)) } : {}),
        ...(Number.isFinite(Number(wordCount)) && Number(wordCount) > 0 ? { wordCount: Number(wordCount) } : {}),
        ...(deliveredSha256 ? { deliveredSha256 } : {}),
        ...(nextShas.length > 0 ? { deliveredShas: nextShas } : {}),
        ...(deliveredDir ? { deliveredDir: path.resolve(deliveredDir) } : {}),
        status: 'delivered',
        deliveredAt: nowIso,
      };
      saveRegistry({ ...registry, topics }, opts);
      return { ok: true, updated: true, topic: topics[idx] };
    }
    if (!cleanName) return { ok: false, updated: false };
    const created = {
      id: `topic_${projectId || slug}`,
      slug,
      title: cleanName,
      pillar: null,
      thesis: `Video entregado: ${cleanName}`,
      angle: null,
      keyTerms: [],
      examplesUsed: [],
      mode: 'manual',
      targetMinutes: Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number((Number(durationSec) / 60).toFixed(1)) : null,
      actualDurationSec: Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number(Number(durationSec).toFixed(2)) : null,
      wordCount: Number.isFinite(Number(wordCount)) && Number(wordCount) > 0 ? Number(wordCount) : null,
      status: 'delivered',
      projectId: projectId || null,
      ...(deliveredSha256 ? { deliveredSha256, deliveredShas: [deliveredSha256] } : {}),
      ...(deliveredDir ? { deliveredDir: path.resolve(deliveredDir) } : {}),
      sources: [],
      createdAt: nowIso,
      deliveredAt: nowIso,
    };
    topics.push(created);
    saveRegistry({ ...registry, topics }, opts);
    return { ok: true, updated: true, created: true, topic: created };
  });
}

function parseDeliveredTikTokMetadata(folderPath, cleanName, pillarsDoc) {
  const mdPath = path.join(folderPath, fs.existsSync(path.join(folderPath, 'descripcion.txt')) ? 'descripcion.txt' : 'tiktok.md');
  let rawMd = '';
  try {
    if (fs.existsSync(mdPath)) {
      rawMd = fs.readFileSync(mdPath, 'utf8');
    }
  } catch {}
  let thesis = `Video archivado en Videos IA: ${cleanName}`;
  const keyTerms = [];
  if (rawMd.trim()) {
    const lines = rawMd.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const bodyLines = [];
    for (const line of lines) {
      if (line.startsWith('#') && !/^#[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9_]+(?:\s+#[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9_]+)*$/.test(line)) {
        continue;
      }
      if (/^[-*]\s+\*\*[^*]+:\*\*/.test(line)) continue;
      if (/^(?:#[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9_]+\s*)+$/.test(line)) continue;
      const cleaned = line.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').trim();
      if (cleaned.length >= 16) {
        bodyLines.push(cleaned);
        if (bodyLines.join(' ').length >= 160) break;
      }
    }
    if (bodyLines.length > 0) {
      thesis = bodyLines.join(' ').slice(0, 220).trim();
    }
    const genericTags = new Set(['tiktok', 'fyp', 'parati', 'viral', 'shorts', 'reels', 'video']);
    const tags = rawMd.match(/#[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9_]{2,32}/g) || [];
    for (const tag of tags) {
      const cleanTag = tag.slice(1).trim();
      if (!cleanTag || genericTags.has(normalizeSpanishText(cleanTag))) continue;
      if (!keyTerms.some((t) => normalizeSpanishText(t) === normalizeSpanishText(cleanTag))) {
        keyTerms.push(cleanTag);
      }
      if (keyTerms.length >= 6) break;
    }
  }

  let inferredPillar = null;
  const corpusTokens = new Set(tokenizeSpanish(`${cleanName} ${thesis} ${keyTerms.join(' ')}`));
  if (corpusTokens.size > 0 && Array.isArray(pillarsDoc?.pillars)) {
    let bestId = null;
    let bestScore = 0;
    for (const pillar of pillarsDoc.pillars) {
      const pTokens = new Set(
        tokenizeSpanish(
          `${pillar.name || ''} ${pillar.description || ''} ${(pillar.researchAngles || []).join(' ')}`,
        ),
      );
      let overlap = 0;
      for (const tok of corpusTokens) {
        if (pTokens.has(tok)) overlap += 1;
      }
      if (overlap > bestScore) {
        bestScore = overlap;
        bestId = pillar.id;
      }
    }
    if (bestScore >= 2) {
      inferredPillar = bestId;
    }
  }

  return { thesis, keyTerms, pillar: inferredPillar };
}

function pruneOrphanInProductionTopics(opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    return { ok: true, skippedInTest: true, removedCount: 0, removedIds: [] };
  }
  if (!fs.existsSync(env.registryFile)) {
    return { ok: true, removedCount: 0, removedIds: [], totalTopics: 0 };
  }
  return withEditorialFileLockSync(env, 'topics-registry', 'editorial.registry.prune', opts, () => {
    if (!fs.existsSync(env.registryFile)) {
      return { ok: true, removedCount: 0, removedIds: [], totalTopics: 0 };
    }
    const registry = readRegistry(opts);
    const topics = Array.isArray(registry.topics) ? registry.topics : [];
    const { list } = readStudioProjectsIndex(env);
    const activeProjectIds = new Set(list.map((p) => p && p.id).filter(Boolean));
    const kept = [];
    const removedIds = [];
    for (const topic of topics) {
      if (!topic) continue;
      if (topic.status === 'delivered') {
        kept.push(topic);
        continue;
      }
      const isActiveProject = Boolean(topic.projectId && activeProjectIds.has(topic.projectId));
      if (isActiveProject) {
        kept.push(topic);
      } else {
        removedIds.push(topic.id || topic.slug || String(topic.projectId || 'unknown'));
      }
    }
    if (removedIds.length > 0) {
      saveRegistry({ ...registry, topics: kept }, opts);
    }
    return {
      ok: true,
      removedCount: removedIds.length,
      removedIds,
      totalTopics: kept.length,
    };
  });
}

function removeInProductionTopicForProject(projectId, opts = {}) {
  const env = resolveEnv(opts);
  const pid = String(projectId || '').trim();
  if (!pid || isProtectedRealEditorialInTest(env.editorialRoot, opts) || !fs.existsSync(env.registryFile)) {
    return { ok: true, removedCount: 0, removedIds: [] };
  }
  return withEditorialFileLockSync(env, 'topics-registry', 'editorial.registry.remove', opts, () => {
    if (!fs.existsSync(env.registryFile)) {
      return { ok: true, removedCount: 0, removedIds: [] };
    }
    const registry = readRegistry(opts);
    const topics = Array.isArray(registry.topics) ? registry.topics : [];
    const kept = [];
    const removedIds = [];
    for (const topic of topics) {
      if (topic && topic.projectId === pid && topic.status !== 'delivered') {
        removedIds.push(topic.id || topic.slug || pid);
      } else {
        kept.push(topic);
      }
    }
    if (removedIds.length > 0) {
      saveRegistry({ ...registry, topics: kept }, opts);
    }
    return { ok: true, removedCount: removedIds.length, removedIds, totalTopics: kept.length };
  });
}

function syncRegistryFromWorkspaceAndDelivery(opts = {}) {
  const env = ensureEditorialFiles(opts);
  return withEditorialFileLockSync(env, 'topics-registry', 'editorial.registry.sync', opts, () => {
    const pillarsDoc = readPillars(opts);
    const registry = readRegistry(opts);
  const topics = Array.isArray(registry.topics) ? [...registry.topics] : [];
  let added = 0;
  let updated = 0;

  const findMatch = (projectId, title, extra = {}) =>
    findTopicMatchIndex(topics, projectId, title, extra);

  // 1. Scan active projects in studio-data/projects.json
  const { list } = readStudioProjectsIndex(env);
  for (const proj of list) {
    if (!proj?.id || !proj?.name) continue;
    const scriptText = String(proj.scriptText || '').trim();
    const rSnap = readProjectResearch(proj.id, { ...opts, currentScriptText: scriptText });
    const hasScriptOrResearch = Boolean(scriptText || rSnap.present);
    if (!hasScriptOrResearch) continue;

    const manifest = readJsonSafe(path.join(env.projectsRoot, proj.id, 'manifest.json'), {});
    const isDelivered = Boolean(manifest?.render?.status === 'ready' || manifest?.render?.deliveredFile);
    const deliveredSha256 = typeof manifest?.render?.sha256 === 'string' && manifest.render.sha256.trim() ? manifest.render.sha256.trim() : null;
    const deliveredDir = typeof manifest?.render?.deliveredDir === 'string' && manifest.render.deliveredDir.trim()
      ? path.resolve(manifest.render.deliveredDir)
      : (typeof manifest?.render?.deliveredFile === 'string' && manifest.render.deliveredFile.trim()
        ? path.dirname(path.resolve(manifest.render.deliveredFile))
        : null);
    const wordCount = scriptText ? scriptText.split(/\s+/).filter(Boolean).length : rSnap.wordCount || 0;
    const idx = findMatch(proj.id, rSnap.title || proj.name, { mp4Sha256: deliveredSha256, deliveredDir });

    if (idx >= 0) {
      const prev = topics[idx];
      const nextStatus = isDelivered ? 'delivered' : (prev.status || 'in_production');
      const nextShas = mergeDeliveredShas(prev.deliveredShas, prev.deliveredSha256, isDelivered ? deliveredSha256 : null);
      const changed =
        prev.status !== nextStatus ||
        (!prev.projectId && proj.id) ||
        (!prev.wordCount && wordCount) ||
        (isDelivered && deliveredSha256 && prev.deliveredSha256 !== deliveredSha256) ||
        (isDelivered && deliveredDir && prev.deliveredDir !== deliveredDir);
      if (changed) {
        topics[idx] = {
          ...prev,
          projectId: prev.projectId || proj.id,
          wordCount: prev.wordCount || wordCount,
          status: nextStatus,
          ...(isDelivered && deliveredSha256 ? { deliveredSha256 } : {}),
          ...(nextShas.length > 0 ? { deliveredShas: nextShas } : {}),
          ...(isDelivered && deliveredDir ? { deliveredDir } : {}),
          ...(isDelivered && !prev.deliveredAt ? { deliveredAt: manifest?.render?.finishedAt || proj.updatedAt || new Date().toISOString() } : {}),
        };
        updated += 1;
      }
    } else {
      const title = rSnap.title || proj.name;
      const slug = slugifyTopic(title);
      topics.push({
        id: `topic_${proj.id}`,
        slug,
        title,
        pillar: rSnap.pillar || null,
        thesis: rSnap.thesis || (scriptText ? scriptText.split(/\n+/)[0].slice(0, 180) : title),
        angle: rSnap.angle || null,
        keyTerms: rSnap.keyTerms || [],
        examplesUsed: rSnap.examplesUsed || [],
        mode: rSnap.mode || 'manual',
        targetMinutes: rSnap.targetMinutes || Number(Math.max(1, wordCount / WORDS_PER_MINUTE).toFixed(1)),
        actualDurationSec: null,
        wordCount,
        status: isDelivered ? 'delivered' : 'in_production',
        projectId: proj.id,
        ...(isDelivered && deliveredSha256 ? { deliveredSha256, deliveredShas: [deliveredSha256] } : {}),
        ...(isDelivered && deliveredDir ? { deliveredDir } : {}),
        sources: rSnap.sources || [],
        createdAt: proj.createdAt || new Date().toISOString(),
        deliveredAt: isDelivered ? (manifest?.render?.finishedAt || proj.updatedAt || new Date().toISOString()) : null,
      });
      added += 1;
    }
  }

  // 2. Scan delivered archive folders in deliveryDir (e.g. ~/Documents/Videos IA)
  if (fs.existsSync(env.deliveryDir)) {
    for (const entry of fs.readdirSync(env.deliveryDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const folderPath = path.resolve(env.deliveryDir, entry.name);
      const hasMp4 = fs.readdirSync(folderPath).some((f) => f.toLowerCase().endsWith('.mp4'));
      if (!hasMp4) continue;
      const sidecar = readDeliverySidecar(folderPath);
      const cleanName = entry.name.replace(/\s+\([a-f0-9]{8}\)$/i, '').trim();
      const sidecarProjectId = typeof sidecar?.projectId === 'string' && sidecar.projectId.trim() ? sidecar.projectId.trim() : null;
      const sidecarSha = typeof sidecar?.mp4Sha256 === 'string' && sidecar.mp4Sha256.trim() ? sidecar.mp4Sha256.trim() : null;
      const sidecarTitle = typeof sidecar?.title === 'string' && sidecar.title.trim()
        ? sidecar.title.trim()
        : (typeof sidecar?.projectName === 'string' && sidecar.projectName.trim() ? sidecar.projectName.trim() : cleanName);
      let idx = findMatch(sidecarProjectId, sidecarTitle, { mp4Sha256: sidecarSha, deliveredDir: folderPath });
      if (idx < 0 && sidecarTitle !== cleanName) {
        idx = findMatch(null, cleanName, { mp4Sha256: sidecarSha, deliveredDir: folderPath });
      }
      const stat = fs.statSync(folderPath);
      const deliveredAt = sidecar?.deliveredAt || stat.mtime.toISOString();
      if (idx >= 0) {
        const prev = topics[idx];
        const nextShas = mergeDeliveredShas(prev.deliveredShas, prev.deliveredSha256, sidecarSha);
        const nextProjectId = prev.projectId || sidecarProjectId;
        const nextSha = sidecarSha || prev.deliveredSha256 || null;
        const needsUpdate =
          prev.status !== 'delivered' ||
          (!prev.projectId && Boolean(sidecarProjectId)) ||
          (Boolean(sidecarSha) && prev.deliveredSha256 !== sidecarSha) ||
          prev.deliveredDir !== folderPath ||
          (nextShas.length > (Array.isArray(prev.deliveredShas) ? prev.deliveredShas.length : 0));
        if (needsUpdate) {
          topics[idx] = {
            ...prev,
            projectId: nextProjectId,
            ...(nextSha ? { deliveredSha256: nextSha } : {}),
            ...(nextShas.length > 0 ? { deliveredShas: nextShas } : {}),
            deliveredDir: folderPath,
            status: 'delivered',
            deliveredAt: prev.deliveredAt || deliveredAt,
          };
          updated += 1;
        }
      } else {
        const title = sidecarTitle || cleanName;
        const slug = (typeof sidecar?.slug === 'string' && sidecar.slug.trim()) ? sidecar.slug.trim() : slugifyTopic(title);
        const parsedMeta = parseDeliveredTikTokMetadata(folderPath, cleanName, pillarsDoc);
        topics.push({
          id: `topic_${sidecarProjectId || slug}`,
          slug,
          title,
          pillar: parsedMeta.pillar,
          thesis: parsedMeta.thesis,
          angle: null,
          keyTerms: parsedMeta.keyTerms,
          examplesUsed: [],
          mode: 'manual',
          targetMinutes: null,
          actualDurationSec: null,
          wordCount: null,
          status: 'delivered',
          projectId: sidecarProjectId,
          ...(sidecarSha ? { deliveredSha256: sidecarSha, deliveredShas: [sidecarSha] } : {}),
          deliveredDir: folderPath,
          sources: [],
          createdAt: stat.birthtime?.toISOString?.() || stat.mtime.toISOString(),
          deliveredAt,
        });
        added += 1;
      }
    }
  }

  if (added > 0 || updated > 0) {
    saveRegistry({ ...registry, topics }, opts);
  }
  return { ok: true, added, updated, totalTopics: topics.length, topics };
  });
}

function formatCreatorBrief0Markdown({
  projectId, durationBudget, manualScript, userInputFile, inlineTopic, fromRadar,
  voiceProfile, voiceSamples, calibrationPairs, radarPillars, existingTopics,
}) {
  const lines = [`# Encargo editorial (\`${projectId}\`)`, ''];
  if (inlineTopic) lines.push(inlineTopic, '');
  else if (userInputFile) lines.push(`Lee el encargo y el material original en \`${userInputFile}\`.`);
  if (manualScript) {
    lines.push('Guion definitivo. Conserva el texto íntegro y contrasta sus afirmaciones.');
    return lines.join('\n');
  }
  if (fromRadar && !userInputFile) lines.push('Consulta las oportunidades del Radar según el encargo.');
  if (durationBudget) {
    lines.push(`Duración orientativa a 1× de ${durationBudget.targetMinutes} min (unas ${durationBudget.targetWords} palabras).`);
  }
  if (voiceProfile) lines.push(
    '', '## Referencias de voz', voiceProfile,
    ...voiceSamples.map(s => `- Muestra en \`${s.file}\``),
    ...calibrationPairs.map(c => `- Calibración en \`${c.file}\``),
  );
  if (radarPillars) {
    lines.push('', '## Selección del Radar',
      `Si encaja, puedes indicar en brief.pillar un área del Radar entre ${radarPillars.map(p => p.id).join(', ')}.`,
      ...existingTopics.slice(-8).map(t => `- Tema anterior · ${t.title}`));
  }
  return lines.join('\n');
}

function buildEditorialContext(
  {
    projectId = null,
    minutes = null,
    pillar = null,
    topic = null,
    inputText = null,
    fromRadar = false,
    sync = false,
  } = {},
  opts = {},
) {
  if (sync) syncRegistryFromWorkspaceAndDelivery(opts);
  const env = resolveEnv(opts);
  const dir = telemetryModule.isValidProjectId(projectId) ? projectResearchDir(projectId, opts) : null;
  const narrative = dir && narrativeProfile(projectId, opts);
  const manualScript = dir && fs.existsSync(path.join(dir, 'manual-script.txt'));
  const useVoiceLibrary = !narrative && !manualScript;
  const styleProfileFile = manualScript ? null : narrative?.voiceFile ?? narrative?.file ?? activeStyleProfileFile(opts);
  const styleProfile = styleProfileFile ? readProfileText(styleProfileFile) : '';
  const voiceSamples = useVoiceLibrary ? readVoiceSamples(opts) : [];
  const calibrationPairs = useVoiceLibrary ? readCalibrationPairs(opts) : [];
  const request = dir && workflowRequest(projectId, opts);
  const usePillars = !request || (autonomousRadar(request) && request.delivery !== 'creative');
  const useHistory = usePillars && !narrative;
  const pillarsDoc = usePillars ? readPillars(opts) : null;
  const registry = useHistory ? readRegistry(opts) : null;
  const pillarPlan = useHistory ? suggestNextPillar(opts) : null;

  const mins = !narrative?.naturalDuration && minutes != null && minutes !== '' ? Number(minutes) : null;
  let durationBudget = null;
  if (Number.isFinite(mins) && mins >= MIN_TARGET_MINUTES && mins <= MAX_TARGET_MINUTES) {
    const bounds = computeDurationBounds(mins);
    durationBudget = {
      ...bounds,
      wordsPerMinuteRef: WORDS_PER_MINUTE,
      syllablesPerSecRef: SYLLABLES_PER_SEC,
    };
  }

  const rawLiteralInput = typeof inputText === 'string' && inputText.length > 0
    ? inputText
    : typeof topic === 'string' && topic.trim().length > 0
      ? topic
      : '';
  const classification = classifyEditorialInput({
    inputText: rawLiteralInput,
    fromRadar: Boolean(fromRadar && !rawLiteralInput.trim()),
  });
  const modeSuggestion = request ? (autonomousRadar(request) ? 'autonomous' : 'directed')
    : rawLiteralInput.trim() ? 'directed' : 'autonomous';
  const structuredInputMeta = rawLiteralInput ? extractStructuredInputMeta(rawLiteralInput) : { isJson: false, title: '', thesis: '' };
  const resolvedRequestedTopic =
    topic ||
    (structuredInputMeta.title ? structuredInputMeta.title.slice(0, 240) : null);

  const topics = (Array.isArray(registry?.topics) ? registry.topics : []).filter(
    (t) => !(projectId && t && t.projectId === projectId),
  );
  const avoidExamples = [...new Set(topics.flatMap((t) => Array.isArray(t.examplesUsed) ? t.examplesUsed : []).filter(Boolean))];
  const existingTopics = topics.map((t) => ({
    id: t.id,
    title: t.title,
    pillar: t.pillar,
    status: t.status,
    thesis: t.thesis,
    angle: t.angle || null,
    keyTerms: t.keyTerms || [],
    examplesUsed: t.examplesUsed || [],
    durationSec: t.actualDurationSec ?? null,
    wordCount: t.wordCount ?? null,
    deliveredAt: t.deliveredAt || null,
  }));

  const dedupSeed =
    topic ||
    (structuredInputMeta.title ? structuredInputMeta.title.replace(/^#+\s*/, '').slice(0, 160) : '');
  const dedupThesis =
    topic ||
    (structuredInputMeta.thesis ? structuredInputMeta.thesis.slice(0, 240) : dedupSeed);
  const initialDuplicateCheck = dedupSeed && useHistory
    ? checkTopicDuplication({ title: dedupSeed, thesis: dedupThesis, pillar: pillar || '', excludeProjectId: projectId || null }, opts)
    : null;

  const selectedPillar = pillar
    ? (pillarsDoc?.pillars || []).find((p) => p.id === pillar) || null
    : pillarPlan?.recommendedPillar ?? null;

  let userInputFile = null;
  let userInputSha256 = null;
  let creatorBrief0File = null;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    if (rawLiteralInput.length > 0) {
      userInputFile = path.join(dir, 'user-input.md');
      atomicWriteText(userInputFile, rawLiteralInput);
      userInputSha256 = sha256(Buffer.from(rawLiteralInput, 'utf8'));
    }
    creatorBrief0File = path.join(dir, 'creator-brief-0.md');
    const briefMd = formatCreatorBrief0Markdown({
      projectId,
      durationBudget,
      manualScript,
      fromRadar,
      radarPillars: fromRadar && modeSuggestion === 'autonomous' ? pillarsDoc?.pillars : null,
      inlineTopic: !inputText && rawLiteralInput.length <= 2048 ? rawLiteralInput : null,
      userInputFile,
      voiceProfile: !useVoiceLibrary ? null : styleProfile.trim() && styleProfile.length <= 4096
        ? styleProfile.trim() : `- Perfil de Ciro en \`${styleProfileFile}\``,
      voiceSamples,
      calibrationPairs,
      existingTopics,
    });
    atomicWriteText(creatorBrief0File, briefMd);
  }

  return {
    ok: true,
    format: '9:16-vertical',
    inputKind: classification.inputKind,
    inputWords: classification.inputWords,
    modeSuggestion,
    requestedTopic: resolvedRequestedTopic,
    ...(userInputFile ? { userInputFile, userInputSha256 } : {}),
    ...(creatorBrief0File ? { creatorBrief0File } : {}),
    durationBudget,
    selectedPillar,
    pillarRotation: pillarPlan,
    existingTopicsCount: existingTopics.length,
    existingTopics,
    avoidExamples,
    initialDuplicateCheck,
    styleProfile,
    styleProfileFile,
    ...(narrative?.voiceFile && {narrativeGuideFile: narrative.file}),
    voiceSamplesDir: useVoiceLibrary ? env.voiceSamplesDir : null,
    voiceSamplesCount: voiceSamples.length,
    voiceSamples,
    calibrationDir: useVoiceLibrary ? env.calibrationDir : null,
    calibrationPairsCount: calibrationPairs.length,
    calibrationPairs,
  };
}

function readEpisodicLessons(opts = {}) {
  const env = resolveEnv(opts);
  const empty = {
    schemaVersion: 'editorial-episodic-lessons-1',
    updatedAt: null,
    lessonsByStage: {research: [], story: [], direction: [], tsx: []},
  };
  const doc = readJsonSafe(env.episodicLessonsFile, null);
  if (!doc || typeof doc !== 'object') return empty;
  return {
    schemaVersion: 'editorial-episodic-lessons-1',
    updatedAt: doc.updatedAt || null,
    lessonsByStage: {
      research: Array.isArray(doc.lessonsByStage?.research) ? doc.lessonsByStage.research : [],
      story: Array.isArray(doc.lessonsByStage?.story) ? doc.lessonsByStage.story : [],
      direction: Array.isArray(doc.lessonsByStage?.direction) ? doc.lessonsByStage.direction : [],
      tsx: Array.isArray(doc.lessonsByStage?.tsx) ? doc.lessonsByStage.tsx : [],
    },
  };
}

function saveEpisodicLessons(doc, opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) return doc;
  return withEditorialFileLockSync(env, 'episodic-lessons', 'editorial.lessons.save', opts, () => {
    const payload = {
      schemaVersion: 'editorial-episodic-lessons-1',
      updatedAt: new Date().toISOString(),
      lessonsByStage: {
        research: (doc?.lessonsByStage?.research || []).slice(0, 5),
        story: (doc?.lessonsByStage?.story || []).slice(0, 5),
        direction: (doc?.lessonsByStage?.direction || []).slice(0, 5),
        tsx: (doc?.lessonsByStage?.tsx || []).slice(0, 5),
      },
    };
    atomicWriteJson(env.episodicLessonsFile, payload);
    return payload;
  });
}

function consolidateEpisodicLessonsFromWorkspace(opts = {}) {
  const env = resolveEnv(opts);
  if (isProtectedRealEditorialInTest(env.editorialRoot, opts)) {
    return {consolidatedCount: 0, lessons: readEpisodicLessons(opts)};
  }
  return withEditorialFileLockSync(env, 'episodic-lessons', 'editorial.lessons.consolidate', opts, () => {
  const current = readEpisodicLessons(opts);
  const buckets = {
    research: [...current.lessonsByStage.research],
    story: [...current.lessonsByStage.story],
    direction: [...current.lessonsByStage.direction],
    tsx: [...current.lessonsByStage.tsx],
  };

  const upsertLesson = (stageKey, rawRule) => {
    const clean = String(rawRule || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    if (clean.length < 12) return false;
    if (
      /^Corrige el criterio "[^"]+" y vuelve a preparar\/sellar el gate\.$/i.test(clean) ||
      /^Check obligatorio "[^"]+" falló \(false\)\.$/i.test(clean) ||
      /^Corrige el defecto (?:antes de reintentar|y vuelve a auditar)\.$/i.test(clean)
    ) {
      return false;
    }
    const norm = normalizeSpanishText(clean);
    const list = buckets[stageKey];
    const existing = list.find(it => {
      const itText = typeof it === 'string' ? it : it?.lesson || '';
      return jaccard(toSet(tokenizeSpanish(itText)), toSet(tokenizeSpanish(clean))) >= 0.55 || normalizeSpanishText(itText) === norm;
    });
    if (existing && typeof existing === 'object') {
      existing.occurrences = Number(existing.occurrences || 1) + 1;
      existing.lastSeenAt = new Date().toISOString();
      return false;
    }
    if (existing) return false;
    list.unshift({
      lesson: clean,
      occurrences: 1,
      lastSeenAt: new Date().toISOString(),
    });
    return true;
  };

  let added = 0;
  // 1. Scan project Stage 0 audit-attempts
  if (fs.existsSync(env.projectsRoot)) {
    for (const ent of fs.readdirSync(env.projectsRoot, {withFileTypes: true})) {
      if (!ent.isDirectory() || ent.name === 'episodes' || ent.name === 'studio-data' || ent.name === 'exports') continue;
      const attemptsDir = path.join(env.projectsRoot, ent.name, '00-guion/audit-attempts');
      if (fs.existsSync(attemptsDir)) {
        for (const f of fs.readdirSync(attemptsDir)) {
          if (!f.endsWith('.json')) continue;
          const att = readJsonSafe(path.join(attemptsDir, f), null);
          if (att?.passed === false) {
            for (const item of att.failedItems || att.verdict?.failedItems || []) {
              if (upsertLesson('research', item.fixHint || item.defect)) added += 1;
            }
          }
        }
      }
    }
  }

  // 2. Scan episodes/ for Gate 2 attempts and Gate 5 failedScenes
  const episodesRoot = path.join(env.projectsRoot, 'episodes');
  if (fs.existsSync(episodesRoot)) {
    for (const ent of fs.readdirSync(episodesRoot, {withFileTypes: true})) {
      if (!ent.isDirectory()) continue;
      const epDir = path.join(episodesRoot, ent.name);
      const storyAttDir = path.join(epDir, 'work/audit-attempts');
      if (fs.existsSync(storyAttDir)) {
        for (const f of fs.readdirSync(storyAttDir)) {
          if (!f.endsWith('.json')) continue;
          const att = readJsonSafe(path.join(storyAttDir, f), null);
          if (att?.passed === false) {
            const stKey = att.stage === 'story' ? 'story' : 'direction';
            for (const item of att.failedItems || att.verdict?.failedItems || []) {
              if (upsertLesson(stKey, item.fixHint || item.defect)) added += 1;
            }
          }
        }
      }
      const stillSeal = readJsonSafe(path.join(epDir, 'work/stills/audit-seal.json'), null);
      for (const fsItem of stillSeal?.semanticCritic?.failedScenes || []) {
        if (upsertLesson('tsx', fsItem.fixHint || fsItem.defect)) added += 1;
      }
    }
  }

  for (const k of Object.keys(buckets)) {
    buckets[k].sort((a, b) => Number(b?.occurrences || 1) - Number(a?.occurrences || 1));
    buckets[k] = buckets[k].slice(0, 5);
  }
  const saved = saveEpisodicLessons({lessonsByStage: buckets}, opts);
  return {consolidatedCount: added, lessons: saved};
  });
}

module.exports = {
  withEditorialFileLockSync,
  extractStructuredInputMeta,
  WORDS_PER_MINUTE,
  SYLLABLES_PER_SEC,
  DURATION_TOLERANCE_RATIO,
  MIN_DURATION_SLACK_SEC,
  MIN_DURATION_SLACK_UP_SEC,
  MIN_TARGET_MINUTES,
  MAX_TARGET_MINUTES,
  computeDurationBounds,
  classifyEditorialInput,
  resolveEnv,
  ensureEditorialFiles,
  upgradeDefaultVoice,
  activeStyleProfileFile,
  readStyleProfile,
  saveStyleProfile,
  readVoiceSamples,
  readCalibrationPairs,
  addVoiceSample,
  readPillars,
  readRegistry,
  saveRegistry,
  readEpisodicLessons,
  saveEpisodicLessons,
  consolidateEpisodicLessonsFromWorkspace,
  computeSemanticSimilarity,
  normalizeSpanishText,
  tokenizeSpanish,
  slugifyTopic,
  extractUrlsFromMarkdown,
  extractCitedSourcesFromResearch,
  resolveDurationTier,
  validateStory,
  estimateScriptMetrics,
  suggestNextPillar,
  checkTopicDuplication,
  projectResearchDir,
  workflowRequest,
  narrativeProfile,
  readProjectResearch,
  saveProjectResearch,
  updateProjectResearchDraft,
  promoteProjectResearchToVoice,
  readDeliverySidecar,
  markTopicDelivered,
  pruneOrphanInProductionTopics,
  removeInProductionTopicForProject,
  syncRegistryFromWorkspaceAndDelivery,
  buildEditorialContext,
};
