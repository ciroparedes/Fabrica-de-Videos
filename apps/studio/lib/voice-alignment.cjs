'use strict';

// The phonetic model is local. Recheck the actual, mastered PCM and keep immutable word IDs.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const phonetic = require('./phonetic-align-worker.cjs');
const { workflowRequest, narrativeProfile } = require('../../../packages/core/editorial.cjs');

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const tokens = text => String(text || '').trim().split(/\s+/).filter(Boolean);

function approval(projectDir, text) {
  const dir = path.join(projectDir, '00-guion');
  const draft = path.join(dir, 'script-draft.md');
  const brief = path.join(dir, 'brief.json');
  if (!fs.existsSync(draft) && !fs.existsSync(brief)) return null;
  const original = fs.existsSync(draft) && fs.readFileSync(draft, 'utf8');
  if (!original || !text.trim() || original.trim() !== text.trim()) {
    throw Object.assign(new Error('La locución no coincide con el guion aprobado.'), { code: 'VOICE_SCRIPT_MISMATCH', statusCode: 409 });
  }
  const story = fs.existsSync(brief) ? JSON.parse(fs.readFileSync(brief, 'utf8')) : {};
  const { presenter } = story;
  // Earlier episodes built the Flow track during TTS. New ones choose the
  // appearances after alignment, keeping speech independent from Flow.
  const id = path.basename(projectDir), opts = {projectsRoot:path.dirname(projectDir)};
  const audiovisual = !story.manualScript && narrativeProfile(id, opts)?.audiovisual === true;
  const request = (presenter === true || audiovisual) && workflowRequest(id, opts);
  if (presenter === true && request?.presenter === false) throw new Error('El encargo excluye al presentador.');
  const selectivePresenter = request?.presenterVersion === 1;
  const approved = { original, presenter, selectivePresenter };
  if (audiovisual && !request?.reuseVoice && (presenter === false || selectivePresenter)) {
    approved.creativeAudition = request?.delivery === 'creative';
    const plan = (story.storyBeats || []).filter(b => b.durationMs > 0)
      .map(({id, afterWord, durationMs}) => ({id, afterWord, durationMs}))
      .sort((a,b) => a.afterWord - b.afterWord);
    const count = tokens(original).length;
    if (plan.some((b,i) => !b.id || !Number.isSafeInteger(b.afterWord) || b.afterWord < 0 ||
        b.afterWord > count || b.afterWord === plan[i-1]?.afterWord || !Number.isSafeInteger(b.durationMs))) {
      throw new Error('Las pausas no corresponden al guion aprobado.');
    }
    if (plan.length) {
      approved.pausePlan = plan;
      approved.pausePlanSha256 = sha(JSON.stringify(plan.map(b => [b.id, b.afterWord, b.durationMs])));
    }
  }
  return approved;
}

// Flow can split a sentence and change terminal punctuation or initial case. Never ignore digits,
// internal separators, signs or words, and keep the approved spelling in the canonical word map.
function checkedTokens(script, actual) {
  const expected = tokens(script);
  const spoken = s => s.normalize('NFC').toLocaleLowerCase('es').replace(/[.,:;]+$/u, '');
  if (!expected.length || actual.length !== expected.length || expected.some((t, i) => spoken(t) !== spoken(actual[i]))) {
    throw new Error('El texto de los bloques de voz difiere del guion aprobado.');
  }
  return expected;
}

function diagnose(samples, rate, words) {
  const issues = [];
  const duration = Math.round(samples.length * 1000 / rate);
  const at = ms => Math.round(ms * rate / 1000);
  function rms(from, to) {
    let energy = 0;
    const a = Math.max(0, at(from)), b = Math.min(samples.length, at(to));
    for (let i = a; i < b; i++) energy += samples[i] ** 2;
    return Math.sqrt(energy / Math.max(1, b - a));
  }
  let cursor = 0;
  for (let i = 0; i <= words.length; i++) {
    const w = words[i];
    const start = w ? w.startMs : duration;
    if (w && (!Number.isInteger(start) || !Number.isInteger(w.endMs) || start < 0 || start >= w.endMs ||
        w.endMs > duration || (i && start < words[i - 1].startMs))) {
      throw new Error('Tiempos incompatibles con el WAV en ' + w.id);
    }
    if (start - cursor >= 400) {
      let voiced = 0;
      for (let t = cursor; t + 20 <= start; t += 20) {
        if (rms(t, t + 20) >= 10 ** (-37 / 20)) voiced += 20;
      }
      if (voiced >= 260) issues.push({ index: Math.min(i, words.length - 1), reason: 'unmarkedSpeech', startMs: cursor, endMs: start });
    }
    if (!w) break;
    if (rms(start, w.endMs) <= 1e-4 || w.endMs - start < 5) {
      issues.push({ index: i, reason: 'noSignal', startMs: start, endMs: w.endMs });
    }
    cursor = Math.max(cursor, w.endMs);
  }
  return issues;
}

