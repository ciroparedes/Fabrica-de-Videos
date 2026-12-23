'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const timing = require('../lib/scene-timing');
const ffmpegPath = require('ffmpeg-static');
const { masterVoicePcmBroadcast } = require('../lib/voice-mastering.cjs');
const SR = 24000;

function tone(seconds, amplitude = 0.15) {
  const out = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin(2 * Math.PI * 220 * i / SR);
  return out;
}
function sourceWave(seconds, amplitude = 0.15) {
  const out = new Float32Array(Math.round((seconds + 1) * SR));
  out.set(tone(seconds, amplitude), Math.round(0.3 * SR));
  return out;
}
function loadEngine(overrides = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const enrichSlice = source.slice(source.indexOf('function enrichFlowBlueprintWithVideoNames('), source.indexOf('function ensureSessionSceneWavsAndMeta('));
  const pcm = source.slice(source.indexOf('function extractPcmFloat('), source.indexOf('function sleep('));
  const engine = source.slice(source.indexOf("const sceneTiming = require('./lib/scene-timing');"), source.indexOf('// ============================================================================\n// FLOW VIDEO RETIMING'));
  const context = vm.createContext({
    SR, Buffer, Float32Array, ffmpegPath, masterVoicePcmBroadcast, require: (name) => name === './lib/scene-timing' ? timing : require(name),
    updateJobStatus() {}, normalizeEmotionRegisterKey: (key) => key || 'normal',
    resolveVoiceIdForRegister: (key) => ({ voiceId: 'test-voice', voiceName: 'Ciro', registerKey: key || 'normal', matchedRegister: true }),
    buildNaturalHumanStyleForScene: () => '', buildTaggedCopyForRegister: (text) => text,
    readLocalVoices: () => [],
    alignWordsInBufferSlice: () => [], extractReadableGoogleError: (error) => JSON.stringify(error),
    countSpokenSyllablesInText: (text) => ({ wordsCount: text.split(/\s+/).length, syllablesCount: text.split(/\s+/).length * 2 }),
    ...overrides,
  });
  vm.runInContext(pcm + '\n' + engine + '\n' + enrichSlice, context);
  return context;
}
const meta = (seconds = 4) => ({ copy_original_bloque: 'El sistema no cambia los datos.', copy_bloque: 'El sistema no cambia los datos.', duracion_objetivo_seg: seconds, duracion_fija: true, emocion_principal: 'normal' });

for (const duration of timing.ALLOWED_SECONDS) {
  test(`escena de ${duration}s se mide exacta, sin pausa añadida y sin acelerar`, () => {
    const trimmed = timing.trimExterior(sourceWave(duration - 0.165));
    const { samples, measurement } = timing.assembleScene(trimmed.samples, duration);
    assert.equal(samples.length, duration * SR);
    assert.ok(measurement.tailSeconds <= .5 && measurement.tailSeconds >= 0);
    assert.ok(measurement.startSeconds <= .075);
    assert.deepEqual(samples.slice(0, trimmed.samples.length), trimmed.samples);
  });
}
test('rechaza silencio, NaN y overflow sin recortar', () => {
  assert.equal(timing.trimExterior(new Float32Array(10000)).valid, false);
  assert.equal(timing.measureActivity(Float32Array.of(NaN)).valid, false);
  assert.throws(() => timing.assembleScene(tone(4.01), 4), /speech_overflow/);
  assert.throws(() => timing.assembleScene(tone(3.4), 4), /tail_too_long/);
});
test('límite de 0,5s incluye el margen de protección, no solo ceros añadidos', () => {
  const exact = new Float32Array(4 * SR); exact.set(tone(3.5));
  assert.equal(timing.checkScene(exact, 4).valid, true);
  assert.equal(timing.checkScene(exact, 4).tailSeconds, .5);
  const tooShort = new Float32Array(4 * SR); tooShort.set(tone(3.49));
  assert.equal(timing.checkScene(tooShort, 4).valid, false);
});
test('conserva pausas internas y finales de voz suave', () => {
  const source = sourceWave(3.835);
  source.fill(0, Math.round(1.3 * SR), Math.round(1.9 * SR));
  const soft = tone(.2, .004);
  source.set(soft, Math.round((.3 + 3.835 - .2) * SR));
  const trimmed = timing.trimExterior(source);
  assert.ok(trimmed.activityEndSample / SR > 3.85);
  assert.equal(trimmed.samples.length, trimmed.endSample - trimmed.startSample);
  assert.deepEqual(trimmed.samples, source.slice(trimmed.startSample, trimmed.endSample));
});
test('descarta ruido residual del vocoder (-60 dBFS) y micro-clics aislados tras silencio', () => {
  const source = new Float32Array(Math.round(8.2 * SR));
  source.set(tone(7.6, 0.15), Math.round(0.1 * SR));
  source.set(tone(0.5, 0.0008), Math.round(7.7 * SR));
  source.set(tone(0.015, 0.002), Math.round(8.05 * SR));
  const trimmed = timing.trimExterior(source);
  const check = timing.checkScene(trimmed.samples, 8, SR, false);
  assert.equal(check.valid, true);
  assert.ok(check.tailSeconds >= 0.3 && check.tailSeconds <= 0.45);
});
test('JSON preserva duración explícita literal sin llamadas LLM', async () => {
  const ctx = loadEngine({ synthesizeSegmentCached: async () => ctx.encodeWavBuf(sourceWave(5.75)) });
  const plan = await ctx.analyzeAndAdaptCopyIntoTimedBlocks('mock', JSON.stringify({ clips: [{ duracion_ms: 6000, texto_literal: 'El sistema funciona.' }] }));
  assert.equal(plan.bloques[0].duracion_fija, true); assert.equal(plan.bloques[0].duracion_objetivo_seg, 6);
  await assert.rejects(() => ctx.analyzeAndAdaptCopyIntoTimedBlocks('mock', JSON.stringify({ clips: [{ duracion_ms: 4200, texto_literal: 'El sistema funciona.' }] })), /duración inválida/);
});
test('un bloque rechazado pide audio nuevo aunque existan una toma previa y caché de voz', async () => {
  const calls = [];
  const ctx = loadEngine({synthesizeSegmentCached: async (...args) => {
    calls.push(args);
    return ctx.encodeWavBuf(sourceWave(3.835));
  }});
  const candidate = {measured:{valid:true}, cleanCut:true, voiceId:'test-voice'};
  await ctx.buildMasterBlueprintAndWavs({
    apiKey:'mock', rawScriptText:'', resumePlan:{tema:'QA', bloques:[meta()], _audioFirstCandidates:[candidate]},
    resumeScenes:[{status:'pending', freshVoiceTake:true}],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][3], meta().copy_bloque);
  assert.equal(calls[0][5].bypassCache, true);
});
test('resume conserva escena válida, guarda resultado pendiente y bloquea blueprint', async () => {
  let ttsCalls = 0;
  const ctx = loadEngine({ synthesizeSegmentCached: async () => { ttsCalls++; throw new Error('API indisponible'); } });
  const validWave = timing.assembleScene(timing.trimExterior(sourceWave(3.835)).samples, 4).samples;
  const saved = [];
  const result = await ctx.buildMasterBlueprintAndWavs({ apiKey: 'mock', rawScriptText: '', resumePlan: { tema: 'Test', bloques: [meta(), meta()] },
    resumeScenes: [{ status: 'ready', calibratedBlock: { duracion_seg: 4 }, wavBuffer: ctx.encodeWavBuf(validWave) }],
    onSceneProgress: async (progress) => saved.push(progress), revision: 'r2' });
  assert.equal(ttsCalls, 1); assert.equal(saved.length, 1); assert.equal(saved[0].index, 1);
  assert.equal(result.status, 'pending'); assert.equal(result.blueprint, null); assert.equal(result.cleanContinuousWavBuf, null);
  assert.equal(result.sceneResults[0].status, 'ready'); assert.equal(result.sceneResults[1].calibratedBlock.revision, 'r2');
});
test('generación completa mantiene copy y TTS iguales y concatena sin pausas añadidas', async () => {
  const ctx = loadEngine({ synthesizeSegmentCached: async () => ctx.encodeWavBuf(sourceWave(3.835)) });
  const saved = [];
  const result = await ctx.buildMasterBlueprintAndWavs({ apiKey: 'mock', rawScriptText: '', resumePlan: { tema: 'Test', bloques: [meta(), meta()] }, onSceneProgress: async (p) => saved.push(p), revision: 'r3' });
  assert.equal(result.status, 'ready'); assert.equal(result.blueprint.escenas.length, 2);
  assert.equal(result.blueprint.duracion_total_seg, 8); assert.equal(result.blueprint.total_escenas, 2);
  assert.equal(result.blueprint.escenario_primera_y_ultima_escena, undefined);
  assert.equal(ctx.extractPcmFloat(result.cleanContinuousWavBuf).length, 8 * SR);
  assert.ok(result.blueprint.escenas.every((scene) =>
    Boolean(scene.copy) &&
    Boolean(scene.nombre_escena) &&
    Boolean(scene.nombre_video) &&
    scene.con_enfasis === undefined &&
    scene.enfasis_textuales === undefined &&
    scene.ajuste_editorial_tiempo === undefined &&
    scene.copy_original === undefined
  ));
  assert.equal(result.blueprint.escenas[0].escenario, undefined);
  assert.equal(result.blueprint.escenas[1].escenario, undefined);
  assert.ok(saved.every((p) => Buffer.isBuffer(p.wavBuffer)));
});

