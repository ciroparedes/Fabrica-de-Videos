const test = require('node:test');
const assert = require('node:assert/strict');
const {
  refineAlignedWordsFromSegments,
  buildPhoneticRetimingPlan,
  buildSetptsExpression,
} = require('../lib/flow-phonetic-retime.cjs');

test('refineAlignedWordsFromSegments trims punctuation spans and clamps last word end with activityEndSec', () => {
  const segments = [
    {
      words: [
        {
          word: '¿Listo,',
          start: 0.10,
          end: 0.85,
          score: 0.91,
          chars: [
            { char: '¿', start: 0.10, end: 0.28, score: 0.5 },
            { char: 'L', start: 0.28, end: 0.36, score: 0.95 },
            { char: 'i', start: 0.36, end: 0.44, score: 0.92 },
            { char: 's', start: 0.44, end: 0.52, score: 0.90 },
            { char: 't', start: 0.52, end: 0.60, score: 0.94 },
            { char: 'o', start: 0.60, end: 0.68, score: 0.93 },
            { char: ',', start: 0.68, end: 0.85, score: 0.4 },
          ],
        },
        {
          word: 'ahora?',
          start: 0.90,
          end: 2.95,
          score: 0.88,
          chars: [
            { char: 'a', start: 0.90, end: 1.02, score: 0.91 },
            { char: 'h', start: 1.02, end: 1.10, score: 0.89 },
            { char: 'o', start: 1.10, end: 1.22, score: 0.93 },
            { char: 'r', start: 1.22, end: 1.32, score: 0.90 },
            { char: 'a', start: 1.32, end: 2.60, score: 0.85 },
            { char: '?', start: 2.60, end: 2.95, score: 0.3 },
          ],
        },
      ],
    },
  ];

  const refined = refineAlignedWordsFromSegments(segments, 0.20, 1.48);
  assert.equal(refined.length, 2);
  assert.equal(refined[0].word, '¿Listo,');
  assert.equal(refined[0].start, 0.28);
  assert.equal(refined[0].end, 0.68);

  assert.equal(refined[1].word, 'ahora?');
  assert.equal(refined[1].start, 0.90);
  assert.equal(refined[1].end, 1.48);
});

test('buildPhoneticRetimingPlan trims excess Flow pre-roll and post-roll at 1.0x even when ciro onset < 0.06s', () => {
  const copyText = 'Cada línea de código importa mucho.';
  const ciroWords = [
    { word: 'Cada', start: 0.05, end: 0.38, score: 0.92 },
    { word: 'línea', start: 0.40, end: 0.78, score: 0.94 },
    { word: 'de', start: 0.80, end: 0.96, score: 0.89 },
    { word: 'código', start: 0.98, end: 1.45, score: 0.95 },
    { word: 'importa', start: 1.48, end: 1.98, score: 0.91 },
    { word: 'mucho.', start: 2.00, end: 2.45, score: 0.93 },
  ];
  // Flow waits 1.25s before speaking and has 1.5s of trailing mute video at the end
  const flowWords = [
    { word: 'Cada', start: 1.25, end: 1.58, score: 0.90 },
    { word: 'línea', start: 1.60, end: 1.98, score: 0.91 },
    { word: 'de', start: 2.00, end: 2.16, score: 0.88 },
    { word: 'código', start: 2.18, end: 2.65, score: 0.94 },
    { word: 'importa', start: 2.68, end: 3.18, score: 0.90 },
    { word: 'mucho.', start: 3.20, end: 3.65, score: 0.92 },
  ];

  const { retimingJson, setptsExpr } = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(24000 * 5),
    flowDurationSec: 5.20,
    flowFps: 24,
    ciroSamples: new Float32Array(24000 * 3),
    ciroDurationSec: 2.80,
    copyText,
    escenaNum: 1,
    dualAlignment: {
      ciroWords,
      flowWords,
      ciroBounds: { startSec: 0.05, endSec: 2.45 },
      flowBounds: { startSec: 1.25, endSec: 3.65 },
    },
  });

  const segments = retimingJson.segmentos_video;
  assert.ok(segments.length >= 3);

  const preRoll = segments[0];
  assert.equal(preRoll.tipo, 'pausa_inicial');
  assert.deepEqual(preRoll.flow_rango_seg, [1.20, 1.25]);
  assert.deepEqual(preRoll.ciro_rango_seg, [0.00, 0.05]);
  assert.equal(preRoll.velocidad_video, 1.0);

  const postRoll = segments[segments.length - 1];
  assert.equal(postRoll.tipo, 'pausa_final');
  assert.deepEqual(postRoll.ciro_rango_seg, [2.45, 2.80]);
  assert.deepEqual(postRoll.flow_rango_seg, [3.65, 4.00]);
  assert.equal(postRoll.velocidad_video, 1.0);

  assert.equal(retimingJson.resumen_sincronizacion.audio_ciro_modificado, false);
  assert.ok(setptsExpr.includes('if(lt(T,'));
});

