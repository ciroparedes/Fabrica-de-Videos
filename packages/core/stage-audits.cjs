'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const defaultCfg = require('./config.cjs');
const telemetry = require('./telemetry.cjs');
const editorial = require('./editorial.cjs');
const STAGE_AUDIT_STAGES = Object.freeze(['research']);
const STAGE_AUDIT_SEAL_VERSION = 'stage-audit-seal-2';
const STAGE_AUDIT_PACKET_VERSION = 'stage-audit-packet-2';
const MAX_GATE_ATTEMPTS = 3; // Initial read plus two author revisions.
const DISALLOWED_SELF_REVIEWER_IDS = new Set([
  '',
  'self',
  'main',
  'main-agent',
  'main-brain',
  'orchestrator',
  'author',
  'auto',
  'agent-auto-finalize',
]);

const STAGE_SPECS = Object.freeze({
  research: Object.freeze({
    gateName: 'Revisión de guion y respaldo factual',
    telemetryStage: 'research',
    requiredChecks: Object.freeze(['comprehension', 'progression', 'resolution', 'oralVoice']),
    // The first reader receives only the script. This rubric goes to the second read.
    rubric: Object.freeze([
      'Contrasta el encargo con lo que percibió el oyente sin contexto. Respeta la forma elegida por el autor.',
      'comprehension. ¿Se entiende lo esencial para el público al que se dirige?' +
        ' En una explicación o noticia, ¿qué tema identifica la primera frase y qué se promete descubrir?' +
        ' En ficción o relato emocional, ¿qué situación importa desde el arranque?',
      'progression. ¿Se puede seguir la relación entre las ideas, los hechos o las acciones?' +
        ' Al cambiar de ejemplo, sujeto o perspectiva, ¿se entiende en ese momento quién hace qué y por qué importa lo que sigue?' +
        ' ¿Qué consecuencia, contraste o duda justifica cada giro importante? ¿Se puede seguir el objetivo de quien actúa? Si decae el interés, señala dónde y por qué.',
      'resolution. ¿Cumple el propósito del encargo, incluso si el final es abierto?' +
        ' ¿Cómo responde el desenlace a la expectativa que despertó la apertura?' +
        ' Identifica el pasaje que satisface la curiosidad inicial o produce el efecto buscado. ¿Qué cambió para el oyente y qué queda abierto? ¿La conclusión se sostiene con lo contado?',
      'oralVoice. ¿Suena natural en la voz de Ciro y con el tono solicitado?',
      'Cita los pasajes que sustentan el dictamen. Describe problemas y lo que hace falta resolver. El autor escribe las correcciones.',
    ]),
  }),
});

function fail(message, code = 'STAGE_AUDIT_ERROR', statusCode = 409, details = null) {
  throw Object.assign(new Error(message), {
    code,
    statusCode,
    ...(details ? {details} : {}),
  });
}

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function fileHash(file) {
  return sha256(fs.readFileSync(file));
}