function waveEndingAt(endSeconds, amplitude = 0.15) {
  const speechDur = Math.max(0.05, endSeconds - timing.PRE_PROTECT_SECONDS);
  return sourceWave(speechDur, amplitude);
}

function waveWithProtectedSeconds(protectedSeconds, amplitude = 0.15) {
  const speechDur = Math.max(0.05, protectedSeconds - timing.PRE_PROTECT_SECONDS - timing.POST_PROTECT_SECONDS);
  return sourceWave(speechDur, amplitude);
}

test('fronteras exactas 2.99/3/3.01, 7.2/7.499/7.5/7.501, 14.99/15/15.01 y <2s distinguen fin de actividad, buffer protegido y silencio añadido', () => {
  const w299 = timing.trimExterior(waveWithProtectedSeconds(2.99));
  assert.equal(w299.endSeconds, 2.965);
  assert.equal(w299.protectedSeconds, 2.99);
  const a299 = timing.assembleScene(w299.samples, 3);
  assert.equal(a299.measurement.valid, true);
  assert.equal(a299.measurement.endSeconds, 2.965);
  assert.equal(a299.measurement.protectedSeconds, 2.99);
  assert.equal(a299.measurement.addedSilenceSeconds, 0.01);
  assert.equal(a299.measurement.tailSeconds, 0.035);

  const w300 = timing.trimExterior(waveWithProtectedSeconds(3.0));
  assert.equal(w300.endSeconds, 2.975);
  assert.equal(w300.protectedSeconds, 3.0);
  const a300 = timing.assembleScene(w300.samples, 3);
  assert.equal(a300.measurement.valid, true);
  assert.equal(a300.measurement.endSeconds, 2.975);
  assert.equal(a300.measurement.protectedSeconds, 3.0);
  assert.equal(a300.measurement.addedSilenceSeconds, 0);
  assert.equal(a300.measurement.tailSeconds, 0.025);

  const w301 = timing.trimExterior(waveWithProtectedSeconds(3.01));
  assert.equal(w301.protectedSeconds, 3.01);
  assert.equal(timing.checkScene(w301.samples, 3, SR, false).valid, false);
  assert.equal(timing.checkScene(w301.samples, 3, SR, false).reason, 'speech_overflow');
  assert.equal(timing.checkScene(w301.samples, 4, SR, false).valid, false);
  assert.equal(timing.checkScene(w301.samples, 4, SR, false).reason, 'tail_too_long');

  const w720 = timing.trimExterior(waveEndingAt(7.2));
  assert.equal(w720.endSeconds, 7.2);
  assert.equal(w720.protectedSeconds, 7.225);
  const c720in7 = timing.checkScene(w720.samples, 7, SR, false);
  assert.equal(c720in7.valid, false);
  assert.equal(c720in7.reason, 'speech_overflow');
  const c720in8 = timing.checkScene(w720.samples, 8, SR, false);
  assert.equal(c720in8.valid, false);
  assert.equal(c720in8.reason, 'tail_too_long');
  assert.equal(c720in8.tailSeconds, 0.8);
  const sel720 = timing.selectSceneDuration(w720.samples);
  assert.equal(sel720.valid, false);
  assert.equal(sel720.failureZone, 'intermediate_dead_zone');

  const w7499 = timing.trimExterior(waveEndingAt(7.499));
  assert.equal(w7499.endSeconds, 7.499);
  assert.equal(w7499.protectedSeconds, 7.524);
  const c7499 = timing.checkScene(w7499.samples, 8, SR, false);
  assert.equal(c7499.valid, false);
  assert.equal(c7499.reason, 'tail_too_long');
  assert.equal(c7499.tailSeconds, 0.501);
  const sel7499 = timing.selectSceneDuration(w7499.samples);
  assert.equal(sel7499.valid, false);
  assert.equal(sel7499.boundaryGapSeconds, 0.001);

  const w7500 = timing.trimExterior(waveEndingAt(7.5));
  assert.equal(w7500.endSeconds, 7.5);
  assert.equal(w7500.protectedSeconds, 7.525);
  const a7500 = timing.assembleScene(w7500.samples, 8);
  assert.equal(a7500.measurement.valid, true);
  assert.equal(a7500.measurement.endSeconds, 7.5);
  assert.equal(a7500.measurement.protectedSeconds, 7.525);
  assert.equal(a7500.measurement.addedSilenceSeconds, 0.475);
  assert.equal(a7500.measurement.tailSeconds, 0.5);

  const w7501 = timing.trimExterior(waveEndingAt(7.501));
  const a7501 = timing.assembleScene(w7501.samples, 8);
  assert.equal(a7501.measurement.valid, true);
  assert.equal(a7501.measurement.endSeconds, 7.501);
  assert.equal(a7501.measurement.protectedSeconds, 7.526);
  assert.equal(a7501.measurement.addedSilenceSeconds, 0.474);
  assert.equal(a7501.measurement.tailSeconds, 0.499);

  const w1499 = timing.trimExterior(waveWithProtectedSeconds(14.99));
  const a1499 = timing.assembleScene(w1499.samples, 15);
  assert.equal(a1499.measurement.valid, true);
  assert.equal(a1499.measurement.endSeconds, 14.965);
  assert.equal(a1499.measurement.protectedSeconds, 14.99);
  assert.equal(a1499.measurement.addedSilenceSeconds, 0.01);
  assert.equal(a1499.measurement.tailSeconds, 0.035);

  const w1500 = timing.trimExterior(waveWithProtectedSeconds(15.0));
  const a1500 = timing.assembleScene(w1500.samples, 15);
  assert.equal(a1500.measurement.valid, true);
  assert.equal(a1500.measurement.endSeconds, 14.975);
  assert.equal(a1500.measurement.protectedSeconds, 15.0);
  assert.equal(a1500.measurement.addedSilenceSeconds, 0);
  assert.equal(a1500.measurement.tailSeconds, 0.025);

  const w1501 = timing.trimExterior(waveWithProtectedSeconds(15.01));
  const sel1501 = timing.selectSceneDuration(w1501.samples);
  assert.equal(sel1501.valid, false);
  assert.equal(sel1501.failureZone, 'above_max_duration');
  assert.equal(timing.checkScene(w1501.samples, 15, SR, false).reason, 'speech_overflow');

  const w150 = timing.trimExterior(waveEndingAt(1.5));
  const sel150 = timing.selectSceneDuration(w150.samples);
  assert.equal(sel150.valid, false);
  assert.equal(sel150.failureZone, 'below_min_duration');
  assert.equal(timing.checkScene(w150.samples, 3, SR, false).tailSeconds, 1.5);
});