// A reservation belongs to a take with words. Recover its edges from absolute
// sample/frame positions, never from a sum of rounded scene milliseconds.
function pauseWindows(scenes, plan) {
  const boundaries = new Map([[0, 0]]);
  let count = 0, frames = 0;
  for (const scene of scenes) {
    count += tokens(scene.copy).length;
    frames += scene.frame_count_24fps;
    boundaries.set(count, frames);
  }
  const ms = frame => Math.round(frame * 1000 / 24);
  return plan.map(({id, afterWord, durationMs}) => {
    const size = Math.ceil(durationMs * 24 / 1000);
    const end = afterWord === 0 ? size : boundaries.get(afterWord);
    if (!Number.isSafeInteger(end)) throw new Error('Falta el corte de voz de la pausa ' + id);
    return {id, afterWord, startMs:ms(end - size), endMs:ms(end)};
  });
}

async function verifyMaster({ wavBuf, scriptText, clock, scenes, pausePlan, worker = phonetic }) {
  const sourceSha256 = sha(wavBuf);
  const { samples, sampleRate } = phonetic.extractPcmFloatFromWav(wavBuf);
  const duration = Math.round(1000 * samples.length / sampleRate);
  if (clock && (clock.source.sha256 !== sourceSha256 || Math.abs(duration - clock.source.durationMs) > 1)) {
    throw new Error('El reloj no corresponde al máster de voz.');
  }
  const expected = checkedTokens(scriptText,
    clock ? clock.words.map(w => w.text) : scenes.flatMap(sc => tokens(sc.copy)));
  const pauses = clock ? clock.pauses || [] : pausePlan?.length ? pauseWindows(scenes, pausePlan) : [];
  const reserved = new Map();
  const sampleAtFrame = ms => Math.round(Math.round(ms * 24 / 1000) * sampleRate / 24);
  for (const pause of pauses) {
    const {afterWord, startMs, endMs} = pause;
    if (!Number.isSafeInteger(afterWord) || afterWord < 0 || afterWord > expected.length ||
        reserved.has(afterWord) || !(0 <= startMs && startMs < endMs && endMs <= duration) ||
        samples.subarray(sampleAtFrame(startMs), sampleAtFrame(endMs)).some(Boolean)) {
      throw new Error('El máster no conserva la pausa de voz ' + pause.id);
    }
    reserved.set(afterWord, pause);
  }
  const words = clock ? clock.words.map(w => ({ ...w })) : [];
  const segments = clock ? clock.segments || [] : [];
  const repairs = [];
  const windows = [];
  const lowConfidence = [], scores = [], uncertainWords = [], refinements = [];
  async function align(first, last, startMs, endMs, repair = false, focus = null) {
    // An acoustic repair can reopen several takes. Never align across a
    // deliberate gap, even if an adjacent short word has a weak score.
    for (const [edge, pause] of reserved) {
      if (edge > first && edge < last) {
        if (focus === null || focus < edge) await align(first, edge, startMs, pause.startMs, repair, focus);
        if (focus === null || focus >= edge) await align(edge, last, pause.endMs, endMs, repair, focus);
        return;
      }
    }
    if (reserved.has(first)) startMs = Math.max(startMs, reserved.get(first).endMs);
    if (reserved.has(last)) endMs = Math.min(endMs, reserved.get(last).startMs);
    if (worker === phonetic && (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1' || !worker.resolveAlignmentPaths().alignReady)) {
      throw new Error('Se necesita el alineador local wav2vec2 para verificar la locución contra el máster.');
    }
    const t0 = Math.round(startMs * sampleRate / 1000);
    const request = {
      samples: samples.subarray(t0, Math.round(endMs * sampleRate / 1000)), sampleRate,
      copyText: expected.slice(first, last).join(' '), strict: true,
    };
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // A worker restarted after a timeout must reload the local model. Give
        // that retry more time on the same PCM, without requesting another take.
        result = await worker.alignSinglePhoneticAsync({...request, timeoutMs: attempt ? 180000 : 60000});
        break;
      } catch (error) {
        if (attempt === 0 && /timed out|worker exited|EPIPE/i.test(error.message)) continue;
        throw new Error(`Falló el alineador local en ${startMs}–${endMs} ms. ${error.message}`, {cause:error});
      }
    }
    const aligned = result?.words;
    const confidentWords = aligned?.filter(w => w.score >= 0.25).length || 0;
    const weak = confidentWords < Math.ceil((last - first) / 2);
    if (!aligned || aligned.length !== last - first || (weak && repair)) {
      throw new Error('Alineación fonética local insuficiente en ' + startMs + '–' + endMs + ' ms. Comprueba el máster y el modelo wav2vec2.');
    }
    windows.push({ startMs, endMs, firstWordId: words[first].id, lastWordId: words[last - 1].id, confidentWords });
    aligned.forEach((w, j) => {
      const index = first + j;
      if (focus !== null && (index !== focus || !(w.score > scores[index]))) return;
      const item = words[first + j];
      const a = startMs + Math.round(w.start * 1000);
      const b = Math.min(endMs, startMs + Math.round(w.end * 1000));
      if (focus !== null && (a < words[index - 1].endMs || b > words[index + 1].startMs)) return;
      scores[index] = w.score;
      item.startMs = a;
      item.endMs = b;
      if (weak && !(w.score >= 0.25)) lowConfidence.push({ index: first + j, reason: 'lowConfidence', startMs: item.startMs, endMs: item.endMs });
    });
  }
  if (!clock) {
    let cursor = 0;
    for (const [i, scene] of scenes.entries()) {
      const first = words.length;
      const last = first + tokens(scene.copy).length;
      if (first === last) throw new Error('Bloque de locución vacío.');
      for (let j = first; j < last; j++) words.push({ id: 'w' + String(j + 1).padStart(6, '0'), text: expected[j] });
      segments.push({ id: 's' + (i + 1), firstWordId: words[first].id, lastWordId: words[last - 1].id });
      const start = Math.round(cursor);
      cursor += scene.frame_count_24fps ? scene.frame_count_24fps * 1000 / 24 : Number(scene.duracion_seg) * 1000;
      await align(first, last, start, i === scenes.length - 1 ? duration : Math.round(cursor));
    }
  }

  const diagnostics = [...diagnose(samples, sampleRate, words), ...lowConfidence].sort((a, b) => a.index - b.index);
  // A displaced phrase can affect subsequent anchors. Reopen the affected span with
  // neighbours for acoustic context, bounded in size even on multi-minute episodes.
  const affected = [];
  for (const { index } of diagnostics) {
    const first = Math.max(0, index - 16), last = Math.min(words.length, index + 24);
    const prev = affected.at(-1);
    if (prev && first <= prev.last && last - prev.first <= 80) prev.last = last;
    else affected.push({ first, last });
  }
  for (const { first, last } of affected) {
    const start = first ? Math.floor((words[first - 1].endMs + words[first].startMs) / 2) : 0;
    const end = last < words.length ? Math.ceil((words[last - 1].endMs + words[last].startMs) / 2) : duration;
    await align(first, last, start, end, true);
    repairs.push(windows.at(-1));
  }
  // A one-letter connector beside a pause can be attached to the wrong side of the gap.
  // Compare two acoustic contexts without changing its already aligned neighbours.
  for (let i = 1; i + 1 < words.length; i++) {
    const w = words[i];
    if (w.text.length !== 1 || w.endMs - w.startMs > 80 || !(scores[i] < 0.25)) continue;
    if (Math.max(w.startMs - words[i - 1].endMs, words[i + 1].startMs - w.endMs) < 200) continue;
    const first = Math.max(0, i - 8), last = Math.min(words.length, i + 9);
    const start = first ? Math.round((words[first-1].endMs + words[first].startMs) / 2) : 0;
    const end = last < words.length ? Math.round((words[last-1].endMs + words[last].startMs) / 2) : duration;
    const old = {startMs:w.startMs, endMs:w.endMs, score:scores[i]};
    await align(first, last, start, end, true, i);
    repairs.push(windows.at(-1));
    if (scores[i] < 0.25 || Math.abs(old.startMs - w.startMs) >= 120) {
      uncertainWords.push({id:w.id, text:w.text, startMs:w.startMs, endMs:w.endMs, score:scores[i], alternative:old});
    }
  }
  // Blank CTC frames can extend the last token over a pause. Retain the release
  // of the word, including quiet final consonants, and keep silence out of its cue.
  for (const [index, w] of words.entries()) {
    if (w.endMs - w.startMs < 200) continue;
    let last = w.endMs, quietMs = 0;
    const adjacent = words[index + 1]?.startMs - w.endMs <= 60;
    for (let t = w.endMs; t - w.startMs >= 10; t -= 10) {
      const a = Math.round((t - 10) * sampleRate / 1000), b = Math.round(t * sampleRate / 1000);
      let sum = 0;
      for (let n = a; n < b; n++) sum += samples[n] ** 2;
      const power = sum / (b - a);
      // One CTC step at the edge can contain the onset of the following word.
      // It is only excluded if a substantial quiet interval precedes it.
      if (power > 10 ** (-36 / 10) && !(adjacent && w.endMs - t < 20)) break;
      quietMs = power <= 1e-5 ? quietMs + 10 : 0;
      // A quiet breath following at least 200 ms of silence belongs to the pause.
      if (quietMs >= 200 || (t === last && quietMs)) last = t - 10;
    }
    if (last - w.startMs >= 40 && w.endMs - last >= 160) {
      refinements.push({id:w.id, previousEndMs:w.endMs, endMs:last + 30});
      w.endMs = last + 30;
    }
  }
  const remaining = diagnose(samples, sampleRate, words);
  if (remaining.length) {
    const issue = remaining[0];
    throw new Error('La señal del máster sigue sin alinear en ' + issue.startMs + '–' + issue.endMs + ' ms (' + issue.reason + ').');
  }
  for (const {id, afterWord, startMs, endMs} of pauses) {
    if (words[afterWord - 1]?.endMs > startMs || words[afterWord]?.startMs < endMs) {
      throw new Error('Una palabra invade la pausa de voz ' + id);
    }
  }
  return { verified: true, sourceSha256, words, segments, diagnostics, repairs, windows, uncertainWords, refinements,
    ...(pauses.length && {pauses}) };
}

