// Only the spoken copy changes. Scripts and captions retain brand spelling.
const defaults = new Map([['xurphub', 'Sure Hub']]);
const byVoice = new Map([
  ['voice_vlep7gug981e', new Map([['xurphub', 'Shúr Hub']])], // Ciro
]);

function applyBrandPronunciation(text, voiceId) {
  const overrides = byVoice.get(voiceId);
  return text.replace(/[\p{L}\p{M}\p{N}_]+/gu, word => {
    const key = word.toLowerCase();
    return overrides?.get(key) ?? defaults.get(key) ?? word;
  });
}

module.exports = {applyBrandPronunciation};
