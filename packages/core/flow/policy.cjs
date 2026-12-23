'use strict';
const fs = require('node:fs');

// Local scheduling defaults, not published limits of Google Flow.
const MINUTE = 60_000;
const SUBMIT_INTERVAL_MS = 10_000;
const CALM_MODE_DURATION_MS = 60 * MINUTE;
const RATE_LIMIT_WINDOW_MS = 6 * 60 * MINUTE;
const PAUSES = {
  sesion:   { code: 'FLOW_AUTH_REQUIRED',       delay: 10 * MINUTE, reason: 'Inicio de sesión pendiente' },
  actividad: { code: 'FLOW_UNUSUAL_ACTIVITY',   delay: 5 * MINUTE,  reason: 'Actividad inusual' },
  frenada:  { code: 'FLOW_RATE_LIMITED',        delay: 5 * MINUTE,  reason: 'Límite de frecuencia' },
  servicio: { code: 'FLOW_SERVICE_UNAVAILABLE', delay: MINUTE,      reason: 'Servicio temporalmente no disponible' },
  cuota:    { code: 'FLOW_QUOTA_EXHAUSTED',     delay: 60 * MINUTE, reason: 'Cuota agotada', generationOnly: true },
  creditos: { code: 'FLOW_CREDITS_EXHAUSTED',   delay: 180 * MINUTE, reason: 'Créditos insuficientes', generationOnly: true },
};
const PAUSE_BY_CODE = new Map(Object.entries(PAUSES).map(([reason, { code }]) => [code, reason]));
const generationOnly = code => Boolean(PAUSES[PAUSE_BY_CODE.get(code)]?.generationOnly);

// Keep the most urgent stop as the public error and preserve independent
// deadlines when Flow presents multiple notices in the same snapshot.
function primarySignal(signals) {
  const primary = signals.find(s => s.code === 'FLOW_UNUSUAL_ACTIVITY') ||
    signals.find(s => !generationOnly(s.code)) || signals[0] || null;
  if (signals.length < 2) return primary;
  return { ...primary, otherSignals: signals.filter(s => s !== primary) };
}

function detectContainerMagic(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return { valid: false, kind: 'empty', reason: 'Archivo vacío o truncado.' };
  }
  const headText = buffer.subarray(0, Math.min(256, buffer.length)).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<head') ||
    headText.startsWith('<body')
  ) {
    return { valid: false, kind: 'html', reason: 'Se descargó una página HTML (posible sesión caducada) en lugar de medios binarios.' };
  }
  if (headText.startsWith('{') || headText.startsWith('[') || headText.startsWith('<?xml')) {
    return { valid: false, kind: 'text', reason: 'El archivo contiene texto estructurado (JSON/XML) en lugar de video binario.' };
  }
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { valid: true, kind: 'mp4', brand: buffer.subarray(8, 12).toString('ascii').trim() };
  }
  if (buffer.subarray(0, 8).toString('hex') === '0000000000000000') {
    return { valid: true, kind: 'png' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, kind: 'jpeg' };
  }
  if (buffer.subarray(0, 4).toString('hex') === '1a45dfa3') {
    return { valid: true, kind: 'webm' };
  }
  return { valid: false, kind: 'unknown', reason: 'Cabecera binaria no reconocida como contenedor MP4.' };
}

function assertValidMp4File(filePath) {
  const stat = filePath && fs.statSync(filePath, { throwIfNoEntry: false });
  if (!stat) {
    throw Object.assign(new Error(`No existe el archivo descargado de Flow: ${filePath}`), {
      code: 'FLOW_INVALID_CONTAINER',
    });
  }
  if (!stat.isFile() || stat.size < 64) {
    throw Object.assign(new Error(`El archivo descargado de Flow está vacío (${stat.size} bytes).`), {
      code: 'FLOW_INVALID_CONTAINER',
    });
  }
  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(Math.min(512, stat.size));
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const magic = detectContainerMagic(head);
  if (!magic.valid || magic.kind !== 'mp4') {
    throw Object.assign(
      new Error(`Contenedor descargado inválido (${magic.kind}): ${magic.reason || 'se esperaba MP4 con firma ftyp.'}`),
      { code: magic.kind === 'html' ? 'FLOW_AUTH_REQUIRED' : 'FLOW_INVALID_CONTAINER', containerKind: magic.kind },
    );
  }
  return { size: stat.size, brand: magic.brand };
}

// Keep the longest active deadline in the legacy field used by the studio.
// A shorter outage can still block collection during a longer credit pause.
function activeCooldowns(pacing, now) {
  return [pacing?.cooldown, ...(pacing?.otherCooldowns || [])]
    .filter(cd => cd && Object.hasOwn(PAUSES, cd.reason) && Date.parse(cd.until) > now);
}