test('buildPhoneticRetimingPlan creates pause segments and bridges internal Flow word omissions with 0ms anchor recovery', () => {
  const copyText = 'Detectamos errores lógicos, huecos de memoria hoy.';
  const ciroWords = [
    { word: 'Detectamos', start: 0.20, end: 0.85, score: 0.93 },
    { word: 'errores', start: 0.88, end: 1.40, score: 0.91 },
    { word: 'lógicos,', start: 1.45, end: 2.05, score: 0.90 },
    { word: 'huecos', start: 2.25, end: 2.70, score: 0.89 },
    { word: 'de', start: 2.74, end: 2.90, score: 0.92 },
    { word: 'memoria', start: 2.92, end: 3.45, score: 0.95 },
    { word: 'hoy.', start: 3.48, end: 3.90, score: 0.91 },
  ];
  // Flow omits "lógicos, huecos" (low score < 0.35) and resumes at "de memoria hoy."
  const flowWords = [
    { word: 'Detectamos', start: 0.60, end: 1.25, score: 0.91 },
    { word: 'errores', start: 1.28, end: 1.80, score: 0.89 },
    { word: 'lógicos,', start: 1.82, end: 1.88, score: 0.18 },
    { word: 'huecos', start: 1.89, end: 1.95, score: 0.21 },
    { word: 'de', start: 2.20, end: 2.36, score: 0.90 },
    { word: 'memoria', start: 2.38, end: 2.91, score: 0.94 },
    { word: 'hoy.', start: 2.94, end: 3.36, score: 0.92 },
  ];

  const { retimingJson } = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(24000 * 4),
    flowDurationSec: 4.00,
    flowFps: 24,
    ciroSamples: new Float32Array(24000 * 4),
    ciroDurationSec: 4.20,
    copyText,
    escenaNum: 3,
    dualAlignment: {
      ciroWords,
      flowWords,
      ciroBounds: { startSec: 0.20, endSec: 3.90 },
      flowBounds: { startSec: 0.60, endSec: 3.36 },
    },
  });

  const bridgeIdx = retimingJson.segmentos_video.findIndex((s) => s.accion === 'puente_omision_flow');
  assert.ok(bridgeIdx >= 0, 'Expected a puente_omision_flow segment for omitted internal Flow words');
  const bridgeSeg = retimingJson.segmentos_video[bridgeIdx];
  assert.ok(bridgeSeg.texto.includes('lógicos,'));

  // Next segment immediately after the bridge starts at exact (flow: 2.20, ciro: 2.74) of word "de" (0ms residual drift)
  const postBridgeSeg = retimingJson.segmentos_video[bridgeIdx + 1];
  const wordDe = retimingJson.palabras_sincronizadas[4];
  assert.equal(wordDe.palabra, 'de');
  assert.equal(postBridgeSeg.flow_rango_seg[0], wordDe.flow_seg[0]);
  assert.equal(postBridgeSeg.ciro_rango_seg[0], wordDe.ciro_seg[0]);
});

test('buildPhoneticRetimingPlan delegates to fallbackBuilder with options when phonetic alignment is disabled', () => {
  let receivedOpts = null;
  const result = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(2400),
    flowDurationSec: 1.0,
    flowFps: 24,
    ciroSamples: new Float32Array(2400),
    ciroDurationSec: 1.0,
    copyText: 'Hola mundo',
    escenaNum: 2,
    usePhonetic: false,
    fallbackBuilder: (opts) => {
      receivedOpts = opts;
      return {
        retimingJson: { version_formato: 'flow-retiming-1', escena: opts.escenaNum },
        setptsExpr: '1.0000',
      };
    },
  });

  assert.ok(receivedOpts);
  assert.equal(receivedOpts.escenaNum, 2);
  assert.equal(receivedOpts.copyText, 'Hola mundo');
  assert.equal(result.retimingJson.version_formato, 'flow-retiming-1');
  assert.equal(result.retimingJson.escena, 2);
  assert.equal(buildSetptsExpression([], 1.5), '1.5000');
});

test('buildPhoneticRetimingPlan preserves intermediate non-anchor words and trailing words across omission bridges', () => {
  const copyText = 'Siempre deja fallos a vista hoy ya';
  const ciroWords = [
    { word: 'Siempre', start: 0.10, end: 0.50, score: 0.92 },
    { word: 'deja', start: 0.55, end: 0.90, score: 0.91 },
    { word: 'fallos', start: 0.95, end: 1.40, score: 0.94 },
    { word: 'a', start: 1.42, end: 1.50, score: 0.88 },
    { word: 'vista', start: 1.55, end: 2.00, score: 0.93 },
    { word: 'hoy', start: 2.05, end: 2.45, score: 0.90 },
    { word: 'ya', start: 2.48, end: 2.70, score: 0.30 },
  ];
  // 'fallos' is omitted (< 0.35), 'a' has score 0.38 (not omitted, not anchor), 'vista' and 'hoy' are anchors, 'ya' is trailing non-anchor
  const flowWords = [
    { word: 'Siempre', start: 0.40, end: 0.80, score: 0.90 },
    { word: 'deja', start: 0.85, end: 1.20, score: 0.89 },
    { word: 'fallos', start: 1.22, end: 1.26, score: 0.12 },
    { word: 'a', start: 1.27, end: 1.31, score: 0.38 },
    { word: 'vista', start: 1.35, end: 1.60, score: 0.91 },
    { word: 'hoy', start: 1.65, end: 1.95, score: 0.92 },
    { word: 'ya', start: 1.98, end: 2.10, score: 0.25 },
  ];

  const { retimingJson } = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(24000 * 3),
    flowDurationSec: 3.0,
    flowFps: 24,
    ciroSamples: new Float32Array(24000 * 3),
    ciroDurationSec: 3.0,
    copyText,
    escenaNum: 4,
    dualAlignment: {
      ciroWords,
      flowWords,
      ciroBounds: { startSec: 0.10, endSec: 2.70 },
      flowBounds: { startSec: 0.40, endSec: 2.10 },
    },
  });

  const allSegmentText = retimingJson.segmentos_video
    .map((s) => s.texto)
    .filter(Boolean)
    .join(' ');
  assert.equal(allSegmentText, copyText);
});