test('packingMode bookend-only explícito divide guion >12s en 3 bloques sin LLM, cuantiza Escena 2 a 1/24s exacto con needsFlow:false y desenvuelve JSON heredado', async () => {
  const s1 = tone(3.6, 0.15);
  const s2 = tone(6.13, 0.15);
  const s3 = tone(7.19, 0.15);
  const s4 = tone(4.2, 0.15);
  const pause = new Float32Array(Math.round(0.26 * SR));
  const master = new Float32Array(
    Math.round(0.18 * SR) +
      s1.length + pause.length +
      s2.length + pause.length +
      s3.length + pause.length +
      s4.length +
      Math.round(0.18 * SR),
  );
  let off = Math.round(0.18 * SR);
  master.set(s1, off); off += s1.length + pause.length;
  master.set(s2, off); off += s2.length + pause.length;
  master.set(s3, off); off += s3.length + pause.length;
  master.set(s4, off);

  let llmCalls = 0;
  let ttsCalls = 0;
  const ctxBookend = loadEngine({
    googleApiRequest: async () => {
      llmCalls += 1;
      throw new Error('bookend-presenter-v1 jamás debe invocar LLM de adaptación');
    },
    synthesizeSegmentCached: async () => {
      ttsCalls += 1;
      return ctxBookend.encodeWavBuf(master);
    },
  });

  const inheritedSerialized = JSON.stringify({
    titulo: 'Heredado',
    escenas: [
      { escena: 1, copy_original: '¿Sabías que una skill empaqueta conocimiento experto?', copy: 'Reescrito viejo.' },
      { escena: 2, copy_original: 'En lugar de repetir instrucciones largas en cada sesión, el agente carga reglas verificables bajo demanda.' },
      { escena: 3, copy_original: 'Además mantiene los contratos sincronizados entre código, activos reales y pruebas automatizadas.' },
      { escena: 4, copy_original: 'Así conviertes criterios dispersos en ejecución repetible desde hoy.' },
    ],
  });
  const plainUnwrapped = ctxBookend.unwrapPlainScriptText(inheritedSerialized);
  assert.doesNotMatch(plainUnwrapped, /Reescrito viejo/);
  assert.match(plainUnwrapped, /¿Sabías que una skill/);
  assert.match(plainUnwrapped, /ejecución repetible desde hoy\./);

  const savedScenes = [];
  const res = await ctxBookend.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: inheritedSerialized,
    packingMode: 'bookend-only',
    onSceneProgress: async (p) => savedScenes.push(p),
  });

  assert.equal(res.status, 'ready');
  assert.equal(llmCalls, 0);
  assert.equal(ttsCalls, 1);
  assert.equal(res.plan.calibrationPolicy.strategy, 'bookend-presenter-v1');
  assert.equal(res.blueprint.escenas.length, 3);

  const [sc1, sc2, sc3] = res.blueprint.escenas;
  assert.equal(sc1.needsFlow, true);
  assert.equal(sc1.nombre_escena, 'Hook inicial');
  assert.equal(Number.isInteger(sc1.duracion_seg), true);
  assert.ok(sc1.duracion_seg >= 3 && sc1.duracion_seg <= 6);

  assert.equal(sc2.needsFlow, false);
  assert.equal(sc2.nombre_escena, 'Desarrollo visual continuo');
  const pcm2 = ctxBookend.extractPcmFloat(savedScenes[1].wavBuffer);
  const samplesPerFrame = Math.round(SR / 24);
  assert.equal(pcm2.length % samplesPerFrame, 0, 'Scene 2 WAV must be quantized to exact 1/24s frame grid');
  const frameCount2 = pcm2.length / samplesPerFrame;
  assert.equal(sc2.duracion_seg, Number((frameCount2 / 24).toFixed(6)));
  assert.equal(sc2.duracion_ms, Math.round((frameCount2 * 1000) / 24));
  assert.equal(Number.isInteger(sc2.duracion_seg), false, 'Scene 2 must NOT be rounded to an integer second');

  assert.equal(sc3.needsFlow, true);
  assert.equal(sc3.nombre_escena, 'Cierre');
  assert.equal(Number.isInteger(sc3.duracion_seg), true);
  assert.ok(sc3.duracion_seg >= 3 && sc3.duracion_seg <= 8);

  for (const r of res.sceneResults) {
    assert.equal(r.calibratedBlock.copy_modificado, false);
  }

  const shortWave = tone(4.1, 0.15);
  const ctxShort = loadEngine({
    synthesizeSegmentCached: async () => ctxShort.encodeWavBuf(shortWave),
  });
  const shortRes = await ctxShort.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: 'Una sola frase breve de cuatro segundos.',
    calibrationPolicy: { packingMode: 'bookend-only' },
  });
  assert.equal(shortRes.status, 'ready');
  assert.equal(shortRes.blueprint.escenas.length, 1);
  assert.equal(shortRes.blueprint.escenas[0].needsFlow, true);

  const longEdgeScript = [
    'Imagina abrir tu negocio cada mañana frente a diez sistemas, perdiendo tres horas valiosas cuadrando reportes manuales sin descanso.',
    'El motor unifica facturación e inventario en tiempo real.',
    'Así eliminas reprocesos ocultos de raíz desde la primera semana continua, recuperando el margen neto de tu equipo hoy mismo.',
  ].join(' ');
  const commaPause = new Float32Array(Math.round(0.18 * SR));
  const edgePause = new Float32Array(Math.round(0.28 * SR));
  const c1a = tone(3.7, 0.15);
  const c1b = tone(3.6, 0.15);
  const c2 = tone(4.2, 0.15);
  const c3a = tone(4.4, 0.15);
  const c3b = tone(4.1, 0.15);
  const edgeMaster = new Float32Array(
    Math.round(0.16 * SR) +
      c1a.length + commaPause.length + c1b.length + edgePause.length +
      c2.length + edgePause.length +
      c3a.length + commaPause.length + c3b.length +
      Math.round(0.16 * SR),
  );
  let eOff = Math.round(0.16 * SR);
  edgeMaster.set(c1a, eOff); eOff += c1a.length + commaPause.length;
  edgeMaster.set(c1b, eOff); eOff += c1b.length + edgePause.length;
  edgeMaster.set(c2, eOff); eOff += c2.length + edgePause.length;
  edgeMaster.set(c3a, eOff); eOff += c3a.length + commaPause.length;
  edgeMaster.set(c3b, eOff);

  let edgeLlmCalls = 0;
  const ctxEdge = loadEngine({
    googleApiRequest: async () => { edgeLlmCalls += 1; throw new Error('No LLM allowed'); },
    synthesizeSegmentCached: async () => ctxEdge.encodeWavBuf(edgeMaster),
  });
  const edgeRes = await ctxEdge.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: longEdgeScript,
    calibrationPolicy: { packingMode: 'bookend-only' },
  });
  assert.equal(edgeRes.status, 'ready');
  assert.equal(edgeLlmCalls, 0);
  assert.equal(edgeRes.blueprint.escenas.length, 3);
  assert.equal(edgeRes.blueprint.escenas[0].needsFlow, true);
  assert.ok(edgeRes.blueprint.escenas[0].duracion_seg >= 3 && edgeRes.blueprint.escenas[0].duracion_seg <= 6);
  assert.equal(edgeRes.blueprint.escenas[1].needsFlow, false);
  assert.equal(edgeRes.blueprint.escenas[2].needsFlow, true);
  assert.ok(edgeRes.blueprint.escenas[2].duracion_seg >= 3 && edgeRes.blueprint.escenas[2].duracion_seg <= 8);
});