function storeCooldowns(pacing, pauses) {
  pauses.sort((a, b) => Date.parse(b.until) - Date.parse(a.until));
  [pacing.cooldown = null, ...pacing.otherCooldowns] = pauses;
}

function clearSessionCooldown(state, now) {
  storeCooldowns(state.pacing, activeCooldowns(state.pacing, now).filter(cd => cd.reason !== 'sesion'));
}

function evaluateCooldownBlock(state, { now = Date.now(), requiresCredits = true } = {}) {
  const pauses = activeCooldowns(state?.pacing, now);
  if (state?.pacing) storeCooldowns(state.pacing, pauses);
  const cd = pauses.find(item => requiresCredits || !PAUSES[item.reason].generationOnly);
  if (!cd) return state;
  const policy = PAUSES[cd.reason];
  const origin = cd.source === 'provider' ? 'Plazo de Flow' : 'Pausa local de la Fábrica';
  const message = cd.reason === 'sesion'
    ? 'Google Flow requiere iniciar sesión. Ejecuta "npm run fabrica -- flow login".'
    : `${policy.reason}. ${origin} hasta ${cd.until}.`;
  // Reading a stored pause must never count as another provider failure.
  throw Object.assign(new Error(message), { code: policy.code, until: cd.until, _cooldownRecorded: true });
}

function computePacingDelayMs(state, { now = Date.now() } = {}) {
  const { lastStartedAt, calmUntil } = state?.pacing || {};
  const previous = Date.parse(lastStartedAt);
  if (!Number.isFinite(previous)) return 0;
  const interval = SUBMIT_INTERVAL_MS * (Date.parse(calmUntil) > now ? 2 : 1);
  // Work already performed on the previous clip counts toward the interval.
  return Math.max(0, interval - Math.max(0, now - previous));
}

function recordCooldown(state, reason, { now = Date.now(), message, renewalAt, retryAfterMs } = {}) {
  const policy = PAUSES[reason];
  if (!policy) throw new Error(`Motivo de descanso desconocido: ${reason}`);
  const recordedAt = new Date(now).toISOString();
  const pacing = state.pacing;
  const pauses = activeCooldowns(pacing, now);
  const current = pauses.find(cd => cd.reason === reason);
  const notice = message || policy.reason;
  // A relative wait belongs to the original notice, not to each subsequent
  // read of the same banner. A new absolute deadline still takes precedence.
  const repeated = current?.source === 'provider' && current.message === notice &&
    Date.parse(current.until) - Date.parse(current.recordedAt) === retryAfterMs;
  const specified = Math.max(Date.parse(renewalAt) || 0,
    !repeated && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? now + retryAfterMs : 0);
  const fromProvider = specified > now && Number.isFinite(new Date(specified).getTime());
  if (current) {
    if (fromProvider && specified > Date.parse(current.until)) {
      Object.assign(current, { until: new Date(specified).toISOString(), recordedAt, message: notice, source: 'provider' });
    }
    storeCooldowns(pacing, pauses);
    return current;
  }
  let delay = policy.delay;
  if (reason === 'sesion') state.account.sessionStatus = 'expired';
  if (reason === 'frenada') {
    const elapsed = now - Date.parse(pacing.lastRateLimitAt);
    const streak = elapsed >= 0 && elapsed <= RATE_LIMIT_WINDOW_MS
      ? (Number(pacing.consecutiveRateLimits) || 0) + 1 : 1;
    delay = Math.min(60 * MINUTE, delay * 2 ** (streak - 1));
    pacing.consecutiveRateLimits = streak;
    pacing.lastRateLimitAt = recordedAt;
    pacing.calmUntil = new Date(now + CALM_MODE_DURATION_MS).toISOString();
  }
  const until = new Date(fromProvider ? specified : now + delay).toISOString();
  const cooldown = {
    reason, until, recordedAt, message: notice,
    source: fromProvider ? 'provider' : 'local',
  };
  pauses.push(cooldown);
  storeCooldowns(pacing, pauses);
  return cooldown;
}

function canRetryRejectedVideo({ attempt = 1, policyForbidsRetry = false } = {}) {
  return { allowed: Number(attempt) < 2 && !policyForbidsRetry };
}

module.exports = {
  SUBMIT_INTERVAL_MS,
  PAUSE_BY_CODE,
  generationOnly,
  primarySignal,
  detectContainerMagic,
  assertValidMp4File,
  activeCooldowns,
  clearSessionCooldown,
  evaluateCooldownBlock,
  computePacingDelayMs,
  recordCooldown,
  canRetryRejectedVideo,
};