test('server buildFlowToCiroRetimingPlan degrades gracefully to acoustic DTW fallback when Flow has zero anchors', () => {
  const { buildFlowToCiroRetimingPlan } = require('../server.js');
  const sr = 24000;
  const flowSamples = new Float32Array(sr * 4);
  const ciroSamples = new Float32Array(sr * 3);
  // Populate active speech regions: Flow [1.0s..2.8s], Ciro [0.1s..2.2s]
  for (let i = Math.floor(1.0 * sr); i < Math.floor(2.8 * sr); i++) {
    flowSamples[i] = 0.25 * Math.sin((2 * Math.PI * 180 * i) / sr);
  }
  for (let i = Math.floor(0.1 * sr); i < Math.floor(2.2 * sr); i++) {
    ciroSamples[i] = 0.25 * Math.sin((2 * Math.PI * 180 * i) / sr);
  }

  const copyText = 'Prueba de respaldo acústico sin anclas.';
  // Simulate corrupted/mute phonetic alignment where all Flow scores are < 0.45
  const zeroAnchorAlignment = {
    ciroWords: [
      { word: 'Prueba', start: 0.10, end: 0.45, score: 0.90 },
      { word: 'de', start: 0.48, end: 0.60, score: 0.85 },
      { word: 'respaldo', start: 0.65, end: 1.15, score: 0.92 },
      { word: 'acústico', start: 1.20, end: 1.65, score: 0.91 },
      { word: 'sin', start: 1.70, end: 1.85, score: 0.88 },
      { word: 'anclas.', start: 1.90, end: 2.20, score: 0.93 },
    ],
    flowWords: [
      { word: 'Prueba', start: 1.00, end: 1.20, score: 0.10 },
      { word: 'de', start: 1.22, end: 1.30, score: 0.05 },
      { word: 'respaldo', start: 1.35, end: 1.70, score: 0.12 },
      { word: 'acústico', start: 1.75, end: 2.10, score: 0.08 },
      { word: 'sin', start: 2.15, end: 2.30, score: 0.11 },
      { word: 'anclas.', start: 2.35, end: 2.80, score: 0.09 },
    ],
  };

  const { retimingJson, setptsExpr } = buildFlowToCiroRetimingPlan({
    flowSamples,
    flowDurationSec: 4.0,
    flowFps: 24,
    ciroSamples,
    ciroDurationSec: 3.0,
    copyText,
    escenaNum: 5,
    dualAlignment: zeroAnchorAlignment,
  });

  assert.equal(retimingJson.version_formato, 'flow-retiming-1');
  assert.equal(retimingJson.escena, 5);
  assert.equal(retimingJson.resumen_sincronizacion.audio_ciro_modificado, false);
  assert.equal(retimingJson.segmentos_video[0].tipo, 'pausa_inicial');
  assert.equal(retimingJson.segmentos_video[0].velocidad_video, 1.0);
  const lastSeg = retimingJson.segmentos_video[retimingJson.segmentos_video.length - 1];
  assert.equal(lastSeg.tipo, 'pausa_final');
  assert.equal(lastSeg.velocidad_video, 1.0);
  assert.ok(setptsExpr.length > 0);
});

