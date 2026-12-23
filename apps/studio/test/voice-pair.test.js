const test = require('node:test');
const assert = require('node:assert/strict');
const validate = require('../lib/voice-pair.cjs');
test('Valida límites, silencio y duplicados antes de enviar a Gemini', () => {
  const clip = (durationSec, value) => ({durationSec, floatSamples:[value], cleanWavBuf: Buffer.from([value])});
  const consent = clip(8, 1);
  for (const t of [10,30]) assert.equal(validate(clip(t,2),consent),null);
  for (const t of [9,31]) assert.match(validate(clip(t,2),consent),/10 y 30/);
  assert.match(validate(clip(15,2),clip(8,0)),/silencio/);
  const source = clip(15,1);
  assert.match(validate(source,source),/distintas/);
});