test('continuous-flow-13-15s empaqueta oraciones a 1.0x en bloques continuos de 13-15s con needsFlow:true, copy_modificado:false y CERO llamadas LLM', async () => {
  const parts = [4.4, 4.5, 4.4, 4.6, 4.4, 4.5, 5.2].map((sec) => tone(sec, 0.15));
  const pause = new Float32Array(Math.round(0.24 * SR));
  const pad = Math.round(0.18 * SR);
  const totalLen = pad * 2 + parts.reduce((sum, p) => sum + p.length, 0) + pause.length * (parts.length - 1);
  const master = new Float32Array(totalLen);
  let cursor = pad;
  for (let i = 0; i < parts.length; i++) {
    master.set(parts[i], cursor);
    cursor += parts[i].length;
    if (i < parts.length - 1) cursor += pause.length;
  }

  let llmCalls = 0;
  let ttsCalls = 0;
  const ctxDefault = loadEngine({
    googleApiRequest: async () => {
      llmCalls += 1;
      throw new Error('continuous-flow-13-15s jamás debe reescribir con LLM');
    },
    synthesizeSegmentCached: async () => {
      ttsCalls += 1;
      return ctxDefault.encodeWavBuf(master);
    },
  });

  const fullScript = [
    '¿Por qué tantos equipos pierden horas valiosas repitiendo las mismas instrucciones cada mañana?',
    'El problema real aparece cuando las reglas críticas quedan dispersas en mensajes sueltos.',
    'Basta un detalle olvidado para romper toda la entrega final frente al cliente.',
    'Una arquitectura modular reúne criterios verificables en un solo lugar limpio y ordenado.',
    'Cada etapa valida sus entradas físicas antes de permitir el avance hacia producción.',
    'Así el equipo mantiene consistencia visual y sonora sin improvisar sobre la marcha.',
    'Aplica este orden desde tu próximo proyecto y notarás la diferencia de inmediato.',
  ].join(' ');

  const res = await ctxDefault.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: fullScript,
    packingMode: 'continuous-flow-13-15s',
  });

  assert.equal(res.status, 'ready');
  assert.equal(llmCalls, 0);
  assert.equal(ttsCalls, 1);
  assert.equal(res.plan.calibrationPolicy.strategy, 'continuous-flow-13-15s');
  assert.equal(res.plan.calibrationPolicy.packingMode, 'continuous-flow-13-15s');
  assert.equal(res.blueprint.escenas.length, 3);
  assert.equal(res.blueprint.escenario_primera_y_ultima_escena, undefined);
  assert.equal(res.blueprint.escenas[0].escenario, undefined);
  assert.equal(res.blueprint.escenas[1].escenario, undefined);
  assert.equal(res.blueprint.escenas[2].escenario, undefined);

  assert.ok(res.blueprint.escenas[0].duracion_seg >= 13 && res.blueprint.escenas[0].duracion_seg <= 15);
  assert.ok(res.blueprint.escenas[1].duracion_seg >= 13 && res.blueprint.escenas[1].duracion_seg <= 15);
  assert.equal(res.blueprint.escenas[2].duracion_seg, 6);
  for (let i = 0; i < res.blueprint.escenas.length; i++) {
    const sc = res.blueprint.escenas[i];
    const cal = res.sceneResults[i].calibratedBlock;
    assert.equal(sc.needsFlow, true);
    assert.equal(Number.isInteger(sc.duracion_seg), true);
    assert.equal(sc.frame_count_24fps, sc.duracion_seg * 24);
    assert.equal(cal.copy_modificado, false);
  }

  const fourParts = [4.8, 4.8, 4.8, 4.8].map((sec) => tone(sec, 0.15));
  const fourMaster = new Float32Array(
    pad * 2 + fourParts.reduce((s, p) => s + p.length, 0) + pause.length * 3,
  );
  let fCur = pad;
  for (let i = 0; i < 4; i++) {
    fourMaster.set(fourParts[i], fCur);
    fCur += fourParts[i].length + (i < 3 ? pause.length : 0);
  }
  const ctxFour = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async () => ctxFour.encodeWavBuf(fourMaster),
  });
  const fourRes = await ctxFour.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: 'Primera oración clara de cinco segundos. Segunda oración continua de cinco segundos. Tercera oración firme de cinco segundos. Cuarta oración final de cierre limpio.',
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(fourRes.status, 'ready');
  assert.deepEqual(Array.from(fourRes.blueprint.escenas, (s) => s.duracion_seg), [15, 5]);

  const border1492 = waveEndingAt(14.92);
  const ctxBorder = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async () => ctxBorder.encodeWavBuf(border1492),
  });
  const borderRes = await ctxBorder.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: 'Una oración extensa que termina exactamente en catorce coma noventa y dos segundos sin exceder quince.',
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(borderRes.status, 'ready');
  assert.equal(borderRes.blueprint.escenas.length, 1);
  assert.equal(borderRes.blueprint.escenas[0].duracion_seg, 15);
  assert.equal(borderRes.blueprint.escenas[0].needsFlow, true);
  assert.equal(borderRes.blueprint.escenario_primera_y_ultima_escena, undefined);

  const runOnScript =
    'Esta primera mitad continua explica el problema operativo con ejemplos cotidianos claros para toda la audiencia general y la segunda mitad demuestra cómo resolverlo de raíz sin fricción técnica.';
  const runOnHalfA = tone(8.4, 0.15);
  const runOnHalfB = tone(8.2, 0.15);
  const runOnMaster = new Float32Array(pad * 2 + runOnHalfA.length + pause.length + runOnHalfB.length);
  runOnMaster.set(runOnHalfA, pad);
  runOnMaster.set(runOnHalfB, pad + runOnHalfA.length + pause.length);
  const ctxRunOn = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async (_k, _v, _st, text, label) => {
      if (label.startsWith('Audio maestro')) return ctxRunOn.encodeWavBuf(runOnMaster);
      return ctxRunOn.encodeWavBuf(waveEndingAt(text.includes('primera mitad') ? 8.4 : 8.2));
    },
  });
  const runOnRes = await ctxRunOn.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: runOnScript,
  });
  assert.equal(runOnRes.status, 'ready');
  assert.equal(runOnRes.blueprint.escenas.length, 2);
  assert.ok(runOnRes.blueprint.escenas.every((s) => s.needsFlow === true && s.duracion_seg <= 15));
  assert.ok(runOnRes.sceneResults.every((r) => r.calibratedBlock.copy_modificado === false));
  assert.equal(runOnRes.blueprint.escenas.map((s) => s.copy).join(' '), runOnScript);

  const usedVoices = [];
  const ctxCustomVoice = loadEngine({
    resolveVoiceIdForRegister: (key, prefVoiceId) => ({
      voiceId: prefVoiceId && prefVoiceId !== 'auto' ? prefVoiceId : 'default-normal-voice',
      voiceName: 'Ciro Custom',
      registerKey: key || 'normal',
      matchedRegister: true,
    }),
    synthesizeSegmentCached: async (_k, vId) => {
      usedVoices.push(vId);
      return ctxCustomVoice.encodeWavBuf(waveEndingAt(13.6));
    },
  });
  const customVoiceRes = await ctxCustomVoice.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'voice_custom_ciro_2',
    rawScriptText: 'Este bloque continuo verifica que el audio maestro use exactamente la voz seleccionada por el usuario.',
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(customVoiceRes.status, 'ready');
  assert.deepEqual(usedVoices, ['voice_custom_ciro_2']);
  assert.equal(customVoiceRes.sceneResults[0].calibratedBlock.voice_id_usado, 'voice_custom_ciro_2');

  const fiveWordScript = 'Descarga https://portal-oficial.ejemplo/informe-anual-2026-auditado hoy mismo gratis.';
  const halfShortA = tone(8.1, 0.15);
  const halfShortB = tone(7.6, 0.15);
  const fiveWordMaster = new Float32Array(pad * 2 + halfShortA.length + pause.length + halfShortB.length);
  fiveWordMaster.set(halfShortA, pad);
  fiveWordMaster.set(halfShortB, pad + halfShortA.length + pause.length);
  const ctxFiveWords = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async (_k, _v, _st, text, label) => {
      if (label.startsWith('Audio maestro')) return ctxFiveWords.encodeWavBuf(fiveWordMaster);
      return ctxFiveWords.encodeWavBuf(waveEndingAt(text.startsWith('Descarga') ? 8.1 : 7.6));
    },
  });
  const fiveWordRes = await ctxFiveWords.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: fiveWordScript,
  });
  assert.equal(fiveWordRes.status, 'ready');
  assert.equal(fiveWordRes.blueprint.escenas.length, 2);
  assert.ok(fiveWordRes.blueprint.escenas.every((s) => s.duracion_seg <= 15));

  const ctxSingleTokenOver = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async () => ctxSingleTokenOver.encodeWavBuf(waveEndingAt(15.5)),
  });
  const singleTokenRes = await ctxSingleTokenOver.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: 'Supercalifragilisticoespialidosamente.',
  });
  assert.equal(singleTokenRes.status, 'pending');
  assert.equal(singleTokenRes.blueprint, null);

  const extLead = Math.round(2.2 * SR);
  const extS1 = tone(7.0, 0.15);
  const extS2 = tone(7.0, 0.15);
  const extMaster = new Float32Array(extLead + extS1.length + pause.length + extS2.length + extLead);
  extMaster.set(extS1, extLead);
  extMaster.set(extS2, extLead + extS1.length + pause.length);
  let extTtsCalls = 0;
  const ctxExtSil = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async () => {
      extTtsCalls += 1;
      return ctxExtSil.encodeWavBuf(extMaster);
    },
  });
  const extRes = await ctxExtSil.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: 'Primera idea completa con silencio exterior amplio. Segunda idea continua que cierra dentro de quince segundos.',
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(extRes.status, 'ready');
  assert.equal(extTtsCalls, 1);
  assert.deepEqual(Array.from(extRes.blueprint.escenas, (s) => s.duracion_seg), [15]);

  const makeSentence = (n) =>
    `En el bloque número ${n} analizamos con ejemplos cotidianos cómo organizar procesos claros sin perder precisión operativa en el equipo.`;
  const multiSentences = Array.from({ length: 15 }, (_, idx) => makeSentence(idx + 1));
  const buildChunkWave = (count, secPerSent) => {
    const tones = Array.from({ length: count }, () => tone(secPerSent, 0.15));
    const buf = new Float32Array(pad * 2 + tones.reduce((s, a) => s + a.length, 0) + pause.length * (count - 1));
    let off = pad;
    for (let i = 0; i < tones.length; i++) {
      buf.set(tones[i], off);
      off += tones[i].length + (i < count - 1 ? pause.length : 0);
    }
    return buf;
  };
  let masterChunkCalls = 0;
  let totalMultiTtsCalls = 0;
  const ctxMultiChunk = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM in multi-chunk continuous-flow-13-15s'); },
    synthesizeSegmentCached: async (_k, _v, _st, _txt, label) => {
      totalMultiTtsCalls += 1;
      if (label.startsWith('Audio maestro')) {
        masterChunkCalls += 1;
        return ctxMultiChunk.encodeWavBuf(buildChunkWave(5, 4.4));
      }
      return ctxMultiChunk.encodeWavBuf(waveEndingAt(13.8));
    },
  });
  const multiRes = await ctxMultiChunk.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: multiSentences.join(' '),
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(multiRes.status, 'ready');
  assert.equal(masterChunkCalls, 3);
  assert.equal(totalMultiTtsCalls, 3);
  assert.equal(multiRes.blueprint.escenas.length, 5);
  assert.ok(multiRes.blueprint.escenas.every((s) => s.needsFlow === true && s.duracion_seg >= 13 && s.duracion_seg <= 15));
  assert.equal(multiRes.blueprint.escenas.map((s) => s.copy).join(' '), multiSentences.join(' '));

  const emoS1 = tone(9.4, 0.15);
  const emoS2 = tone(3.4, 0.15);
  const emoMaster = new Float32Array(pad * 2 + emoS1.length + pause.length + emoS2.length);
  emoMaster.set(emoS1, pad);
  emoMaster.set(emoS2, pad + emoS1.length + pause.length);
  const ctxEmotionKeep = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async (_k, _v, _st, text, label) => {
      if (label.startsWith('Audio maestro')) return ctxEmotionKeep.encodeWavBuf(emoMaster);
      return ctxEmotionKeep.encodeWavBuf(waveEndingAt(text.includes('alegría') ? 9.4 : 3.4));
    },
  });
  const emoPlan = await ctxEmotionKeep.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: '',
    calibrationPolicy: { policyId: 'continuous-flow-13-15s', packingMode: 'continuous-flow-13-15s', packToMaxDuration: true },
    resumePlan: {
      tema: 'Emociones distintas',
      originalFullScript: 'Celebramos con mucha alegría este gran logro hoy. Y cerramos con calma.',
      calibrationPolicy: { policyId: 'continuous-flow-13-15s', packingMode: 'continuous-flow-13-15s', preferredMinSeconds: 13, packToMaxDuration: true },
      bloques: [
        { bloque: 1, rol: 'Hook', duracion_objetivo_seg: 10, needsFlow: true, bookendLiteral: true, literalFlow1x: true, emocion_principal: 'alegre', registro_voz: 'alegre', copy_original_bloque: 'Celebramos con mucha alegría este gran logro hoy.', copy_bloque: 'Celebramos con mucha alegría este gran logro hoy.' },
        { bloque: 2, rol: 'Cierre', duracion_objetivo_seg: 4, needsFlow: true, bookendLiteral: true, literalFlow1x: true, emocion_principal: 'normal', registro_voz: 'normal', copy_original_bloque: 'Y cerramos con calma.', copy_bloque: 'Y cerramos con calma.' },
      ],
    },
  });
  assert.equal(emoPlan.status, 'ready');
  assert.equal(emoPlan.blueprint.escenas.length, 2);
  assert.equal(emoPlan.blueprint.escenas[0].emocion_principal, 'alegre');
  assert.equal(emoPlan.blueprint.escenas[1].emocion_principal, undefined);
});