function readJsonSafe(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function atomicWrite(file, bytes) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = `${file}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmp, bytes, {flag: 'wx'});
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, {force: true});
  }
}

function atomicWriteJson(file, value) {
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n');
}

function resolveEnv(opts = {}) {
  const cfg = opts.cfg || defaultCfg;
  return {
    cfg,
    projectsRoot: path.resolve(opts.projectsRoot || cfg.projectsRoot),
    episodesRoot: path.resolve(opts.episodesRoot || cfg.episodesRoot),
    studioData: path.resolve(opts.studioData || cfg.studioData),
    engineRoot: path.resolve(opts.engineRoot || cfg.engineRoot),
  };
}

function persistRejectedAuditAttempt({state, stage, projectId, seal, failedItems}) {
  if (!seal || seal.status !== 'fail' || (stage !== 'research')) return null;
  const attemptNum = Number(seal.attempt) || 1;
  let attemptsDir = null;
  if (stage === 'research' && state?.sealFile) {
    attemptsDir = path.join(path.dirname(state.sealFile), 'audit-attempts');
  }
  if (!attemptsDir) return null;
  const attemptFile = path.join(attemptsDir, `attempt-${attemptNum}-${seal.packetSha256}.json`);
  const record = {
    version: STAGE_AUDIT_SEAL_VERSION,
    stage,
    projectId,
    episodeId: state.episodeId || null,
    attempt: attemptNum,
    maxAttempts: seal.maxAttempts || MAX_GATE_ATTEMPTS,
    passed: false,
    status: 'fail',
    repaired: Boolean(seal.repaired),
    reviewerId: seal.reviewerId || null,
    summary: seal.summary || '',
    checks: seal.checks || {},
    reviewedItems: seal.reviewedItems || [],
    failedItems: Array.isArray(failedItems) ? failedItems : (Array.isArray(seal.failedItems) ? seal.failedItems : []),
    inputHashes: state.inputHashes || null,
    sealedAt: seal.sealedAt || new Date().toISOString(),
  };
  atomicWriteJson(attemptFile, record);
  return attemptFile;
}

function assertValidStage(stage) {
  const normalized = String(stage || '').trim().toLowerCase();
  if (!STAGE_AUDIT_STAGES.includes(normalized)) {
    fail(
      `Stage de auditoría inválido: "${stage}". Usa: ${STAGE_AUDIT_STAGES.join(', ')}.`,
      'INVALID_AUDIT_STAGE',
      400,
    );
  }
  return normalized;
}

function readProjectRecord(projectId, env) {
  const list = readJsonSafe(path.join(env.studioData, 'projects.json'), []);
  return Array.isArray(list) ? list.find(p => p && p.id === projectId) || null : null;
}

function hashResearchMetaImmutable(metaFile) {
  const parsed = readJsonSafe(metaFile, null);
  if (!parsed || typeof parsed !== 'object') return fileHash(metaFile);
  const {promotedAt: _pAt, promotedScriptSha256: _pSha, updatedAt: _uAt, ...immutableFields} = parsed;
  return sha256(JSON.stringify(immutableFields));
}

function computeStageState({projectId, stage, episodeId = null, env, includePacketExtras = false}) {
  const st = assertValidStage(stage);
  const projectDir = path.join(env.projectsRoot, projectId);
  const project = readProjectRecord(projectId, env);

  if (st === 'research') {
    const dir = path.join(projectDir, '00-guion');
    const metaFile = path.join(dir, 'meta.json');
    const briefFile = path.join(dir, 'brief.json');
    const researchFile = path.join(dir, 'research.md');
    const scriptFile = path.join(dir, 'script-draft.md');
    const manualFile = path.join(dir, 'manual-script.txt');
    const manual = fs.existsSync(manualFile);
    const applicable = fs.existsSync(metaFile) || manual;
    const inputHashes = applicable
      ? {
          metaSha256: fs.existsSync(metaFile) ? hashResearchMetaImmutable(metaFile) : null,
          manualSha256: manual ? fileHash(manualFile) : null,
          briefSha256: fs.existsSync(briefFile) ? fileHash(briefFile) : null,
          researchSha256: fs.existsSync(researchFile) ? fileHash(researchFile) : null,
          scriptDraftSha256: fs.existsSync(scriptFile) ? fileHash(scriptFile) : null,
        }
      : null;
    const narrative = editorial.narrativeProfile(projectId, {cfg: env.cfg});
    // First read is blind. The style pass can use only the applicable author profile.
    const filesToRead = [scriptFile];
    if (!manual && narrative) {
      filesToRead.push(narrative.file);
      if (narrative.voiceFile) {
        filesToRead.push(narrative.voiceFile);
        if (inputHashes) {
          inputHashes.narrativeGuideSha256 = narrative.narrativeGuideSha256;
          inputHashes.voiceProfileSha256 = narrative.voiceProfileSha256;
        }
      }
    } else if (!manual) {
      const opts = {cfg: env.cfg};
      const legacy = [
        editorial.activeStyleProfileFile(opts),
        ...editorial.readVoiceSamples(opts).map(s => s.file),
        ...editorial.readCalibrationPairs(opts).map(c => c.file),
      ];
      filesToRead.push(...legacy.filter(f => fs.existsSync(f)));
    }
    return {
      stage: st,
      applicable,
      projectId,
      episodeId: null,
      episodeDir: null,
      scriptFile,
      packetFile: path.join(dir, 'audit-packet.json'),
      sealFile: path.join(dir, 'audit-seal.json'),
      inputHashes,
      manual,
      briefFile,
      expectedItems: manual ? ['script-draft'] : ['script-draft', 'style-dna'],
      requiredChecks: manual ? ['factualCoverage'] : [...STAGE_SPECS.research.requiredChecks],
      requireNarrativeBasis: !manual && Boolean(narrative),
      filesToRead,
    };
  }
}
function hashesEqual(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    if (keysA[i] !== keysB[i]) return false;
    if ((a[keysA[i]] ?? null) !== (b[keysB[i]] ?? null)) return false;
  }
  return true;
}

function readPriorSeal(state, stage) {
  const seal = state.sealFile ? readJsonSafe(state.sealFile, null) : null;
  if (!seal || seal.version !== STAGE_AUDIT_SEAL_VERSION || seal.stage !== stage || seal.projectId !== state.projectId) {
    return null;
  }
  return seal;
}

// A new timestamp, claim id or reordered ledger is not a correction. Keep the
// byte-exact seal hashes separate: a change of any kind invalidates approval.
function reviewMaterial(state, evidence) {
  const plain = text => text.normalize('NFC').replace(/\s+/g, ' ').trim();
  const entries = evidence.map(({kind, claim, scriptQuote, source}) => JSON.stringify([
    kind, plain(claim), plain(scriptQuote), source?.url, source && plain(source.fragment),
  ]));
  return sha256(JSON.stringify([plain(fs.readFileSync(state.scriptFile, 'utf8')), [...new Set(entries)].sort()]));
}

function nextAuditAttempt(priorSeal, state, evidence, material) {
  if (priorSeal?.status === 'fail') {
    if (priorSeal.exhaustedMaterials?.includes(material)) return MAX_GATE_ATTEMPTS + 1;
    const nextAttempt = Math.max(1, Number(priorSeal.attempt || 1)) + 1;
    if (nextAttempt <= MAX_GATE_ATTEMPTS) return nextAttempt;
    if (priorSeal.exhaustedMaterials) return 1;
    // Legacy v2 rejections carry the factual review and original file hashes.
    const sameScript = priorSeal.inputHashes?.scriptDraftSha256 === state.inputHashes.scriptDraftSha256;
    const sameEvidence = priorSeal.factReview?.evidenceSha256
      ? priorSeal.factReview.evidenceSha256 === sha256(JSON.stringify(evidence))
      : priorSeal.inputHashes?.briefSha256 === state.inputHashes.briefSha256;
    return sameScript && sameEvidence ? MAX_GATE_ATTEMPTS + 1 : 1;
  }
  if (priorSeal?.status === 'pass' && hashesEqual(priorSeal.inputHashes, state.inputHashes)) {
    return Number(priorSeal.attempt || 1);
  }
  return 1;
}

const priorSealDigest = seal => seal ? sha256(JSON.stringify(seal)) : null;

function checkedStory(state) {
  const hashes = state.inputHashes;
  if (!hashes.metaSha256 || !hashes.scriptDraftSha256 || !hashes.researchSha256 || !hashes.briefSha256) {
    fail('Faltan piezas del guion o de su investigación.', 'RESEARCH_INCOMPLETE');
  }
  const brief = readJsonSafe(state.briefFile, {});
  if (brief.manualScript !== state.manual || (state.manual && hashes.manualSha256 !== hashes.scriptDraftSha256)) {
    fail('El guion manual difiere del original.', 'MANUAL_SCRIPT_CHANGED');
  }
  return editorial.validateStory(brief, fs.readFileSync(state.scriptFile, 'utf8'), false, state.requireNarrativeBasis);
}

// An older seal can be validated from the two completed reads of the same run.
// Do not infer independence from the presence of a written takeaway.
function priorBlindReviewer(seal, state) {
  if (state.manual || seal.blindReviewerId) return seal.blindReviewerId;
  const events = path.resolve(path.dirname(state.sealFile), '../work/workflow-events.jsonl');
  if (!fs.existsSync(events)) return null;
  const readers = new Map();
  for (const line of fs.readFileSync(events, 'utf8').split('\n')) {
    if (!line.includes('"agent_end"')) continue;
    const row = JSON.parse(line);
    if (row.event !== 'agent_end' || row.status !== 'completed' || row.typeName !== 'fabrica_auditor_caged') continue;
    if (row.role === 'Lectura editorial independiente — primera impresión') readers.set(row.runId, row.sessionId);
    if (row.role === 'Lectura editorial independiente' && row.sessionId === seal.reviewerId) return readers.get(row.runId);
  }
  return null;
}

function distinctReviewers(raw, manual) {
  const ids = [raw.authorId, raw.factReview?.reviewerId];
  if (!manual) ids.push(raw.reviewerId, raw.blindReviewerId);
  if (manual && raw.reviewerId !== raw.factReview?.reviewerId) return false;
  return ids.every(id => typeof id === 'string' && !DISALLOWED_SELF_REVIEWER_IDS.has(id.trim().toLowerCase())) &&
    new Set(ids.map(id => id.trim().toLowerCase())).size === ids.length;
}

// A fetch receipt attests to the passage. A separate session judges whether it
// actually supports this statement and whether the draft omitted any claims.
function checkedFacts(review, state) {
  const {evidence} = checkedStory(state);
  if (review?.scriptDraftSha256 !== state.inputHashes.scriptDraftSha256 ||
      review?.evidenceSha256 !== sha256(JSON.stringify(evidence))) return false;
  if (review?.complete !== true || !Array.isArray(review.issues) || review.issues.length ||
      !Array.isArray(review.decisions) || !Array.isArray(review.sources) ||
      review.decisions.length !== evidence.length ||
      review.sources.length !== evidence.filter(e => e.source).length) return false;
  const normalize = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  return evidence.every(({id, kind, source}) => {
    const decision = review.decisions.find(d => d?.id === id);
    if (!decision || decision.verdict !== (kind === 'fact' ? 'supported' : 'qualified') ||
        typeof decision.reason !== 'string' || !decision.reason.trim()) return false;
    if (!source) return true;
    const receipt = review.sources.find(s => s?.id === id);
    return receipt?.url === source.url && /^[a-f\d]{64}$/.test(receipt.sha256) &&
      Number.isFinite(Date.parse(receipt.checkedAt)) && normalize(receipt.excerpt).includes(normalize(source.fragment));
  });
}

async function prepareStageAuditPacket({projectId, stage, episodeId = null, cfg = null} = {}) {
  const env = resolveEnv({cfg});
  const st = assertValidStage(stage);
  const gateName = STAGE_SPECS[st].gateName;
  const pid = String(projectId || '').trim();
  if (!pid) fail('Falta projectId para preparar el paquete de auditoría.', 'MISSING_PROJECT_ID', 400);

  const telemetryOpts = {projectsRoot: env.projectsRoot, studioData: env.studioData};
  const stepHandle = telemetry.isValidProjectId(pid)
    ? telemetry.beginProjectStep(
        pid,
        {
          stage: STAGE_SPECS[st].telemetryStage,
          stepKey: `audit.prepare.${st}`,
          label: `Preparando paquete en cuarentena (${gateName})`,
        },
        telemetryOpts,
      )
    : null;

  try {
    let state = computeStageState({projectId: pid, stage: st, episodeId, env, includePacketExtras: true});
    if (!state.applicable) {
      fail(
        `No hay artefactos aplicables para preparar la auditoría "${st}" en el proyecto ${pid}.`,
        'STAGE_AUDIT_NOT_APPLICABLE',
        409,
      );
    }

    const priorSeal = readPriorSeal(state, st);
    const {evidence} = checkedStory(state);
    const nextAttempt = nextAuditAttempt(priorSeal, state, evidence, reviewMaterial(state, evidence));
    const createdAt = new Date().toISOString();

    const packet = {
      schemaVersion: STAGE_AUDIT_PACKET_VERSION,
      stage: st,
      gateName,
      projectId: pid,
      episodeId: state.episodeId,
      createdAt,
      attempt: nextAttempt,
      maxAttempts: MAX_GATE_ATTEMPTS,
      escalationRequired: nextAttempt > MAX_GATE_ATTEMPTS,
      priorSealSha256: priorSealDigest(priorSeal),
      inputHashes: state.inputHashes,
      requiredChecks: state.requiredChecks,
      expectedItems: state.expectedItems,
      filesToRead: state.filesToRead,
      quarantinePolicy: {
        readOnly: true,
        noAuthorDefenseFraming: true,
        independentSubagentRequired: true,
      },
      rubric: STAGE_SPECS.research.rubric,
      blindProtocol: !state.manual,
      claimIds: evidence.map(e => e.id),
      evidenceSha256: sha256(JSON.stringify(evidence)),
      expectedVerdictSchema: {
        reviewerId: 'string (unique subagent session id; must not be self/main/auto)',
        status: '"pass" | "fail"',
        authorId: 'Identificador real de sesión de autoría',
        factReview: 'Revisor independiente con complete, issues, decisiones por afirmación y comprobantes de lectura',
        ...(!state.manual ? {blindReviewerId: 'Sesión independiente del primer oyente', blindTakeaway: 'Lo que entendió un oyente sin contexto'} : {}),
        summary: 'string (1-3 concrete sentences)',
        checks: Object.fromEntries(state.requiredChecks.map(k => [k, 'boolean'])),
        reviewedItems: state.expectedItems,
        failedItems: [{item: 'string', defect: 'string', fixHint: 'string'}],
      },
    };

    const prettyPacket = JSON.stringify(packet, null, 2) + '\n';
    atomicWrite(state.packetFile, prettyPacket);
    if (stepHandle) {
      telemetry.endProjectStep(
        stepHandle,
        {
          status: 'ok',
          detail: `${state.expectedItems.length} ítems en cuarentena (intento ${nextAttempt}/${MAX_GATE_ATTEMPTS})`,
        },
        telemetryOpts,
      );
    }
    return {
      ok: true,
      applicable: true,
      stage: st,
      gateName,
      projectId: pid,
      episodeId: state.episodeId,
      packetFile: state.packetFile,
      evidenceSha256: packet.evidenceSha256,
      sealFile: state.sealFile,
      attempt: nextAttempt,
      maxAttempts: MAX_GATE_ATTEMPTS,
      escalationRequired: nextAttempt > MAX_GATE_ATTEMPTS,
      inputHashes: state.inputHashes,
      requiredChecks: state.requiredChecks,
      expectedItems: state.expectedItems,
      filesToRead: state.filesToRead,
    };
  } catch (err) {
    if (stepHandle) {
      telemetry.endProjectStep(stepHandle, {status: 'failed', detail: err.message}, telemetryOpts);
    }
    throw err;
  }
}

function normalizeFailedItems(rawFailed, checks, requiredChecks) {
  const normalized = (Array.isArray(rawFailed) ? rawFailed : [])
    .filter(Boolean)
    .map(entry => {
      if (typeof entry === 'string') {
        return {item: 'general', defect: entry.trim() || 'Defecto reportado.', fixHint: 'Corrige el defecto y vuelve a auditar.'};
      }
      if (typeof entry === 'object') {
        return {
          item: String(entry.item || entry.sceneId || entry.asset || entry.id || 'general').trim() || 'general',
          defect: String(entry.defect || entry.issue || entry.reason || '').trim() || 'Defecto reportado.',
          fixHint: String(entry.fixHint || entry.fix || entry.suggestion || '').trim() || 'Corrige el defecto antes de reintentar.',
        };
      }
      return null;
    })
    .filter(Boolean);

  for (const key of requiredChecks) {
    if (checks[key] !== true) {
      const alreadyMentioned = normalized.some(f => f.item === key || f.defect.includes(key));
      if (!alreadyMentioned) {
        normalized.push({
          item: key,
          defect: `Check obligatorio "${key}" falló (false).`,
          fixHint: `Corrige el criterio "${key}" y vuelve a preparar/sellar el gate.`,
        });
      }
    }
  }
  return normalized;
}

function loadVerdictInput(directObj, fileArg, label = 'veredicto') {
  if (directObj) return directObj;
  if (fileArg) {
    const abs = path.resolve(String(fileArg));
    if (!fs.existsSync(abs)) {
      fail(`Archivo de ${label} no encontrado: ${fileArg}`, 'VERDICT_FILE_MISSING', 404);
    }
    return JSON.parse(fs.readFileSync(abs, 'utf8'));
  }
  return null;
}

function validateSingleReviewerVerdict(rawVerdict, {requiredChecks, expectedItems, passLabel = 'Auditor'}) {
  if (!rawVerdict || typeof rawVerdict !== 'object' || Array.isArray(rawVerdict)) {
    fail(`El veredicto de ${passLabel} debe ser un objeto JSON válido.`, 'INVALID_VERDICT', 400);
  }
  const reviewerId = String(rawVerdict.reviewerId ?? rawVerdict.reviewer?.id ?? '').trim();
  if (!reviewerId || DISALLOWED_SELF_REVIEWER_IDS.has(reviewerId.toLowerCase())) {
    fail(
      `reviewerId inválido en ${passLabel} ("${reviewerId}"). Debe provenir de un Subagente Auditor independiente (jamás auto-aprobación).`,
      'SELF_APPROVAL_FORBIDDEN',
      400,
    );
  }
  const rawStatus = String(rawVerdict.status ?? '').trim().toLowerCase();
  if (rawStatus !== 'pass' && rawStatus !== 'fail') {
    fail(`Veredicto de ${passLabel} con status inválido ("${rawVerdict.status}"). Debe ser "pass" o "fail".`, 'INVALID_VERDICT_STATUS', 400);
  }
  const checksObj =
    rawVerdict.checks && typeof rawVerdict.checks === 'object' && !Array.isArray(rawVerdict.checks)
      ? rawVerdict.checks
      : null;
  if (!checksObj) {
    fail(`El veredicto de ${passLabel} debe incluir el objeto booleano "checks".`, 'AUDIT_VERDICT_INCOMPLETE', 400);
  }
  const normalizedChecks = {};
  for (const checkKey of requiredChecks) {
    if (typeof checksObj[checkKey] !== 'boolean') {
      fail(
        `El check obligatorio "${checkKey}" falta o no es booleano (true/false) en ${passLabel}.checks.`,
        'AUDIT_VERDICT_INCOMPLETE',
        400,
      );
    }
    normalizedChecks[checkKey] = checksObj[checkKey];
  }
  const rawReviewed = Array.isArray(rawVerdict.reviewedItems)
    ? rawVerdict.reviewedItems
    : Array.isArray(rawVerdict.items)
      ? rawVerdict.items
      : [];
  const reviewedSet = new Set(
    rawReviewed
      .map(it => (typeof it === 'string' ? it.trim() : String(it?.item ?? it?.id ?? it?.relPath ?? '').trim()))
      .filter(Boolean),
  );
  const missingItems = expectedItems.filter(it => !reviewedSet.has(it));
  if (missingItems.length > 0) {
    fail(
      `Cobertura incompleta en ${passLabel}: faltan ${missingItems.length} ítem(s) en reviewedItems [${missingItems.slice(0, 8).join(', ')}].`,
      'AUDIT_COVERAGE_INCOMPLETE',
      400,
      {missingItems},
    );
  }
  const summary =
    String(rawVerdict.summary ?? '').trim() ||
    (rawStatus === 'pass' ? `Aprobado por ${passLabel}.` : `Rechazado por ${passLabel}.`);
  const failedItems = normalizeFailedItems(rawVerdict.failedItems, normalizedChecks, requiredChecks);
  const allChecksPass = requiredChecks.every(k => normalizedChecks[k] === true);
  const finalStatus = rawStatus === 'pass' && allChecksPass && failedItems.length === 0 ? 'pass' : 'fail';
  if (finalStatus === 'fail' && failedItems.length === 0) {
    failedItems.push({
      item: 'general',
      defect: summary,
      fixHint: `Corrige los hallazgos de ${passLabel} y vuelve a auditar este gate.`,
    });
  }
  return {
    reviewerId,
    status: finalStatus,
    summary,
    checks: normalizedChecks,
    reviewedItems: expectedItems,
    failedItems,
  };
}

function sealStageAuditVerdict({
  projectId,
  stage,
  verdictFile = null,
  verdict = null,
  episodeId = null,
  cfg = null,
} = {}) {
  const env = resolveEnv({cfg});
  const st = assertValidStage(stage);
  const pid = String(projectId || '').trim();
  if (!pid) fail('Falta projectId para sellar el veredicto.', 'MISSING_PROJECT_ID', 400);
  const telemetryOpts = {projectsRoot: env.projectsRoot, studioData: env.studioData};
  const stepHandle = telemetry.isValidProjectId(pid)
    ? telemetry.beginProjectStep(
        pid,
        {
          stage: STAGE_SPECS[st].telemetryStage,
          stepKey: `audit.seal.${st}`,
          label: `Sellando veredicto (${STAGE_SPECS[st].gateName})`,
        },
        telemetryOpts,
      )
    : null;

  try {
    const state = computeStageState({projectId: pid, stage: st, episodeId, env, includePacketExtras: true});
    if (!state.applicable) {
      fail(`No hay artefactos aplicables para sellar "${st}" en ${pid}.`, 'STAGE_AUDIT_NOT_APPLICABLE', 409);
    }
    if (!state.packetFile || !fs.existsSync(state.packetFile)) {
      fail(
        `Falta el paquete en cuarentena (${state.packetFile || 'audit-packet.json'}). Ejecuta primero "npm run fabrica -- audit prepare --project ${pid} --stage ${st}".`,
        'AUDIT_PACKET_MISSING',
        409,
      );
    }
    const packetBytes = fs.readFileSync(state.packetFile);
    const packet = JSON.parse(packetBytes.toString('utf8'));
    if (
      packet?.schemaVersion !== STAGE_AUDIT_PACKET_VERSION ||
      packet.stage !== st ||
      packet.projectId !== pid
    ) {
      fail('El paquete de auditoría no corresponde a este proyecto/etapa.', 'AUDIT_PACKET_INVALID', 409);
    }
    if (!hashesEqual(packet.inputHashes, state.inputHashes)) {
      fail(
        `Los archivos de "${st}" cambiaron después de generar el paquete en cuarentena. Re-ejecuta "audit prepare" antes de volver a evaluar.`,
        'AUDIT_INPUTS_STALE',
        409,
        {packetHashes: packet.inputHashes, currentHashes: state.inputHashes},
      );
    }

    const priorSeal = readPriorSeal(state, st);
    const expectedItems = state.expectedItems;
    const {evidence} = checkedStory(state);
    const material = reviewMaterial(state, evidence);
    const attempt = nextAuditAttempt(priorSeal, state, evidence, material);
    if (packet.priorSealSha256 !== priorSealDigest(priorSeal) || packet.attempt !== attempt || packet.maxAttempts !== MAX_GATE_ATTEMPTS) {
      fail('El paquete quedó desactualizado respecto del intento vigente. Ejecuta audit prepare nuevamente.', 'AUDIT_ATTEMPT_STALE', 409);
    }
    if (attempt > MAX_GATE_ATTEMPTS) {
      fail('Se agotaron las dos correcciones. Revisa el guion o sus evidencias antes de reanudar.', 'AUDIT_ATTEMPTS_EXHAUSTED', 409);
    }


    const rawVerdict = loadVerdictInput(verdict, verdictFile, 'veredicto');
    const requiredChecks = state.requiredChecks;
    const norm = validateSingleReviewerVerdict(rawVerdict, {
      requiredChecks,
      expectedItems,
      passLabel: STAGE_SPECS[st].gateName,
    });

    let blindTakeaway = null;
    if (!state.manual && norm.status === "pass") {
      const rawTakeaway = typeof rawVerdict?.blindTakeaway === 'string' ? rawVerdict.blindTakeaway.trim() : '';
      if (rawTakeaway.length < 15) {
        fail(
          'El veredicto de Gate 0 requiere el campo "blindTakeaway" (>= 15 caracteres) resumiendo en 1 oración qué entendió el auditor al leer SOLO script-draft.md a ciegas.',
          'BLIND_TAKEAWAY_MISSING',
          400,
        );
      }
      blindTakeaway = rawTakeaway;
    }

    if (rawVerdict.correctedScript || rawVerdict.correctedVerdict) {
      fail('La revisión no puede reescribir ni aprobar su propia corrección.', 'SELF_APPROVAL_FORBIDDEN', 400);
    }
    const {authorId, factReview} = rawVerdict;
    const blindReviewerId = priorBlindReviewer(rawVerdict, state);
    if (norm.status === 'pass') {
      const priorReviewers = [priorSeal?.reviewerId, priorSeal?.factReview?.reviewerId, priorSeal?.blindReviewerId];
      if (!distinctReviewers({...rawVerdict, blindReviewerId}, state.manual) ||
          [norm.reviewerId, factReview.reviewerId, blindReviewerId].some(id => id && priorReviewers.includes(id))) {
        fail('Se requieren sesiones independientes de autoría y revisión.', 'SELF_APPROVAL_FORBIDDEN', 400);
      }
      if (!checkedFacts(factReview, state)) {
        fail('Faltan decisiones o fragmentos comprobados para respaldar el guion.', 'FACTS_INCOMPLETE', 409);
      }
    }
    const finalStatus = norm.status;
    const escalationRequired = finalStatus === 'fail' && attempt >= MAX_GATE_ATTEMPTS;
    const rejectedMaterials = [...new Set([...(priorSeal?.rejectedMaterials || []), material])];

    const seal = {
      version: STAGE_AUDIT_SEAL_VERSION,
      stage: st,
      gateName: STAGE_SPECS[st].gateName,
      projectId: pid,
      episodeId: state.episodeId,
      status: finalStatus,
      attempt,
      maxAttempts: MAX_GATE_ATTEMPTS,
      escalationRequired,
      ...(finalStatus === 'fail' ? {
        rejectedMaterials,
        exhaustedMaterials: escalationRequired ? rejectedMaterials : priorSeal?.exhaustedMaterials || [],
      } : {}),
      ...(escalationRequired
        ? {
            escalationMessage: 'Se agotaron la revisión inicial y las dos correcciones. Revisa el guion o sus evidencias antes de reanudar.',
          }
        : {}),
      authorId,
      factReview,
      reviewerId: norm.reviewerId,
      ...(blindTakeaway ? {blindTakeaway, blindReviewerId} : {}),
      summary: norm.summary,
      checks: norm.checks,
      reviewedItems: expectedItems,
      failedItems: norm.failedItems,
      inputHashes: state.inputHashes,
      packetSha256: sha256(packetBytes),
      sealedAt: new Date().toISOString(),
    };

    atomicWriteJson(state.sealFile, seal);
    persistRejectedAuditAttempt({state, stage: st, projectId: pid, seal, failedItems: norm.failedItems});

    let autoPromoted = false;
    if (st === 'research' && finalStatus === 'pass' && readProjectRecord(pid, env)) {
      try {
        const promo = editorial.promoteProjectResearchToVoice(pid, {cfg: env.cfg});
        autoPromoted = Boolean(promo?.ok);
      } catch {
        autoPromoted = false;
      }
    }

    if (stepHandle) {
      telemetry.endProjectStep(
        stepHandle,
        {
          status: finalStatus === 'pass' ? 'ok' : 'attention',
          detail:
            finalStatus === 'pass'
              ? `aprobado (${norm.reviewerId})${autoPromoted ? ' · enviado a 1. Voz' : ''}`
              : `rechazado (${norm.failedItems.length} hallazgos · intento ${attempt}/${MAX_GATE_ATTEMPTS})`,
        },
        telemetryOpts,
      );
    }
    return {
      ok: true,
      passed: finalStatus === 'pass',
      repaired: false,
      stage: st,
      ...(st === 'research' ? {promoted: autoPromoted} : {}),
      sealFile: state.sealFile,
      seal,
    };
  } catch (err) {
    if (stepHandle) {
      telemetry.endProjectStep(stepHandle, {status: 'failed', detail: err.message}, telemetryOpts);
    }
    throw err;
  }
}

function verifyStageAuditSeal({projectId, stage, episodeId = null, cfg = null} = {}) {
  const env = resolveEnv({cfg});
  const st = assertValidStage(stage);
  const pid = String(projectId || '').trim();
  if (!pid) {
    return {stage: st, applicable: false, status: 'not_applicable', passed: true, current: true, seal: null};
  }
  const state = computeStageState({projectId: pid, stage: st, episodeId, env});
  if (!state.applicable) {
    return {
      stage: st,
      gateName: STAGE_SPECS[st].gateName,
      applicable: false,
      status: 'not_applicable',
      passed: true,
      current: true,
      episodeId: state.episodeId,
      seal: null,
    };
  }
  const seal = state.sealFile ? readJsonSafe(state.sealFile, null) : null;
  if (!seal) {
    return {
      stage: st,
      gateName: STAGE_SPECS[st].gateName,
      applicable: true,
      status: 'pending',
      passed: false,
      current: false,
      reason: 'missing_seal',
      episodeId: state.episodeId,
      sealFile: state.sealFile,
      attempt: 0,
      maxAttempts: MAX_GATE_ATTEMPTS,
      escalationRequired: false,
      seal: null,
    };
  }
  const hashesMatch =
    seal.version === STAGE_AUDIT_SEAL_VERSION &&
    seal.stage === st &&
    seal.projectId === pid &&
    hashesEqual(seal.inputHashes, state.inputHashes);

  if (!hashesMatch) {
    let exhausted = false;
    if (seal.status === 'fail' && seal.stage === st && seal.projectId === pid) {
      try {
        const {evidence} = checkedStory(state);
        exhausted = nextAuditAttempt(seal, state, evidence, reviewMaterial(state, evidence)) > MAX_GATE_ATTEMPTS;
      } catch {
        // An incomplete draft remains stale. It must pass checkedStory before review.
      }
    }
    return {
      stage: st,
      gateName: STAGE_SPECS[st].gateName,
      applicable: true,
      status: 'stale',
      passed: false,
      current: false,
      reason: 'inputs_changed',
      episodeId: state.episodeId,
      sealFile: state.sealFile,
      attempt: Number(seal.attempt || 0),
      maxAttempts: Number(seal.maxAttempts || MAX_GATE_ATTEMPTS),
      escalationRequired: exhausted,
      ...(exhausted ? {failedItems: seal.failedItems} : {}),
      seal,
    };
  }

  const reviewerIdClean = String(seal.reviewerId ?? '').trim();
  const reviewerValid = Boolean(reviewerIdClean && !DISALLOWED_SELF_REVIEWER_IDS.has(reviewerIdClean.toLowerCase()));

  let independent = false;
  if (seal.status === 'pass') {
    try {
      independent = distinctReviewers({...seal, blindReviewerId: priorBlindReviewer(seal, state)}, state.manual) && checkedFacts(seal.factReview, state);
    } catch {
      independent = false;
    }
  }
  const allChecksPass = state.requiredChecks.every(k => seal.checks?.[k] === true);
  const passed =
    reviewerValid && independent &&
    seal.status === 'pass' &&
    allChecksPass &&
    (!Array.isArray(seal.failedItems) || seal.failedItems.length === 0);
  const attempt = Number(seal.attempt || 1);
  const maxAttempts = Number(seal.maxAttempts || MAX_GATE_ATTEMPTS);
  return {
    stage: st,
    gateName: STAGE_SPECS[st].gateName,
    applicable: true,
    status: passed ? 'pass' : 'fail',
    passed,
    current: true,
    episodeId: state.episodeId,
    sealFile: state.sealFile,
    reviewerId: seal.reviewerId || null,
    summary: seal.summary || null,
    attempt,
    maxAttempts,
    escalationRequired: Boolean(!passed && (seal.escalationRequired || attempt >= maxAttempts)),
    failedItems: Array.isArray(seal.failedItems) ? seal.failedItems : [],
    failedCount: Array.isArray(seal.failedItems) ? seal.failedItems.length : 0,
    sealedAt: seal.sealedAt || null,
    seal,
  };
}

// A draft is good enough for local narration only. It never counts as a positive audit.
function assertCreativeDraft(projectId, cfg) {
  const dir = editorial.projectResearchDir(projectId, {cfg});
  const file = name => path.join(dir, name);
  if (fs.lstatSync(dir, {throwIfNoEntry:false})?.isSymbolicLink()) {
    fail('El guion creativo no admite enlaces.', 'CREATIVE_DRAFT_CHANGED');
  }
  const meta = readJsonSafe(file('meta.json'));
  const brief = readJsonSafe(file('brief.json'));
  const manual = fs.existsSync(file('manual-script.txt'));
  const required = ['brief.json', 'script-draft.md', 'meta.json', ...(manual ? ['manual-script.txt', 'manual-script.sha256'] : [])];
  if (meta?.projectId !== projectId || brief?.manualScript !== manual ||
      required.some(name => !fs.lstatSync(file(name), {throwIfNoEntry:false})?.isFile()) ||
      fileHash(file('brief.json')) !== meta.creativeBriefSha256 ||
      fileHash(file('script-draft.md')) !== meta.creativeScriptSha256 ||
      (manual && (fileHash(file('manual-script.txt')) !== meta.creativeScriptSha256 ||
        fs.readFileSync(file('manual-script.sha256'), 'utf8') !== meta.creativeScriptSha256))) {
    fail('Falta el borrador creativo original o cambió su contenido.', 'CREATIVE_DRAFT_CHANGED');
  }
  if (!manual && editorial.narrativeProfile(projectId, {cfg})) {
    editorial.validateStory(brief, fs.readFileSync(file('script-draft.md'), 'utf8'), true, true);
  }
  return {stage:'research', applicable:true, status:'draft', passed:false, current:false};
}

function assertStageAuditGate({projectId, stage, episodeId = null, cfg = null, purpose = 'audit'} = {}) {
  const request = purpose === 'voice' && stage === 'research' && editorial.workflowRequest(projectId, {cfg});
  if (request?.delivery === 'creative' &&
      !fs.existsSync(path.join(editorial.projectResearchDir(projectId, {cfg}), 'audit-seal.json'))) {
    return assertCreativeDraft(projectId, cfg);
  }
  const verdict = verifyStageAuditSeal({projectId, stage, episodeId, cfg});
  if (request && !verdict.applicable) {
    fail('Falta el guion del encargo para preparar la locución.', 'STAGE_AUDIT_REQUIRED');
  }
  if (!verdict.applicable || verdict.passed) {
    return verdict;
  }
  const st = verdict.stage;
  const sealHint = `npm run fabrica -- audit seal --project ${projectId} --stage ${st} --verdict <json>`;
  if (verdict.status === 'pending') {
    fail(
      `Bloqueado por ${verdict.gateName}: falta sello vigente (${verdict.sealFile ? path.basename(verdict.sealFile) : 'audit-seal.json'}). Ejecuta "npm run fabrica -- audit prepare --project ${projectId} --stage ${st}", audita en sesión independiente y sella con "${sealHint}".`,
      'STAGE_AUDIT_REQUIRED',
      409,
      verdict,
    );
  }
  if (verdict.status === 'stale') {
    fail(
      `Bloqueado por ${verdict.gateName}: el sello está desactualizado porque los archivos de "${st}" cambiaron. Re-ejecuta "audit prepare" + Subagente Auditor + "${sealHint}".`,
      'STAGE_AUDIT_STALE',
      409,
      verdict,
    );
  }
  const defects = (verdict.failedItems || [])
    .slice(0, 5)
    .map(f => `${f.item}: ${f.defect}`)
    .join('; ');
  const escalationNote = verdict.escalationRequired
    ? ` [TOPE ALCANZADO: intento ${verdict.attempt}/${verdict.maxAttempts} — escala al usuario]`
    : ` (intento ${verdict.attempt}/${verdict.maxAttempts})`;
  fail(
    `Bloqueado por ${verdict.gateName}: auditoría rechazada${escalationNote}. ${verdict.summary || ''}${defects ? ` Hallazgos: [${defects}]` : ''}`,
    'STAGE_AUDIT_FAILED',
    409,
    verdict,
  );
}

function getProjectStageAudits(projectId, {episodeId = null, cfg = null} = {}) {
  const summary = {};
  for (const st of STAGE_AUDIT_STAGES) {
    const res = verifyStageAuditSeal({projectId, stage: st, episodeId, cfg});
    summary[st] = {
      stage: res.stage,
      gateName: res.gateName,
      applicable: res.applicable,
      status: res.status,
      passed: res.passed,
      current: res.current,
      attempt: res.attempt ?? 0,
      maxAttempts: res.maxAttempts ?? MAX_GATE_ATTEMPTS,
      escalationRequired: Boolean(res.escalationRequired),
      reviewerId: res.reviewerId ?? null,
      summary: res.summary ?? null,
      failedCount: res.failedCount ?? 0,
      failedItems: res.failedItems ?? [],
      sealedAt: res.sealedAt ?? null,
    };
  }
  return summary;
}

module.exports = {
  STAGE_AUDIT_STAGES,
  STAGE_AUDIT_SEAL_VERSION,
  STAGE_AUDIT_PACKET_VERSION,
  MAX_GATE_ATTEMPTS,
  STAGE_SPECS,
  prepareStageAuditPacket,
  sealStageAuditVerdict,
  verifyStageAuditSeal,
  assertStageAuditGate,
  getProjectStageAudits,
};