function reviewEnabled() {
  return process.env.FABRICA_WORKFLOW_VOICE_REVIEW === 'codex';
}

async function listen(wavBuf, scriptText) {
  const {execFile} = require('node:child_process');
  const execute = require('node:util').promisify(execFile);
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fabrica-audition-'));
  try {
    fs.writeFileSync(path.join(folder, 'voice.wav'), wavBuf);
    fs.writeFileSync(path.join(folder, 'script.txt'), scriptText);
    const program = path.resolve(__dirname, '../../../packages/production/voice_audition.py');
    const {stdout} = await execute('python3', ['-B', program, folder], {maxBuffer: 8 * 1024 * 1024});
    const report = JSON.parse(stdout);
    if (!report.reviewer || report.sourceSha256 !== sha(wavBuf) || !report.videoReads?.length ||
        !Array.isArray(report.defects) || report.approved !== (report.defects.length === 0)) {
      throw new Error('La revisión nativa no acredita esta toma de voz.');
    }
    return report;
  } finally {
    fs.rmSync(folder, {recursive:true, force:true});
  }
}

function rejectedSegments(alignment, defects, matchQuote = false) {
  const words = new Map(alignment.words.map(w => [w.id, w]));
  const affected = new Set();
  for (const defect of defects) {
    const from = 1000 * defect.start, to = 1000 * defect.end;
    const matches = alignment.segments.map((segment, i) => ({
      i, first: words.get(segment.firstWordId).startMs, last: words.get(segment.lastWordId).endMs,
    })).filter(s => s.first < to && s.last > from);
    if (!matches.length) throw new Error('El problema de locución no corresponde a ningún bloque calibrado.');
    // A listener can include context from the preceding or following take
    // in the interval. Limit creative retakes to the quoted words.
    if (matchQuote) {
      const clean = s => s.normalize('NFC').toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      const quote = tokens(defect.expected).map(clean);
      const nearby = matches.flatMap(({i}) => {
        const segment = alignment.segments[i];
        const first = alignment.words.indexOf(words.get(segment.firstWordId));
        const last = alignment.words.indexOf(words.get(segment.lastWordId));
        return alignment.words.slice(first, last+1).map(w => ({text:clean(w.text), i}));
      });
      const hits = nearby.flatMap((_, i) => quote.every((s,j) => nearby[i+j]?.text === s) ? [i] : []);
      if (!quote.length || !hits.length) throw new Error('La cita no corresponde a la toma señalada.');
      for (const hit of hits) for (const row of nearby.slice(hit, hit + quote.length)) affected.add(row.i);
    } else {
      for (const item of matches) affected.add(item.i);
    }
  }
  return [...affected];
}