test('computeFlowContainerTarget, tail-aware DP packing y buildTailGuidance eliminan saltos artificiales +0.15s y prefieren colas <= 0.50s', async () => {
  assert.equal(timing.computeFlowContainerTarget(13.927, 13.952), 14);
  const ctx13927 = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async () => ctx13927.encodeWavBuf(waveEndingAt(13.927)),
  });
  const res13927 = await ctx13927.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: '¿Alguna vez mandaste lejos a un modelo pensando que gritándole te iba a responder mejor?',
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(res13927.status, 'ready');
  assert.equal(res13927.blueprint.escenas[0].duracion_seg, 14);
  assert.ok(res13927.sceneResults[0].calibratedBlock.pausa_final_seg <= 0.1);
  assert.equal(res13927.sceneResults[0].calibratedBlock.tail_status, 'ok');
  assert.equal(res13927.sceneResults[0].calibratedBlock.ajuste_sugerido, null);

  assert.equal(timing.computeFlowContainerTarget(13.975, 14.0), 15);
  const guideWide = timing.buildTailGuidance({
    endSeconds: 13.154,
    startSeconds: 0.035,
    targetSeconds: 14,
    wordCount: 35,
  });
  assert.equal(guideWide.tailOk, false);
  assert.equal(guideWide.tailStatus, 'tail_too_long');
  assert.ok(guideWide.suggestedAdjustment?.expandOption?.addWordsApprox >= 1);
  assert.equal(guideWide.suggestedAdjustment?.trimOption?.targetSec, 13);

  const dpParts = [8.8, 4.9, 0.42, 13.1].map((sec) => tone(sec, 0.15));
  const dpPause = new Float32Array(Math.round(0.20 * SR));
  const dpPad = Math.round(0.15 * SR);
  const dpMaster = new Float32Array(
    dpPad * 2 + dpParts.reduce((s, a) => s + a.length, 0) + dpPause.length * (dpParts.length - 1),
  );
  let dpCur = dpPad;
  for (let i = 0; i < dpParts.length; i++) {
    dpMaster.set(dpParts[i], dpCur);
    dpCur += dpParts[i].length + (i < dpParts.length - 1 ? dpPause.length : 0);
  }
  const ctxDp = loadEngine({
    googleApiRequest: async () => { throw new Error('No LLM'); },
    synthesizeSegmentCached: async () => ctxDp.encodeWavBuf(dpMaster),
  });
  const dpScript = [
    'Esta primera idea desarrolla con detalle cotidiano por qué gritarle a la máquina jamás cambia su cálculo interno.',
    'Solo añade palabras sueltas que distraen al modelo de tu objetivo.',
    'Míralo bien.',
    'Cuando escribes con contexto claro y pasos concretos obtienes una respuesta limpia desde el primer intento sin perder tiempo.',
  ].join(' ');
  const resDp = await ctxDp.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: dpScript,
    packingMode: 'continuous-flow-13-15s',
  });
  assert.equal(resDp.status, 'ready');
  assert.deepEqual(Array.from(resDp.blueprint.escenas, (s) => s.duracion_seg), [14, 14]);
  assert.ok(resDp.sceneResults.every((r) => r.calibratedBlock.pausa_final_seg <= 0.5));
});