test('buildPhoneticRetimingPlan detects asymmetric pauses, avoids absorbing valid anchors after omission bridge, and smooths extreme pause speeds', () => {
  const copyText = '¿Y tú qué opinas de esos errores del código manual.';
  const ciroWords = [
    { word: '¿Y', start: 0.20, end: 0.30, score: 0.85 },
    { word: 'tú', start: 0.32, end: 0.46, score: 0.88 },
    // Ciro-only asymmetric pause of 0.32s after a 0.26s group
    { word: 'qué', start: 0.78, end: 0.94, score: 0.90 },
    { word: 'opinas', start: 0.96, end: 1.38, score: 0.92 },
    { word: 'de', start: 1.42, end: 1.54, score: 0.86 },
    { word: 'esos', start: 1.56, end: 1.88, score: 0.91 },
    // "errores" omitted in Flow, followed by valid anchors "del", "código", "manual."
    { word: 'errores', start: 1.92, end: 2.38, score: 0.89 },
    { word: 'del', start: 2.42, end: 2.60, score: 0.87 },
    { word: 'código', start: 2.64, end: 3.08, score: 0.94 },
    { word: 'manual.', start: 3.12, end: 3.62, score: 0.93 },
  ];
  const flowWords = [
    { word: '¿Y', start: 0.30, end: 0.38, score: 0.82 },
    { word: 'tú', start: 0.40, end: 0.52, score: 0.84 },
    // Flow has only 0.06s gap here while Ciro has 0.32s gap
    { word: 'qué', start: 0.58, end: 0.74, score: 0.89 },
    { word: 'opinas', start: 0.76, end: 1.18, score: 0.91 },
    { word: 'de', start: 1.22, end: 1.34, score: 0.85 },
    { word: 'esos', start: 1.36, end: 1.66, score: 0.90 },
    // Omitted in Flow (score 0.20), next anchor "del" starts at 1.84 (0.18s after 1.66)
    { word: 'errores', start: 1.68, end: 1.80, score: 0.20 },
    { word: 'del', start: 1.84, end: 2.02, score: 0.65 },
    { word: 'código', start: 2.06, end: 2.50, score: 0.92 },
    { word: 'manual.', start: 2.54, end: 3.04, score: 0.90 },
  ];

  const { retimingJson } = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(24000 * 4),
    flowDurationSec: 3.60,
    flowFps: 24,
    ciroSamples: new Float32Array(24000 * 4),
    ciroDurationSec: 4.00,
    copyText,
    escenaNum: 7,
    dualAlignment: {
      ciroWords,
      flowWords,
      ciroBounds: { startSec: 0.20, endSec: 3.62 },
      flowBounds: { startSec: 0.30, endSec: 3.04 },
    },
  });

  const segments = retimingJson.segmentos_video;
  const pauseAfterTu = segments.find((s) => s.tipo === 'pausa' && Math.abs(s.ciro_rango_seg[0] - 0.46) <= 0.02);
  assert.ok(pauseAfterTu, 'Expected asymmetric Ciro pause after "¿Y tú" to be isolated as a pausa segment');
  // Unsmoothed speed would be 0.06 / 0.32 = 0.188x; smoothing expands Flow span so speed > 0.25x
  assert.ok(pauseAfterTu.velocidad_video > 0.25, `Expected smoothed pause speed > 0.25x, got ${pauseAfterTu.velocidad_video}`);

  const bridgeSeg = segments.find((s) => s.accion === 'puente_omision_flow');
  assert.ok(bridgeSeg, 'Expected puente_omision_flow segment for omitted word "errores"');
  assert.ok(!bridgeSeg.texto.includes('código'), 'Bridge must not absorb valid subsequent anchors "del código manual."');
  assert.equal(bridgeSeg.ciro_rango_seg[1], 2.42);
  assert.equal(bridgeSeg.flow_rango_seg[1], 1.84);

  // Real Flow transcript & omission registry even when flowTranscript is omitted (targetScene !== 'auto')
  assert.equal(retimingJson.omisiones_flow_detectadas.length, 1);
  assert.equal(retimingJson.omisiones_flow_detectadas[0].texto, 'errores');
  assert.ok(!retimingJson.transcripcion_flow_detectada.includes('errores'));

  // Calibrated upstream coverage windows: puente_omision_flow triggers mandatory B-roll, normal pauses only enter naturalPauseWindows
  const { extractUpstreamCoverageWindowsFromRetiming } = require('../lib/flow-phonetic-retime.cjs');
  const upstream = extractUpstreamCoverageWindowsFromRetiming({
    sceneIndex: 7,
    sceneStartMs: 72000,
    retimingJson,
  });
  assert.equal(upstream.mandatoryVisualCoverageWindows.length, 1);
  assert.equal(upstream.mandatoryVisualCoverageWindows[0].reason, 'puente_omision_flow');
  assert.ok(upstream.naturalPauseWindows.length >= 1);
});

test('head and tail Flow omissions emit explicit voz puente_omision_flow segments instead of hiding tail speech inside pausa_final', () => {
  const { extractUpstreamCoverageWindowsFromRetiming } = require('../lib/flow-phonetic-retime.cjs');
  const copyText = 'Escucha bien esto funciona mejor ahora siempre';
  const ciroWords = [
    { word: 'Escucha', start: 0.12, end: 0.56, score: 0.91 },
    { word: 'bien', start: 0.60, end: 0.92, score: 0.90 },
    { word: 'esto', start: 0.96, end: 1.32, score: 0.93 },
    { word: 'funciona', start: 1.36, end: 1.94, score: 0.94 },
    { word: 'mejor', start: 1.98, end: 2.38, score: 0.92 },
    { word: 'ahora', start: 2.42, end: 2.86, score: 0.91 },
    { word: 'siempre', start: 2.90, end: 3.40, score: 0.90 },
  ];
  // Head word "Escucha" omitted (< 0.35); tail words "ahora siempre" omitted (< 0.35)
  const flowWords = [
    { word: 'Escucha', start: 0.10, end: 0.14, score: 0.11 },
    { word: 'bien', start: 0.20, end: 0.50, score: 0.88 },
    { word: 'esto', start: 0.54, end: 0.90, score: 0.91 },
    { word: 'funciona', start: 0.94, end: 1.50, score: 0.93 },
    { word: 'mejor', start: 1.54, end: 1.96, score: 0.90 },
    { word: 'ahora', start: 1.98, end: 2.04, score: 0.14 },
    { word: 'siempre', start: 2.05, end: 2.10, score: 0.12 },
  ];

  const { retimingJson } = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(16000 * 3),
    flowSampleRate: 16000,
    flowDurationSec: 3.0,
    flowFps: 24,
    ciroSamples: new Float32Array(24000 * 4),
    ciroSampleRate: 24000,
    ciroDurationSec: 4.0,
    copyText,
    escenaNum: 8,
    dualAlignment: {
      ciroWords,
      flowWords,
      ciroBounds: { startSec: 0.12, endSec: 3.40 },
      flowBounds: { startSec: 0.20, endSec: 1.96 },
    },
  });

  const segs = retimingJson.segmentos_video;
  const bridges = segs.filter((s) => s.accion === 'puente_omision_flow');
  assert.equal(bridges.length, 2, `Expected head + tail puente_omision_flow bridges, got ${JSON.stringify(segs)}`);
  assert.equal(bridges[0].tipo, 'voz');
  assert.match(bridges[0].texto, /Escucha/);
  assert.equal(bridges[1].tipo, 'voz');
  assert.match(bridges[1].texto, /ahora siempre/);
  assert.ok(Math.abs(bridges[1].ciro_rango_seg[1] - 3.40) <= 0.01);

  const tailPause = segs[segs.length - 1];
  assert.equal(tailPause.tipo, 'pausa_final');
  assert.ok(tailPause.ciro_rango_seg[0] >= 3.39, `pausa_final must start after last spoken Ciro word (3.40s), got ${tailPause.ciro_rango_seg[0]}`);

  const upstream = extractUpstreamCoverageWindowsFromRetiming({
    sceneIndex: 8,
    sceneStartMs: 10000,
    retimingJson,
  });
  assert.equal(upstream.mandatoryVisualCoverageWindows.filter((w) => w.reason === 'puente_omision_flow').length, 2);

  // Backup extractor guard: even if an omission range lacks a puente_omision_flow segment, extractor still covers it
  const syntheticMissingBridge = {
    version_formato: 'flow-retiming-1',
    duracion_objetivo_seg: 4.0,
    resumen_sincronizacion: { metodo_alineacion: 'wav2vec2_ctc', ratio_anclas_validas: 0.8 },
    omisiones_flow_detectadas: [{ texto: 'oculto', ciro_rango_seg: [2.5, 3.2] }],
    segmentos_video: [
      { tipo: 'voz', accion: 'normal', ciro_rango_seg: [0, 3.5], velocidad_video: 1.0 },
      { tipo: 'pausa_final', accion: 'normal', ciro_rango_seg: [3.5, 4.0], velocidad_video: 1.0 },
    ],
  };
  const backupCov = extractUpstreamCoverageWindowsFromRetiming({
    sceneIndex: 9,
    sceneStartMs: 20000,
    retimingJson: syntheticMissingBridge,
  });
  assert.ok(
    backupCov.mandatoryVisualCoverageWindows.some((w) => w.startMs === 22500 && w.endMs === 23200),
    `Expected backup coverage for uncovered omission, got ${JSON.stringify(backupCov.mandatoryVisualCoverageWindows)}`,
  );
});

