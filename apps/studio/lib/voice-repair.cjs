'use strict';

// Only the coordinator can propose a replacement of a sealed narration. The
// episode and the studio's source blocks remain read-only throughout audition.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { approval, rejectedSegments } = require('./voice-alignment.cjs');

const hash = (bytes, copy = '') => createHash('sha256').update(bytes).update(copy).digest('hex');
const phrase = text => String(text).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function read(root, name) {
  const base = fs.realpathSync(root);
  const file = path.resolve(base, name);
  if (!file.startsWith(base + path.sep) || fs.realpathSync(file) !== file) {
    throw new Error('Ruta de revisión de voz inválida.');
  }
  return fs.readFileSync(file);
}

function inspect({ project, projectsRoot, episodesRoot, dataDir, repairFile, resolveVoice }) {
  const projectDir = path.join(projectsRoot, project.id);
  const relative = path.join(project.id, 'work', 'voice-repair.json');
  if (path.resolve(repairFile) !== path.resolve(projectsRoot, relative)) {
    throw new Error('Se requiere el diagnóstico de voz del proyecto activo.');
  }
  const request = JSON.parse(read(projectsRoot, relative));
  const { episodeId, sourceSha256, defects } = request;
  const manifest = JSON.parse(read(projectsRoot, path.join(project.id, 'manifest.json')));
  const cal = project.calibration;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(episodeId) || manifest.episodeId !== episodeId ||
      manifest.id !== project.id || manifest.imported || manifest.revision !== cal?.revision ||
      cal?.status !== 'ready' || !Array.isArray(defects) || !defects.length) {
    throw new Error('El diagnóstico no corresponde al episodio activo.');
  }
  const episode = name => read(episodesRoot, path.join(episodeId, name));
  const clockBytes = episode('data/voice-clock.json');
  const clock = JSON.parse(clockBytes);
  const technical = JSON.parse(episode('data/technical.json'));
  const script = episode('data/script.txt').toString('utf8');
  const approved = approval(projectDir, project.scriptText);
  if (!approved || script !== approved.original ||
      (approved.presenter === false || approved.selectivePresenter) !== (cal.calibrationPolicy?.packingMode === 'voice-only') ||
      cal.fingerprint !== hash(JSON.stringify([project.scriptText, project.voiceId]))) {
    throw new Error('El guion o la voz del episodio ya no corresponden a la aprobación.');
  }
  if (clock.source.sha256 !== sourceSha256 || technical.source.sha256 !== sourceSha256 ||
      clock.source.durationMs !== technical.source.durationMs ||
      !isDeepStrictEqual(clock.words, technical.words) || !isDeepStrictEqual(clock.segments, technical.segments) ||
      hash(episode('source/master.wav')) !== sourceSha256 ||
      !/^tts_voz_ciro_[\w.-]+\.wav$/.test(project.masterWavFileName) ||
      hash(read(dataDir, project.masterWavFileName)) !== sourceSha256) {
    throw new Error('La voz sellada o su reloj cambiaron.');
  }
  if (fs.existsSync(path.join(episodesRoot, episodeId, 'data/alignment.json'))) {
    const derived = JSON.parse(episode('data/alignment.json'));
    if (derived.verified !== true || derived.sourceSha256 !== sourceSha256 ||
        derived.clockSha256 !== hash(clockBytes) || !isDeepStrictEqual(clock.segments, derived.segments) ||
        !isDeepStrictEqual(clock.words.map(w => [w.id, w.text]), derived.words.map(w => [w.id, w.text]))) {
      throw new Error('La alineación derivada ya no corresponde a la voz sellada.');
    }
    clock.words = derived.words;
  }
  if (clock.segments.length !== cal.scenes.length || cal.plan?.bloques?.length !== cal.scenes.length ||
      clock.words.map(w => w.text).join(' ') !== script.trim().split(/\s+/u).join(' ')) {
    throw new Error('Los bloques no corresponden al guion sellado.');
  }
  let first = 0;
  for (const [i, s] of cal.scenes.entries()) {
    const block = cal.plan.bloques[i];
    const segment = clock.segments[i];
    const copy = s.calibratedBlock.copy_bloque;
    const last = first + copy.trim().split(/\s+/u).length - 1;
    if (s.status !== 'ready' || !/^calibration_[\w.-]+\.wav$/.test(s.wavFileName) ||
        hash(read(dataDir, s.wavFileName), copy) !== s.audioRevision ||
        block.copy_bloque !== copy || clock.words[first]?.id !== segment.firstWordId ||
        clock.words[last]?.id !== segment.lastWordId ||
        phrase(copy) !== phrase(clock.words.slice(first, last + 1).map(w => w.text).join(' ')) ||
        resolveVoice(block.registro_voz || block.emocion_principal || 'normal', project.voiceId).voiceId !== s.calibratedBlock.voice_id_usado) {
      throw new Error('Cambió el bloque de origen ' + (i + 1) + '.');
    }
    first = last + 1;
  }
  if (first !== clock.words.length) throw new Error('Faltan palabras en los bloques de origen.');
  const affected = selectBlocks(clock, defects);
  const spent = project.pendingVoiceRepair?.revision === cal.revision ? project.pendingVoiceRepair.attempts : 0;
  const attempts = Math.max(spent, manifest.voiceRepair?.attempts ?? 0);
  if (!Number.isInteger(attempts) || attempts < 0) throw new Error('Contador de revisión de voz inválido.');
  const marker = {previousEpisodeId: episodeId, sourceSha256, affected, attempts};
  return { marker, manifest, signature: hash(JSON.stringify([request, manifest, clock, cal])) };
}

// The independent critic and the synthesizer must agree on the same words
// before saving a pending repair. Neither step can reinterpret the script.
function selectBlocks(clock, defects) {
  const index = new Map(clock.words.map((word, i) => [word.id, i]));
  const copies = clock.segments.map(({firstWordId, lastWordId}) =>
    clock.words.slice(index.get(firstWordId), index.get(lastWordId) + 1).map(w => w.text).join(' '));
  const affected = new Set();
  for (const { start, end, expected, heard } of defects) {
    if (!(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start < end &&
          end <= clock.source.durationMs / 1000 + 0.04 && typeof expected === 'string' &&
          phrase(expected) && typeof heard === 'string' && heard.trim() && phrase(expected) !== phrase(heard))) {
      throw new Error('Se necesita una discrepancia de voz localizada y confirmada.');
    }
    // A listening interval may overlap a neighbouring take. Preserve that take
    // when only the other one contains the quoted phrase.
    const timed = rejectedSegments(clock, [{start, end}]);
    const contains = text => (' ' + phrase(text) + ' ').includes(' ' + phrase(expected) + ' ');
    const nearby = clock.words.filter(w => w.startMs < end * 1000 + 200 && w.endMs > start * 1000 - 200);
    if (!contains(nearby.map(w => w.text).join(' '))) {
      throw new Error('La frase denunciada no corresponde al intervalo del guion.');
    }
    const quoted = timed.filter(i => contains(copies[i]));
    if (!quoted.length && !contains(timed.map(i => copies[i]).join(' '))) {
      throw new Error('La cita no pertenece a los bloques indicados.');
    }
    for (const index of quoted.length ? quoted : timed) affected.add(index);
  }
  return [...affected].sort((a, b) => a - b);
}

module.exports = { inspect };

if (require.main === module) {
  try {
    const {clock, defects} = JSON.parse(fs.readFileSync(0, 'utf8'));
    selectBlocks(clock, defects);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