test('RAE hiatus syllable counter and computeFlowRequestDurationSec add bounded +2s cushion', () => {
  assert.equal(timing.countSpanishWordSyllables('sea'), 2);
  assert.equal(timing.countSpanishWordSyllables('peor'), 2);
  assert.equal(timing.countSpanishWordSyllables('líneas'), 3);
  assert.equal(timing.countSpanishWordSyllables('peleándose'), 5);
  assert.equal(timing.countSpanishWordSyllables('tontería'), 4);
  assert.equal(timing.countSpanishWordSyllables('confusión'), 3);
  assert.equal(timing.countSpanishWordSyllables('inteligencia'), 5);
  assert.equal(timing.countSpanishWordSyllables('artificial'), 4);
  assert.equal(timing.countSpanishWordSyllables('aquí'), 2);
  assert.equal(timing.countSpanishWordSyllables('IA'), 2);
  assert.equal(timing.countSpanishWordSyllables('ChatGPT'), 4);

  assert.equal(timing.computeFlowRequestDurationSec({ speechEndSec: 4.43, syllablesCount: 37 }), 7);
  assert.equal(timing.computeFlowRequestDurationSec({ speechEndSec: 6.45, syllablesCount: 44 }), 8);
  assert.equal(timing.computeFlowRequestDurationSec({ speechEndSec: 7.21, syllablesCount: 52 }), 9);
  assert.equal(timing.computeFlowRequestDurationSec({ speechEndSec: 9.18, syllablesCount: 64 }), 11);
  assert.equal(timing.computeFlowRequestDurationSec({ speechEndSec: 9.83, syllablesCount: 67 }), 12);
  assert.equal(timing.computeFlowRequestDurationSec({ speechEndSec: 12.8, syllablesCount: 84 }), 15);
});