test('micro-pauses < 0.08s collapse cleanly, consecutive voz speed jumps smooth within 42ms, and dtw_fallback/low anchors/mute audio emit low_phonetic_confidence', () => {
  const { extractUpstreamCoverageWindowsFromRetiming } = require('../lib/flow-phonetic-retime.cjs');
  const { buildFlowToCiroRetimingPlan } = require('../lib/montage-service.cjs');

  // 1. Dual sample rate 16k Flow + 24k Ciro in DTW fallback produces ~1.0x mapping (no 1.5x distortion) and emits low_phonetic_confidence
  const flow16 = new Float32Array(16000 * 4);
  const ciro24 = new Float32Array(24000 * 4);
  for (let i = Math.floor(0.2 * 16000); i < Math.floor(3.4 * 16000); i++) {
    flow16[i] = 0.25 * Math.sin((2 * Math.PI * 190 * i) / 16000);
  }
  for (let i = Math.floor(0.2 * 24000); i < Math.floor(3.4 * 24000); i++) {
    ciro24[i] = 0.25 * Math.sin((2 * Math.PI * 190 * i) / 24000);
  }
  const dtwRes = buildFlowToCiroRetimingPlan({
    flowSamples: flow16,
    flowSampleRate: 16000,
    flowDurationSec: 4.0,
    flowFps: 24,
    ciroSamples: ciro24,
    ciroSampleRate: 24000,
    ciroDurationSec: 4.0,
    copyText: 'Prueba precisa con frecuencias distintas.',
    escenaNum: 3,
    usePhonetic: false,
  });
  assert.equal(dtwRes.retimingJson.resumen_sincronizacion.metodo_alineacion, 'dtw_fallback');
  assert.ok(
    Math.abs(dtwRes.retimingJson.resumen_sincronizacion.velocidad_media_video - 1.0) < 0.15,
    `Expected ~1.0x speed across 16k/24k without 1.5x distortion, got ${dtwRes.retimingJson.resumen_sincronizacion.velocidad_media_video}`,
  );
  const dtwCov = extractUpstreamCoverageWindowsFromRetiming({
    sceneIndex: 3,
    sceneStartMs: 0,
    retimingJson: dtwRes.retimingJson,
  });
  assert.ok(
    dtwCov.mandatoryVisualCoverageWindows.some((w) => w.reason === 'low_phonetic_confidence'),
    `Expected low_phonetic_confidence window on dtw_fallback, got ${JSON.stringify(dtwCov.mandatoryVisualCoverageWindows)}`,
  );

  // 2. Extreme pause freeze emits pause_extreme_freeze and low anchor ratio emits low_phonetic_confidence
  const extremePauseCov = extractUpstreamCoverageWindowsFromRetiming({
    sceneIndex: 4,
    sceneStartMs: 4000,
    retimingJson: {
      version_formato: 'flow-retiming-1',
      duracion_objetivo_seg: 4.0,
      resumen_sincronizacion: { metodo_alineacion: 'wav2vec2_ctc', ratio_anclas_validas: 0.9 },
      omisiones_flow_detectadas: [],
      segmentos_video: [
        { tipo: 'voz', accion: 'normal', ciro_rango_seg: [0, 1.5], velocidad_video: 1.0 },
        { tipo: 'pausa', accion: 'estirar_pausa', ciro_rango_seg: [1.5, 2.2], velocidad_video: 0.25 },
        { tipo: 'voz', accion: 'normal', ciro_rango_seg: [2.2, 4.0], velocidad_video: 1.0 },
      ],
    },
  });
  assert.ok(
    extremePauseCov.mandatoryVisualCoverageWindows.some((w) => w.reason === 'pause_extreme_freeze' && w.startMs === 5500 && w.endMs === 6200),
    `Expected pause_extreme_freeze window, got ${JSON.stringify(extremePauseCov.mandatoryVisualCoverageWindows)}`,
  );

  // 3. Consecutive voz speed jump smoothing across a clause boundary keeps residual error <= 42ms while eliminating micro-pauses < 0.08s
  const smoothCopy = 'Uno dos tres. Cuatro cinco seis.';
  const smoothCiro = [
    { word: 'Uno', start: 0.10, end: 0.40, score: 0.92 },
    { word: 'dos', start: 0.42, end: 0.72, score: 0.92 },
    { word: 'tres.', start: 0.74, end: 1.04, score: 0.92 },
    // Tiny 0.05s micro-pause (< 0.08s) between two clauses with different local speech rates
    { word: 'Cuatro', start: 1.09, end: 1.49, score: 0.92 },
    { word: 'cinco', start: 1.51, end: 1.91, score: 0.92 },
    { word: 'seis.', start: 1.93, end: 2.33, score: 0.92 },
  ];
  // First clause slightly slower in Flow (0.64x), second clause faster (1.33x) -> speed jump > 0.40
  const smoothFlow = [
    { word: 'Uno', start: 0.10, end: 0.28, score: 0.91 },
    { word: 'dos', start: 0.30, end: 0.48, score: 0.91 },
    { word: 'tres.', start: 0.50, end: 0.70, score: 0.91 },
    { word: 'Cuatro', start: 0.75, end: 1.29, score: 0.91 },
    { word: 'cinco', start: 1.31, end: 1.85, score: 0.91 },
    { word: 'seis.', start: 1.87, end: 2.38, score: 0.91 },
  ];
  const smoothPlan = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(16000 * 3),
    flowSampleRate: 16000,
    flowDurationSec: 3.0,
    flowFps: 24,
    ciroSamples: new Float32Array(24000 * 3),
    ciroSampleRate: 24000,
    ciroDurationSec: 3.0,
    copyText: smoothCopy,
    escenaNum: 10,
    dualAlignment: {
      ciroWords: smoothCiro,
      flowWords: smoothFlow,
      ciroBounds: { startSec: 0.10, endSec: 2.33 },
      flowBounds: { startSec: 0.10, endSec: 2.38 },
    },
  });
  const summ = smoothPlan.retimingJson.resumen_sincronizacion;
  assert.equal(summ.metodo_alineacion, 'wav2vec2_ctc');
  assert.equal(typeof summ.error_residual_anclas_ms, 'number');
  assert.ok(summ.error_residual_anclas_ms <= 42, `Expected smoothed anchor residual <= 42ms, got ${summ.error_residual_anclas_ms}`);
  assert.equal(typeof summ.max_salto_velocidad, 'number');
  assert.equal(summ.ratio_anclas_validas, 1);
  // No micro-pauses < 0.08s survive between voz segments
  const microPauses = smoothPlan.retimingJson.segmentos_video.filter(
    (s) => s.tipo === 'pausa' && (s.ciro_rango_seg[1] - s.ciro_rango_seg[0]) < 0.08,
  );
  assert.equal(microPauses.length, 0);
});

