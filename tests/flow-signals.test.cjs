'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { classifyFlowSignal } = require('../packages/core/flow/signals.cjs');
const { listVideoTilesSnapshot, inspectFlowAlertError, waitForSubmitButtonReady } = require('../packages/core/flow/page-driver.cjs');

test('Flow distingue actividad, frecuencia, disponibilidad, cuota y saldo en ambos idiomas', () => {
  const cases = [
    ['FLOW_UNUSUAL_ACTIVITY', 'actividad', 'No se pudo completar la acción. Detectamos actividad inusual. Recibirás un reembolso de créditos.', 'Too many requests. Unusual activity detected, please try again later.'],
    ['FLOW_RATE_LIMITED', 'frenada', 'Estás solicitando generaciones demasiado rápido.', 'Too many requests. Please try again later.'],
    ['FLOW_SERVICE_UNAVAILABLE', 'servicio', 'Servicio temporalmente no disponible.', 'Please try again later.', 'Temporarily unavailable.'],
    ['FLOW_QUOTA_EXHAUSTED', 'cuota', 'Cuota diaria agotada.', 'Quota exceeded. Try again later.'],
    ['FLOW_CREDITS_EXHAUSTED', 'creditos', 'No tienes suficientes créditos para generar el video.', 'Insufficient credits.'],
  ];
  for (const [code, cooldownReason, ...notices] of cases) {
    for (const notice of notices) {
      const signal = classifyFlowSignal(notice);
      assert.equal(signal?.code, code, notice);
      assert.equal(signal.cooldownReason, cooldownReason);
      assert.equal(signal.retryAfterMs, undefined);
    }
  }
  for (const text of [null, 'Generando 45%', 'Video generado, quedan 12 créditos.', 'Policy violation. Try again later.', 'Inicia sesión.']) {
    assert.equal(classifyFlowSignal(text), null);
  }
});

test('Flow comunica únicamente esperas explícitas de reintento, sin usar la duración del clip', () => {
  assert.equal(classifyFlowSignal('Actividad inusual. Vuelve a intentarlo en 3 minutos.').retryAfterMs, 180000);
  assert.equal(classifyFlowSignal('Rate limited. Please retry after 30 seconds.').retryAfterMs, 30000);
  assert.equal(classifyFlowSignal('Quota exceeded. Try again in 2 hours.').retryAfterMs, 7200000);
  assert.equal(classifyFlowSignal('Actividad inusual. Espera 90 segundos.').retryAfterMs, 90000);
  assert.equal(classifyFlowSignal('Video de 5 segundos. Actividad inusual.').retryAfterMs, undefined);
  assert.equal(classifyFlowSignal('Generando, espera 10 segundos.'), null);
});

// Execute the same serialized reader as CDP, entirely offline.
function fixture({ cards = [], alerts = [], editor = true, body = '' } = {}) {
  const tiles = cards.map(({ text, prompt, ready }, i) => ({
    innerText: text,
    getAttribute: key => ({ 'data-tile-id': String(i + 1), 'data-state': ready ? 'ready' : null, 'data-prompt': prompt })[key],
    querySelectorAll: () => [],
    querySelector: () => null,
  }));
  const notices = alerts.map(({ text, inside, hidden }) => ({
    innerText: text,
    closest: selector => inside && selector.includes(inside) ? {} : null,
    getBoundingClientRect: () => ({ width: 100, height: hidden ? 0 : 25 }),
  }));
  return {
    evaluate: (fn, arg) => vm.runInNewContext(`(${fn.toString()})(arg)`, {
      arg, window: { location: {} },
      document: {
        body: { innerText: body },
        querySelector: selector => editor && selector.includes('flow-prompt-box') ? {} : null,
        querySelectorAll: selector => selector === arg.tileSel ? tiles : selector.includes('flow-credit-banner') ? notices : [],
      },
    }),
  };
}

test('Flow separa advertencias de tarjeta, alertas globales y diálogos del guion', async () => {
  const page = fixture({
    body: 'Too many requests',
    alerts: [
      { text: 'Actividad inusual', inside: 'flow-tile-container' },
      { text: 'Rate limit', inside: '[contenteditable="true"]' },
      { text: 'Too many requests', hidden: true },
    ],
    cards: [
      { text: 'No se pudo generar. Detectamos actividad inusual.' },
      { text: 'Too many requests' },
      { text: 'Unusual activity', ready: true },
      { text: 'No se pudo generar este video por una posible infracción de política. No reenviar.' },
      { text: '30% [Scene 02 of 09] Try again later.' },
      { text: 'Generando. Diga “cuota agotada”', prompt: 'Diga “cuota agotada”' },
    ],
  });
  const snap = await listVideoTilesSnapshot(page);
  assert.equal(snap.signal, null);
  assert.equal(snap.rateLimited, false);
  assert.equal(await inspectFlowAlertError(page), null);
  const [activity, rate, ready, rejected, scene, prompt] = snap.tiles;
  assert.equal(activity.signal.code, 'FLOW_UNUSUAL_ACTIVITY');
  assert.equal(activity.tileRateLimited, false);
  assert.equal(activity.policyRejected, false);
  assert.equal(rate.tileRateLimited, true);
  assert.equal(ready.hasReadyVideo, true);
  assert.equal(rejected.policyRejected, true);
  assert.equal(rejected.policyForbidsRetry, true);
  for (const tile of [ready, rejected, scene, prompt]) assert.equal(tile.signal, null);
});

test('Flow detiene el envío con el mismo aviso y la misma espera que detecta el sondeo', async () => {
  const page = fixture({ alerts: [
    { text: 'Cuota agotada. Inténtalo de nuevo en 4 horas.' },
    { text: 'Actividad inusual. Inténtalo de nuevo en 2 minutos.' },
  ] });
  const snap = await listVideoTilesSnapshot(page);
  assert.equal(snap.rateLimited, false);
  assert.deepEqual(await inspectFlowAlertError(page), snap.signal);
  assert.equal(snap.signal.otherSignals[0].code, 'FLOW_QUOTA_EXHAUSTED');
  assert.equal(snap.signal.otherSignals[0].retryAfterMs, 14400000);
  await assert.rejects(waitForSubmitButtonReady(page), { code: 'FLOW_UNUSUAL_ACTIVITY', cooldownReason: 'actividad', retryAfterMs: 120000 });
  const outage = fixture({ editor: false, body: 'Service unavailable. Try again later.' });
  assert.equal((await inspectFlowAlertError(outage)).code, 'FLOW_SERVICE_UNAVAILABLE');
  const blocked = fixture({ editor: false, body: 'Iniciar sesión. Detectamos actividad inusual.' });
  assert.equal((await listVideoTilesSnapshot(blocked)).pageSecurityStatus, 'logged_out');
  assert.equal((await inspectFlowAlertError(blocked)).code, 'FLOW_UNUSUAL_ACTIVITY');
});