test('flow-int-4-15-v7 default policy: exact integer 4-15s audio clips (0 clips of 3s, 0 overflow, tail <= 0.50s deficit), Option 1A min(15, T+1) Flow duration, Option 3A dead-zone tail_status, and Safeguard #18 metadata preservation', async () => {
  const clip3s = new Float32Array(3 * SR);
  clip3s.set(tone(2.75, 0.15), Math.round(0.05 * SR));
  const eval3s = timing.evaluateIntegerClipTiming(clip3s, 3, SR);
  assert.equal(eval3s.valid, false);
  assert.equal(eval3s.reason, 'invalid_duration');

  const clip5sExact = new Float32Array(5 * SR);
  clip5sExact.set(tone(4.62, 0.15), Math.round(0.08 * SR));
  const eval5s = timing.evaluateIntegerClipTiming(clip5sExact, 5, SR);
  assert.equal(eval5s.valid, true, JSON.stringify(eval5s));
  assert.equal(eval5s.overflowSeconds, 0);
  assert.ok(eval5s.tailSeconds <= 0.5);

  const clip6sLongTail = new Float32Array(6 * SR);
  clip6sLongTail.set(tone(4.85, 0.15), Math.round(0.05 * SR));
  const eval6s = timing.evaluateIntegerClipTiming(clip6sLongTail, 6, SR);
  assert.equal(eval6s.valid, false);
  assert.equal(eval6s.overflowSeconds, 0);
  assert.ok(eval6s.tailSeconds > 0.5);

  const clipOverflow = new Float32Array((5 + 0.15) * SR);
  clipOverflow.set(tone(5.05, 0.15), 0);
  const evalOver = timing.evaluateIntegerClipTiming(clipOverflow, 5, SR);
  assert.equal(evalOver.valid, false);
  assert.equal(evalOver.reason, 'speech_overflow');
  assert.ok(evalOver.overflowSeconds > 0);

  const segDurations = [4.62, 6.58, 7.64];
  const interPauses = [0.30, 0.34];
  const leadPad = Math.round(0.08 * SR);
  const trailPad = Math.round(0.18 * SR);
  const totalLen =
    leadPad +
    segDurations.reduce((s, d) => s + Math.round(d * SR), 0) +
    interPauses.reduce((s, p) => s + Math.round(p * SR), 0) +
    trailPad;
  const masterSamples = new Float32Array(totalLen);
  let cursor = leadPad;
  for (let i = 0; i < segDurations.length; i++) {
    const segTone = tone(segDurations[i], 0.15);
    masterSamples.set(segTone, cursor);
    cursor += segTone.length;
    if (i < interPauses.length) cursor += Math.round(interPauses[i] * SR);
  }

  const ctxInt = loadEngine({
    googleApiRequest: async () => {
      throw new Error('Zero LLM calls allowed in Stage 1 flow-int-4-15-v7');
    },
    synthesizeSegmentCached: async () => ctxInt.encodeWavBuf(masterSamples),
  });
  const intScript = [
    '¿Por qué tu proyecto se vuelve un caos cuando crece sin arquitectura clara?',
    'Al principio todo compila rápido porque el asistente improvisa archivos sueltos en segundos.',
    'Pero tres semanas después nadie sabe dónde viven las reglas críticas y todo se rompe.',
  ].join(' ');

  const capturedSceneWavs = [];
  const resInt = await ctxInt.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: intScript,
    onSceneProgress: async ({ index, wavBuffer }) => {
      capturedSceneWavs[index] = wavBuffer;
    },
  });
  assert.equal(resInt.status, 'ready');
  assert.equal(resInt.plan.calibrationPolicy.policyVersion, 'flow-int-4-15-v7');
  assert.equal(resInt.plan.calibrationPolicy.packingMode, 'continuous-flow-int-4-15');
  assert.equal(resInt.plan.calibrationPolicy.frameExactStage1, false);
  assert.deepEqual([...resInt.plan.calibrationPolicy.allowedSeconds], [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  assert.equal(resInt.blueprint.escenas.length, 2);

  const expectedTargets = [5, 15];
  let sumSceneSamples = 0;
  for (let i = 0; i < resInt.blueprint.escenas.length; i++) {
    const sc = resInt.blueprint.escenas[i];
    const sr = resInt.sceneResults[i];
    assert.equal(Number.isInteger(sc.duracion_seg), true, `Scene ${i + 1} duracion_seg must be integer, got ${sc.duracion_seg}`);
    assert.ok(sc.duracion_seg >= 4 && sc.duracion_seg <= 15);
    assert.equal(sc.duracion_seg, expectedTargets[i]);
    assert.equal(sc.flow_duracion_seg, Math.min(15, sc.duracion_seg + 1));
    assert.equal(sr.calibratedBlock.copy_modificado, false);
    assert.ok(sr.calibratedBlock.pausa_final_seg <= 0.50, `Scene ${i + 1} tail ${sr.calibratedBlock.pausa_final_seg}s > 0.50s`);
    const wavSamples = ctxInt.extractPcmFloat(capturedSceneWavs[i]);
    sumSceneSamples += wavSamples.length;
  }
  const masterWavSamples = ctxInt.extractPcmFloat(resInt.cleanContinuousWavBuf);
  assert.equal(sumSceneSamples, masterWavSamples.length, 'Scene WAV slices must sum bit-exactly to masterWav');

  const enriched = ctxInt.enrichFlowBlueprintWithVideoNames(
    {
      ...resInt.blueprint,
      storyPartition: { version: 'story-flow-partition-2', flowSceneCount: 2, visualSceneCount: 1 },
      escenas: resInt.blueprint.escenas.map((sc, idx) => ({
        ...sc,
        sourceBeatIds: [`B${idx + 1}`],
        storyMode: idx === 1 ? 'visual' : 'presenter-hook',
        needsFlow: idx !== 1,
        sceneContentHash: `hash_${idx + 1}`,
        tail_status: 'exact_ok',
        ajuste_sugerido: { hint: 'ok' },
      })),
    },
    null,
  );
  assert.deepEqual(enriched.storyPartition, { version: 'story-flow-partition-2', flowSceneCount: 2, visualSceneCount: 1 });
  assert.equal(enriched.escenas[0].flow_duracion_seg, 6);
  assert.ok(enriched.escenas[0].tiempos_voz_seg);
  assert.deepEqual([...enriched.escenas[0].sourceBeatIds], ['B1']);
  assert.equal(enriched.escenas[0].sceneContentHash, 'hash_1');
  assert.equal(enriched.escenas[1].needsFlow, false);

  const deadZoneMaster = new Float32Array(6 * SR);
  deadZoneMaster.set(tone(5.12, 0.15), Math.round(0.04 * SR));
  const ctxDead = loadEngine({
    googleApiRequest: async () => {
      throw new Error('Zero LLM calls even on dead-zone sentence');
    },
    synthesizeSegmentCached: async () => ctxDead.encodeWavBuf(deadZoneMaster),
  });
  const resDead = await ctxDead.buildMasterBlueprintAndWavs({
    apiKey: 'mock',
    voiceId: 'test-voice',
    rawScriptText: 'Esta oración aislada cae justo después de cinco segundos sin coma intermedia.',
  });
  assert.equal(resDead.status, 'ready');
  assert.equal(resDead.blueprint.escenas[0].duracion_seg, 6);
  assert.equal(resDead.blueprint.escenas[0].flow_duracion_seg, 7);
  assert.equal(resDead.sceneResults[0].calibratedBlock.copy_modificado, false);
  assert.equal(resDead.blueprint.escenas[0].tail_status, 'tail_too_long');
  assert.ok(resDead.blueprint.escenas[0].ajuste_sugerido);
});