test('edge-case hardening: ratio_anclas_validas=null does not trigger low_phonetic_confidence, short final words stay voz, and boundary omissions never invert or zero-span', () => {
  const { extractUpstreamCoverageWindowsFromRetiming } = require('../lib/flow-phonetic-retime.cjs');

  // 1. ratio_anclas_validas: null must NOT falsely trigger low_phonetic_confidence
  const covNull = extractUpstreamCoverageWindowsFromRetiming({
    sceneIndex: 1,
    sceneStartMs: 0,
    retimingJson: {
      duracion_objetivo_seg: 5.0,
      resumen_sincronizacion: { metodo_alineacion: 'wav2vec2_ctc', ratio_anclas_validas: null },
      segmentos_video: [{ tipo: 'voz', accion: 'mantener_1x', ciro_rango_seg: [0, 5], velocidad_video: 1.0 }],
    },
  });
  assert.equal(covNull.mandatoryVisualCoverageWindows.length, 0);

  // 2. Short final word (<0.12s after previous anchor) must NEVER be mislabeled as pausa_final
  const ciroShortTail = [
    { word: 'Uno', start: 0.10, end: 0.50, score: 0.9 },
    { word: 'dos', start: 0.55, end: 0.95, score: 0.9 },
    { word: 'tres', start: 1.00, end: 1.40, score: 0.9 },
    { word: 'cuatro.', start: 1.45, end: 1.85, score: 0.9 },
    { word: 'Sí.', start: 1.86, end: 1.94, score: 0.9 },
  ];
  const shortTailPlan = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(16000 * 3).fill(0.1),
    flowSampleRate: 16000,
    flowDurationSec: 3.0,
    ciroSamples: new Float32Array(24000 * 3).fill(0.1),
    ciroSampleRate: 24000,
    ciroDurationSec: 3.0,
    copyText: 'Uno dos tres cuatro. Sí.',
    dualAlignment: {
      ciroWords: ciroShortTail,
      flowWords: ciroShortTail.map((w) => ({ ...w })),
      ciroBounds: { startSec: 0.10, endSec: 1.94 },
      flowBounds: { startSec: 0.10, endSec: 1.94 },
    },
  });
  const mislabeled = shortTailPlan.retimingJson.segmentos_video.find(
    (s) => s.texto && s.texto.includes('Sí.') && s.tipo === 'pausa_final',
  );
  assert.equal(mislabeled, undefined, `Spoken final word must not be labeled pausa_final: ${JSON.stringify(shortTailPlan.retimingJson.segmentos_video)}`);
  const vozSi = shortTailPlan.retimingJson.segmentos_video.find((s) => s.texto && s.texto.includes('Sí.') && s.tipo === 'voz');
  assert.ok(vozSi, 'Final word Sí. must remain in a voz segment');

  // 3. Tail omission starting near ciroDurationSec must NEVER create zero-width or inverted ciro_rango_seg
  const ciroEdgeTail = [
    { word: 'Uno', start: 0.10, end: 0.50, score: 0.9 },
    { word: 'dos', start: 0.55, end: 0.95, score: 0.9 },
    { word: 'tres', start: 1.00, end: 1.40, score: 0.9 },
    { word: 'cuatro.', start: 1.45, end: 2.96, score: 0.9 },
    { word: 'y', start: 2.96, end: 2.98, score: 0.9 },
    { word: 'oculto', start: 2.98, end: 3.00, score: 0.9 },
  ];
  const flowEdgeTail = [
    ...ciroEdgeTail.slice(0, 5).map((w) => ({ ...w })),
    { word: 'oculto', start: 2.98, end: 2.99, score: 0.1 },
  ];
  const edgeTailPlan = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(16000 * 3).fill(0.1),
    flowSampleRate: 16000,
    flowDurationSec: 3.0,
    ciroSamples: new Float32Array(24000 * 3).fill(0.1),
    ciroSampleRate: 24000,
    ciroDurationSec: 3.0,
    copyText: 'Uno dos tres cuatro. y oculto',
    dualAlignment: {
      ciroWords: ciroEdgeTail,
      flowWords: flowEdgeTail,
      ciroBounds: { startSec: 0.10, endSec: 3.00 },
      flowBounds: { startSec: 0.10, endSec: 2.98 },
    },
  });
  for (const seg of edgeTailPlan.retimingJson.segmentos_video) {
    assert.ok(
      seg.ciro_rango_seg[1] > seg.ciro_rango_seg[0],
      `Segment must have strictly positive Ciro span, got ${JSON.stringify(seg)}`,
    );
  }
  assert.ok(
    edgeTailPlan.retimingJson.segmentos_video.some((s) => s.accion === 'puente_omision_flow' && /oculto/.test(s.texto || '')),
    'Tail omission near clip end must remain covered by puente_omision_flow',
  );

  // 4. Head omission with immediate Flow speech (fFirst = 0.0) must never produce zero-width Flow span
  const ciroHeadEdge = [
    { word: 'Omitida', start: 0.04, end: 0.44, score: 0.9 },
    { word: 'primera', start: 0.48, end: 0.92, score: 0.9 },
    { word: 'frase.', start: 0.96, end: 1.40, score: 0.9 },
  ];
  const flowHeadEdge = [
    { word: 'Omitida', start: 0.00, end: 0.02, score: 0.1 },
    { word: 'primera', start: 0.00, end: 0.44, score: 0.9 },
    { word: 'frase.', start: 0.48, end: 0.92, score: 0.9 },
  ];
  const headEdgePlan = buildPhoneticRetimingPlan({
    flowSamples: new Float32Array(16000 * 2).fill(0.1),
    flowSampleRate: 16000,
    flowDurationSec: 2.0,
    ciroSamples: new Float32Array(24000 * 2).fill(0.1),
    ciroSampleRate: 24000,
    ciroDurationSec: 2.0,
    copyText: 'Omitida primera frase.',
    dualAlignment: {
      ciroWords: ciroHeadEdge,
      flowWords: flowHeadEdge,
      ciroBounds: { startSec: 0.04, endSec: 1.40 },
      flowBounds: { startSec: 0.00, endSec: 0.92 },
    },
  });
  for (const seg of headEdgePlan.retimingJson.segmentos_video) {
    assert.ok(
      seg.flow_rango_seg[1] > seg.flow_rango_seg[0],
      `Segment must have strictly positive Flow span, got ${JSON.stringify(seg)}`,
    );
  }
});

