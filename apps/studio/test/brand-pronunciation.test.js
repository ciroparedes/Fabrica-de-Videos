const test = require('node:test');
const assert = require('node:assert/strict');
const {applyBrandPronunciation} = require('../lib/brand-pronunciation.cjs');

test('pronounces repeated brand names regardless of case or punctuation', () => {
  assert.equal(applyBrandPronunciation('¿XurpHub? ¡XURPHUB! Con xurphub.'),
    '¿Sure Hub? ¡Sure Hub! Con Sure Hub.');
});
test('does not change other words or an already phonetic spelling', () => {
  const text = 'Sure Hub, miXurpHub, XurpHub2, XurpHubPerú, ñXurpHub.';
  assert.equal(applyBrandPronunciation(text), text);
});
test('uses the approved spelling for each speaker', () => {
  assert.equal(applyBrandPronunciation('XurpHub.', 'voice_vlep7gug981e'), 'Shúr Hub.');
  assert.equal(applyBrandPronunciation('XURPHUB.', 'voice_ptdv6omyvuoo'), 'Sure Hub.');
});