test('la locución sin presentador conserva la toma 1× aunque sobrepase los 15 s de Flow', async () => {
  const audio = sourceWave(18.31);
  let calls = 0;
  const ctx = loadEngine({
    synthesizeSegmentCached: async () => {
      calls++;
      return ctx.encodeWavBuf(audio);
    },
  });
  const text = 'Cuando la luz se apaga, el eco de la puerta cerrada revela que alguien ha salido.';
  const result = await ctx.buildMasterBlueprintAndWavs({
    apiKey: 'mock', voiceId: 'test-voice', rawScriptText: text, calibrationPolicy: { packingMode: 'voice-only' },
  });
  assert.equal(result.status, 'ready');
  assert.equal(calls, 1);
  assert.equal(result.blueprint.escenas.length, 1);
  const scene = result.blueprint.escenas[0];
  assert.equal(scene.copy, text);
  assert.equal(scene.needsFlow, false);
  assert.equal(scene.flow_duracion_seg, undefined);
  assert.ok(scene.duracion_seg > 18.3 && scene.duracion_seg < 18.7);
});

test('la voz creativa nueva recupera solo el bloque sin señal una vez, sin repetir los demás', async () => {
  const text = 'La primera toma se conserva. '.repeat(18) + 'La segunda se oye al reintentar. '.repeat(4);
  for (const recovered of [true, false]) {
    const calls = [];
    const ctx = loadEngine({
      synthesizeSegmentCached: async (_key, _voice, _style, words, _label, opts) => {
        calls.push({words, bypassCache:opts.bypassCache});
        return ctx.encodeWavBuf(calls.length === 1 || (opts.bypassCache && recovered)
          ? sourceWave(4) : new Float32Array(SR));
      },
    });
    const request = ctx.buildMasterBlueprintAndWavs({
      apiKey:'mock', rawScriptText:text, calibrationPolicy:{packingMode:'voice-only', retrySilentTake:true},
    });
    if (recovered) assert.equal((await request).status, 'ready');
    else await assert.rejects(request, /sigue sin señal/);
    assert.deepEqual(calls.map(call => call.bypassCache), [false, false, true]);
    assert.equal(calls[1].words, calls[2].words);
    assert.notEqual(calls[0].words, calls[1].words);
  }
});

test('las tomas de voz larga respetan las frases y mantienen el texto en orden', () => {
  const ctx = loadEngine();
  const script = Array.from({ length: 450 }, (_, i) => 'voz' + i + ((i + 1) % 70 ? '' : '.')).join(' ');
  const takes = ctx.naturalVoiceTakes(script, 95);
  assert.ok(takes.every(take => take.split(' ').length <= 95));
  assert.ok(takes.slice(0, -1).every(take => take.endsWith('.')));
  assert.equal(takes.join(' '), script);
});