test('alignDualPhoneticWords propagates distinct ciroSampleRate (24kHz) and flowSampleRate (16kHz / 48kHz) into alignDualPhoneticSync without 1.5x-2x time distortion', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { alignDualPhoneticWords } = require('../lib/flow-phonetic-retime.cjs');
  const phoneticWorker = require('../lib/phonetic-align-worker.cjs');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dual-sr-sync-'));
  const prevAlignRoot = process.env.VOZ_CIRO_ALIGNMENT_ROOT;
  const prevAlignPy = process.env.VOZ_CIRO_ALIGNMENT_PYTHON;
  const prevDisable = process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN;

  t.after(() => {
    if (prevAlignRoot === undefined) delete process.env.VOZ_CIRO_ALIGNMENT_ROOT;
    else process.env.VOZ_CIRO_ALIGNMENT_ROOT = prevAlignRoot;
    if (prevAlignPy === undefined) delete process.env.VOZ_CIRO_ALIGNMENT_PYTHON;
    else process.env.VOZ_CIRO_ALIGNMENT_PYTHON = prevAlignPy;
    if (prevDisable === undefined) delete process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN;
    else process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN = prevDisable;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(tmpRoot, 'models', 'alignment'), { recursive: true });
  const captureFile = path.join(tmpRoot, 'captured_request.json');
  const fakePy = path.join(tmpRoot, 'fake_python.sh');
  // Fake oneshot runner inspects the exact request JSON produced by alignDualPhoneticSync ($3 = reqFile, $4 = outFile)
  // and computes actual durations from raw float32 byte length divided by ciroSampleRate and flowSampleRate!
  const helperJs = path.join(tmpRoot, 'oneshot_helper.cjs');
  fs.writeFileSync(
    helperJs,
    `const fs = require('node:fs');
const reqFile = process.argv[2];
const outFile = process.argv[3];
const req = JSON.parse(fs.readFileSync(reqFile, 'utf8'));
const ciroSamplesCount = fs.statSync(req.ciroRawFile).size / 4;
const flowSamplesCount = fs.statSync(req.flowRawFile).size / 4;
const ciroSr = Number(req.ciroSampleRate || req.sampleRate || 24000);
const flowSr = Number(req.flowSampleRate || req.sampleRate || 24000);
const ciroDur = ciroSamplesCount / ciroSr;
const flowDur = flowSamplesCount / flowSr;
fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({ req, ciroDur, flowDur }), 'utf8');
const tokens = String(req.copyText || '').split(/\\s+/).filter(Boolean);
const mkWords = (dur) => tokens.map((word, idx) => ({
  word,
  start: Number(((idx * dur) / tokens.length + 0.1).toFixed(3)),
  end: Number((((idx + 0.8) * dur) / tokens.length + 0.1).toFixed(3)),
  score: 0.92,
}));
fs.writeFileSync(outFile, JSON.stringify({
  ok: true,
  device: 'cpu',
  ciroWords: mkWords(ciroDur),
  flowWords: mkWords(flowDur),
  observedFlowTranscript: req.copyText,
  omittedWords: [],
}), 'utf8');
`,
    'utf8',
  );
  fs.writeFileSync(
    fakePy,
    `#!/bin/sh\nexec "${process.execPath}" "${helperJs}" "$4" "$5"\n`,
    { mode: 0o755 },
  );

  process.env.VOZ_CIRO_ALIGNMENT_ROOT = tmpRoot;
  process.env.VOZ_CIRO_ALIGNMENT_PYTHON = fakePy;
  delete process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN;

  // 3.0 seconds of Ciro @ 24kHz (72000 samples) + 3.0 seconds of Flow @ 16kHz (48000 samples)
  const ciro24k = new Float32Array(24000 * 3);
  const flow16k = new Float32Array(16000 * 3);
  for (let i = Math.floor(0.15 * 24000); i < Math.floor(2.70 * 24000); i++) {
    ciro24k[i] = 0.25 * Math.sin((2 * Math.PI * 180 * i) / 24000);
  }
  for (let i = Math.floor(0.15 * 16000); i < Math.floor(2.70 * 16000); i++) {
    flow16k[i] = 0.25 * Math.sin((2 * Math.PI * 180 * i) / 16000);
  }

  const syncRes = alignDualPhoneticWords({
    ciroSamples: ciro24k,
    flowSamples: flow16k,
    ciroSampleRate: 24000,
    flowSampleRate: 16000,
    copyText: 'Sincronía exacta entre frecuencias distintas',
  });
  assert.ok(syncRes, 'Expected alignDualPhoneticWords sync call to return aligned words');
  const captured16 = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
  assert.equal(captured16.req.ciroSampleRate, 24000);
  assert.equal(captured16.req.flowSampleRate, 16000);
  assert.equal(captured16.ciroDur, 3.0);
  assert.equal(captured16.flowDur, 3.0, 'Flow 16kHz duration must be 3.0s, not 2.0s (48000 / 24000)');
  assert.ok(Math.abs(captured16.req.flowEndSec - 2.70) <= 0.05, `Expected flowEndSec ~2.70s at 16kHz, got ${captured16.req.flowEndSec}`);

  // Also test 48kHz Flow (3.0s = 144000 samples) without explicit flowBounds to test fallback flowLen / effFlowSr
  const flow48k = new Float32Array(48000 * 3);
  const directSync48 = phoneticWorker.alignDualPhoneticSync({
    ciroSamples: ciro24k,
    flowSamples: flow48k,
    ciroSampleRate: 24000,
    flowSampleRate: 48000,
    copyText: 'Prueba cuarenta y ocho kilohercios',
  });
  assert.ok(directSync48);
  const captured48 = JSON.parse(fs.readFileSync(captureFile, 'utf8'));
  assert.equal(captured48.req.ciroSampleRate, 24000);
  assert.equal(captured48.req.flowSampleRate, 48000);
  assert.equal(captured48.req.ciroEndSec, 3.0);
  assert.equal(captured48.req.flowEndSec, 3.0, 'Flow 48kHz fallback flowEndSec must be 3.0s, not 6.0s (144000 / 24000)');
});
