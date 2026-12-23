module.exports = function validateVoicePair(source, consent) {
  if (source.durationSec < 10 || source.durationSec > 30) {
    return 'La muestra debe durar entre 10 y 30 segundos. Graba otra toma completa.';
  }
  for (const [clip, label] of [[source, 'muestra'], [consent, 'grabación de consentimiento']]) {
    if (!clip.floatSamples.some(sample => Math.abs(sample) > 0.003)) {
      return `La ${label} está en silencio o tiene muy poco volumen.`;
    }
  }
  if (source.cleanWavBuf.equals(consent.cleanWavBuf)) return 'Usa dos grabaciones distintas.';
  return null;
};