// Creative listening is advisory. Only an aligned, audible replacement with
// fewer confirmed defects can supersede a saved take. An interruption must
// never discard that take or give a retry its budget back.
async function reviewCreative({result, alignment, scriptText, state, persist, retry, audition = listen}) {
  const inspect = async candidate => {
    const digest = candidate.alignment.sourceSha256;
    const prior = state.reports.find(r => r.sourceSha256 === digest);
    if (prior) return prior;
    const report = await audition(candidate.result.cleanContinuousWavBuf, scriptText);
    state.reports.push(report);
    return report;
  };
  let best = {result, alignment};
  let report = state.reports.find(r => r.sourceSha256 === alignment.sourceSha256);
  if (state.completedSha256 !== alignment.sourceSha256) {
    const warnings = [];
    if (!report) {
      try { report = await inspect(best); }
      catch { warnings.push('No se pudo verificar la pronunciación mediante escucha independiente.'); }
      persist();
    }
    while (report && !report.approved && state.attempts < 2) {
      let affected;
      try { affected = rejectedSegments(best.alignment, report.defects, true); }
      catch {
        warnings.push('No se pudo localizar el defecto de pronunciación en una toma de voz.');
        break;
      }
      state.attempts++;
      persist();
      let candidate;
      try { candidate = await retry(affected, state.attempts); }
      catch {
        warnings.push('Se descartó una repetición de voz que no pudo sintetizarse o alinearse.');
        continue;
      }
      let next;
      try { next = await inspect(candidate); }
      catch {
        warnings.push('La nueva toma no pudo comprobarse. Se conservó la mejor toma escuchada.');
        break;
      }
      if (next.defects.length < report.defects.length) {
        candidate.commit();
        best = candidate;
        report = next;
      }
      persist();
    }
    for (const d of report?.defects || []) {
      warnings.push('Posible error de pronunciación en ' + d.start + '–' + d.end +
        ' s. Se esperaba «' + d.expected + '» y se oyó «' + d.heard + '».');
    }
    state.warnings = [...new Set(warnings)];
    state.completedSha256 = best.alignment.sourceSha256;
    persist();
  }
  // A promoted creative cut still requires strict proof from the selected
  // WAV. Never pass off a failed or unavailable audition as approval.
  if (report?.approved) best.alignment.auditions = [report];
  if (state.warnings?.length) best.alignment.voiceWarnings = state.warnings;
  return best;
}

module.exports = { approval, verifyMaster, diagnose, reviewEnabled, listen, rejectedSegments, reviewCreative };
if (require.main === module) {
  (async () => {
    if (process.argv[2] !== '--episode' || !process.argv[3]) throw new Error('Falta --episode CARPETA');
    const root = fs.realpathSync(process.argv[3]);
    const read = name => {
      const file = path.join(root, name);
      if (fs.realpathSync(file) !== file) throw new Error('No se admite un enlace de entrada.');
      return fs.readFileSync(file);
    };
    const report = await verifyMaster({
      wavBuf: read('source/master.wav'),
      clock: JSON.parse(read('data/voice-clock.json')),
      scriptText: read('data/script.txt').toString('utf8'),
    });
    process.stdout.write(JSON.stringify(report) + '\n');
  })().catch(error => {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }).finally(() => phonetic.shutdownPhoneticWorker());
}
