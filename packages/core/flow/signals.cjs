'use strict';

// Use only Flow's own notices, never a prompt or an entire project gallery.
// Keep this self-contained so a CDP reader can also serialize it if needed.
function classifyFlowSignal(text) {
  const notice = String(text || '').replace(/\s+/g, ' ').trim();
  if (!notice) return null;
  const normalized = notice.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const wait = normalized.match(
    /\b((?:retry|try again) (?:after|in)|wait(?: for)?|esperar?|(?:re)?intentar?(?:lo)?(?: de nuevo| nuevamente)? (?:en|dentro de|despues de))\s+(\d+(?:[.,]\d+)?)\s*(s|seg(?:undos?)?|sec(?:onds?)?|min(?:utos?|utes?)?|h|hrs?|horas?|hours?)\b/,
  );
  const retryAfterMs = wait
    ? Math.ceil(Number(wait[2].replace(',', '.')) * ({ s: 1000, m: 60000, h: 3600000 })[wait[3][0]])
    : 0;
  const signal = (code, cooldownReason, detail) => ({
    code,
    cooldownReason,
    message: `Google Flow reportó ${detail}: "${notice.slice(0, 200)}".`,
    ...(Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}),
  });

  // Specific notices take precedence over a generic suggestion to retry.
  if (/\b(actividad inusual|unusual activity)\b/.test(normalized)) {
    return signal('FLOW_UNUSUAL_ACTIVITY', 'actividad', 'actividad inusual');
  }
  if (/\b(sin creditos?|creditos? (?:insuficientes|agotados)|no tienes suficientes creditos?|falta de creditos?|not enough credits|(?:do not|don['’]t) have enough credits|insufficient credits|out of credits|no credits remaining)\b/.test(normalized)) {
    return signal('FLOW_CREDITS_EXHAUSTED', 'creditos', 'falta de créditos');
  }
  if (/\b(cuota (?:diaria |mensual )?(?:agotada|superada|excedida)|(?:superado|alcanzado|agotado) (?:tu |la )?cuota|quota (?:exceeded|exhausted|reached)|(?:exceeded|reached) (?:your |the )?quota|limite (?:diario|mensual) (?:alcanzado|agotado)|(?:daily|monthly) limit (?:exceeded|reached))\b/.test(normalized)) {
    return signal('FLOW_QUOTA_EXHAUSTED', 'cuota', 'cuota agotada');
  }
  if (/\b(too many requests|rate limit(?:ed|ing)?|demasiadas solicitudes|limite de (?:frecuencia|solicitudes)|(?:generaciones|videos) demasiado rapido|(?:generations|videos) too (?:quickly|fast))\b/.test(normalized)) {
    return signal('FLOW_RATE_LIMITED', 'frenada', 'límite de frecuencia');
  }
  if (/\b(politica|policy|guidelines|no reenviar|do not resubmit|prohibited|cuenta suspendida)\b/.test(normalized)) return null;
  const explicitRetry = wait && !/^(wait|espera)/.test(wait[1]);
  if (explicitRetry || /\b(temporarily unavailable|service unavailable|try again later|servicio no disponible|temporalmente (?:no disponible|fuera de servicio)|intentar?(?:lo)?(?: de nuevo| nuevamente)? mas tarde)\b/.test(normalized)) {
    return signal('FLOW_SERVICE_UNAVAILABLE', 'servicio', 'una interrupción temporal');
  }
  return null;
}

module.exports = { classifyFlowSignal };
