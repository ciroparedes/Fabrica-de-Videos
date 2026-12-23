'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const montageLib = require('../lib/montage-service.cjs');
const fileLock = require('../../../packages/core/file-lock.cjs');

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function makeSilentMp4(outPath, durationSec = 0.4) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(
    ffmpegPath,
    [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', `color=c=black:s=160x288:r=24:d=${durationSec}`,
      '-f', 'lavfi', '-i', `anullsrc=r=16000:cl=mono:d=${durationSec}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      outPath,
    ],
    { stdio: 'pipe' },
  );
}

test('collectUpstreamCoverageForMerge reads resumen_sincronizacion.{metodo_alineacion, indice_fluidez_pct} and supports legacy top-level fallback', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-retiming-guard-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const scenes = [{ escena: 1, duracion_seg: 5, copy: 'Hola mundo esto es una prueba limpia.' }];

  // 1. Real flow-retiming-1 JSON schema (nested under resumen_sincronizacion)
  writeJson(path.join(tmpDir, 'retiming_clean.json'), {
    schemaVersion: 'flow-retiming-1',
    escena: 1,
    omisiones_flow_detectadas: [],
    resumen_sincronizacion: {
      metodo_alineacion: 'wav2vec2_ctc',
      indice_fluidez_pct: 92,
      audio_ciro_modificado: false,
    },
    segmentos_video: [],
    palabras_sincronizadas: [],
  });

  const metaClean = {
    selectedTakeByScene: { '1': 'take_1' },
    takesByScene: {
      '1': [{ takeId: 'take_1', origUploadName: 'flow_s1.mp4', retimingFileName: 'retiming_clean.json' }],
    },
  };
  const minorOmissionMap = new Map([
    [1, {
      file: '/tmp/flow_s1.mp4',
      validation: {
        omittedWords: ['una'],
        coverageRatio: 0.96,
        minWordScore: 0.62,
        tailTruncated: false,
      },
    }],
  ]);

  const cleanResult = montageLib.collectUpstreamCoverageForMerge(tmpDir, scenes, metaClean, minorOmissionMap);
  assert.equal(
    cleanResult.mandatoryVisualCoverageWindows.length,
    0,
    'Clean resumen_sincronizacion (wav2vec2_ctc + fluidez >= 80 + 0 omissions) must suppress non-major Flow omission fallback',
  );

  // 2. Major Flow omission STILL triggers mandatory visual coverage even when retiming is clean
  const majorOmissionMap = new Map([
    [1, {
      file: '/tmp/flow_s1.mp4',
      validation: {
        omittedWords: ['esto', 'es', 'prueba'],
        coverageRatio: 0.72,
        minWordScore: 0.15,
        tailTruncated: true,
      },
    }],
  ]);
  const majorResult = montageLib.collectUpstreamCoverageForMerge(tmpDir, scenes, metaClean, majorOmissionMap);
  assert.equal(majorResult.mandatoryVisualCoverageWindows.length, 1);
  assert.equal(majorResult.mandatoryVisualCoverageWindows[0].reason, 'omissions_detected');

  // 3. Low fluidez (< 80) in resumen_sincronizacion does NOT set hasCleanPhoneticRetiming
  writeJson(path.join(tmpDir, 'retiming_low.json'), {
    schemaVersion: 'flow-retiming-1',
    escena: 1,
    omisiones_flow_detectadas: [],
    resumen_sincronizacion: {
      metodo_alineacion: 'wav2vec2_ctc',
      indice_fluidez_pct: 68,
    },
    segmentos_video: [],
    palabras_sincronizadas: [],
  });
  const metaLow = {
    selectedTakeByScene: { '1': 'take_low' },
    takesByScene: {
      '1': [{ takeId: 'take_low', origUploadName: 'flow_s1.mp4', retimingFileName: 'retiming_low.json' }],
    },
  };
  const lowResult = montageLib.collectUpstreamCoverageForMerge(tmpDir, scenes, metaLow, minorOmissionMap);
  assert.equal(lowResult.mandatoryVisualCoverageWindows.length, 1);
  assert.equal(lowResult.mandatoryVisualCoverageWindows[0].reason, 'omissions_detected');

  // 4. Backward-compatible fallback for legacy synthetic fixtures with top-level metodo_alineacion/fluidez_pct
  writeJson(path.join(tmpDir, 'retiming_legacy.json'), {
    escena: 1,
    metodo_alineacion: 'phonetic_forced_alignment',
    fluidez_pct: 88,
    omisiones_flow_detectadas: [],
    segmentos_video: [],
    palabras_sincronizadas: [],
  });
  const metaLegacy = {
    selectedTakeByScene: { '1': 'take_legacy' },
    takesByScene: {
      '1': [{ takeId: 'take_legacy', origUploadName: 'flow_s1.mp4', retimingFileName: 'retiming_legacy.json' }],
    },
  };
  const legacyResult = montageLib.collectUpstreamCoverageForMerge(tmpDir, scenes, metaLegacy, minorOmissionMap);
  assert.equal(
    legacyResult.mandatoryVisualCoverageWindows.length,
    0,
    'Legacy top-level metodo_alineacion/fluidez_pct fixture must remain backward-compatible',
  );
});

test('syncPendingScenes passes flowAudio.flowCacheKey into alignDualPhoneticWordsAsync and locks projects.json', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-flowcachekey-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'studio-data');
  const projectsRoot = path.join(root, 'projects');
  const episodesRoot = path.join(projectsRoot, 'episodes');
  const runtimeMontageDir = path.join(root, 'runtime-montage');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(projectsRoot, 'proj_1', '02-flow'), { recursive: true });

  const stamp = 'cachetest1';
  const masterWavName = `tts_voz_ciro_1x_fiel_${stamp}.wav`;
  const sceneWavName = `scene_wav_${stamp}_s1.wav`;
  const blueprintName = `blueprint_voz_ciro_flow_${stamp}.json`;
  const samples = new Float32Array(Math.round(montageLib.SR * 0.4));
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * 0.05) * 0.15;
  const wavBuf = montageLib.encodeWavBuf(samples, montageLib.SR);
  fs.writeFileSync(path.join(dataDir, masterWavName), wavBuf);
  fs.writeFileSync(path.join(dataDir, sceneWavName), wavBuf);

  const flowVideoPath = path.join(projectsRoot, 'proj_1', '02-flow', 'scene1.mp4');
  makeSilentMp4(flowVideoPath, 0.4);

  writeJson(path.join(dataDir, blueprintName), {
    titulo: 'Prueba Cache Key',
    escenas: [{ escena: 1, duracion_seg: 0.4, copy: 'Hola prueba', copy_original: 'Hola prueba' }],
  });
  writeJson(path.join(dataDir, `session_meta_${stamp}.json`), {
    masterWavFileName: masterWavName,
    revision: stamp,
    sceneRevisions: { '1': 'rev1' },
    sceneWavs: [{ escena: 1, fileName: sceneWavName, durationSec: 0.4 }],
    takesByScene: {},
    selectedTakeByScene: {},
    finalVideo: null,
    documents: [],
  });
  writeJson(path.join(dataDir, 'projects.json'), [
    {
      id: 'proj_1',
      name: 'Proyecto Cache',
      masterWavFileName: masterWavName,
      jsonFileName: blueprintName,
      voiceId: 'v1',
      scriptText: 'Hola prueba',
      calibration: { status: 'ready' },
      resources: [],
    },
  ]);

  const capturedAlignCalls = [];
  const expectedFlowCacheKey = 'flow_cache_key_9f8e7d6c5b';
  const fakeFlowWav = path.join(root, 'extracted_flow_16k.wav');
  fs.writeFileSync(fakeFlowWav, montageLib.encodeWavBuf(new Float32Array(6400), 16000));

  const mockPhoneticWorker = {
    extractFlowAudios16kBatchAsync: async (paths) =>
      paths.map(() => ({
        wavPath: fakeFlowWav,
        flowCacheKey: expectedFlowCacheKey,
        floatSamples: new Float32Array(6400),
        sampleRate: 16000,
        cleanup: () => {},
      })),
    transcribeWavBufferLocalAsync: async () => 'Hola prueba',
  };

  const mockFlowPhoneticRetime = {
    ...require('../lib/flow-phonetic-retime.cjs'),
    alignDualPhoneticWordsAsync: async (opts) => {
      capturedAlignCalls.push({
        flowCacheKey: opts.flowCacheKey,
        flowWavFile: opts.flowWavFile,
        copyText: opts.copyText,
      });
      return {
        method: 'wav2vec2_ctc',
        ciroCacheHit: false,
        ciroWords: [
          { word: 'hola', startSec: 0.05, endSec: 0.18, score: 0.9 },
          { word: 'prueba', startSec: 0.2, endSec: 0.35, score: 0.9 },
        ],
        flowWords: [
          { word: 'hola', startSec: 0.05, endSec: 0.18, score: 0.9 },
          { word: 'prueba', startSec: 0.2, endSec: 0.35, score: 0.9 },
        ],
        anchors: [
          { word: 'hola', ciroStartSec: 0.05, ciroEndSec: 0.18, flowStartSec: 0.05, flowEndSec: 0.18, score: 0.9 },
          { word: 'prueba', ciroStartSec: 0.2, ciroEndSec: 0.35, flowStartSec: 0.2, flowEndSec: 0.35, score: 0.9 },
        ],
        omittedWords: [],
      };
    },
  };

  const service = montageLib.createMontageService({
    dataDir,
    projectsRoot,
    episodesRoot,
    runtimeMontageDir,
    phoneticWorker: mockPhoneticWorker,
    flowPhoneticRetime: mockFlowPhoneticRetime,
    core: {
      cfg: { root, studioData: dataDir, projectsRoot, episodesRoot },
      fileHash: () => 'a'.repeat(64),
      context: (id) => ({
        project: JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8')).find((p) => p.id === id),
        blueprint: JSON.parse(fs.readFileSync(path.join(dataDir, blueprintName), 'utf8')),
        session: JSON.parse(fs.readFileSync(path.join(dataDir, `session_meta_${stamp}.json`), 'utf8')),
        manifest: { flow: { scenes: [] } },
        inputHash: 'mock_input_hash',
      }),
    },
  });

  const syncOut = await service.syncPendingScenes('proj_1', {
    targetItems: [
      {
        scene: 1,
        file: flowVideoPath,
        sha256: 'a'.repeat(64),
        validation: { width: 160, height: 288, fps: 24, durationSec: 0.4, hasAudio: true },
      },
    ],
    encodeConcurrency: 1,
  });

  assert.equal(syncOut.results.length, 1);
  assert.equal(capturedAlignCalls.length, 1);
  assert.equal(
    capturedAlignCalls[0].flowCacheKey,
    expectedFlowCacheKey,
    'syncPendingScenes must forward flowAudio.flowCacheKey to alignDualPhoneticWordsAsync',
  );
  assert.equal(
    fs.existsSync(path.join(dataDir, 'projects.json.lock')),
    false,
    'projects.json.lock must be cleanly released after montage commit',
  );
});

test('applyScene1OpenEyesStartGuard nudges Scene 1 flowClipStart <= 4 frames out of onset blink while keeping speed in [0.65, 1.35] and WAV untouched', async () => {
  const baseRetiming = {
    version_formato: 'flow-retiming-1',
    escena: 1,
    duracion_objetivo_seg: 7,
    duracion_flow_original_seg: 8.04,
    fps: 24,
    resumen_sincronizacion: {
      metodo_alineacion: 'wav2vec2_ctc',
      inicio_voz_flow_seg: 0.58,
      inicio_voz_ciro_seg: 0.04,
      audio_ciro_modificado: false,
    },
    segmentos_video: [
      { segmento: 1, tipo: 'pausa_inicial', flow_rango_seg: [0.54, 0.58], ciro_rango_seg: [0, 0.04], velocidad_video: 1, accion: 'mantener_1x' },
      { segmento: 2, tipo: 'voz', texto: 'El chat con IA', flow_rango_seg: [0.58, 1.44], ciro_rango_seg: [0.04, 1.04], velocidad_video: 0.86, accion: 'ralentizar_suave' },
      { segmento: 3, tipo: 'pausa_final', flow_rango_seg: [1.44, 7.19], ciro_rango_seg: [1.04, 7], velocidad_video: 0.965, accion: 'mantener_1x' },
    ],
  };
  const baseSetpts = 'if(lt(T,0.5800),(0.0000+max(0,T-0.5400)*1.00000),(0.0400+max(0,T-0.5800)*1.16279))';

  // 1. Closed eyes at 0.54s (EAR=0.1086) -> opens at +0.12s (0.66s, EAR=0.188), within <= 4 frames (<= 0.16s) and speed >= 0.65
  const probeCalls = [];
  const res = await montageLib.applyScene1OpenEyesStartGuard({
    retimingJson: structuredClone(baseRetiming),
    setptsExpr: baseSetpts,
    flowDurationSec: 8.04,
    ciroDurationSec: 7,
    sceneNum: 1,
    probeEyeBlinksAtTimes: async (times) => {
      probeCalls.push(times);
      return times.map((sec) => {
        if (Math.abs(sec - 0.54) < 0.01) return { sec, faceDetected: true, meanEar: 0.1086, eyesClosed: true };
        if (Math.abs(sec - 0.62) < 0.01 || Math.abs(sec - 0.46) < 0.01) return { sec, faceDetected: true, meanEar: 0.135, eyesClosed: true };
        if (Math.abs(sec - 0.66) < 0.01) return { sec, faceDetected: true, meanEar: 0.188, eyesClosed: false };
        return { sec, faceDetected: true, meanEar: 0.21, eyesClosed: false };
      });
    },
  });

  assert.equal(probeCalls.length, 2, 'Should probe flowClipStart first, then candidate deltas in one batch');
  assert.equal(res.adjustedMs, 120);
  assert.ok(Math.abs(res.adjustedMs) <= Math.round((4 / 24) * 1000), 'Shift must stay <= 4 frames @ 24fps');
  assert.deepEqual(res.retimingJson.segmentos_video[0].flow_rango_seg, [0.66, 0.70]);
  assert.deepEqual(res.retimingJson.segmentos_video[1].flow_rango_seg, [0.70, 1.44]);
  const seg1Speed = res.retimingJson.segmentos_video[1].velocidad_video;
  assert.ok(seg1Speed >= 0.65 && seg1Speed <= 1.35, `Expected seg1 speed in [0.65, 1.35], got ${seg1Speed}`);
  assert.equal(res.retimingJson.resumen_sincronizacion.audio_ciro_modificado, false, 'Invariant #1: Ciro WAV must stay untouched');
  assert.equal(res.retimingJson.resumen_sincronizacion.inicio_ojo_abierto_ajustado_ms, 120);
  assert.ok(res.setptsExpr.includes('0.6600'), 'setptsExpr must start video at open-eyed 0.6600s');

  // 2. Healthy open-eyed Scene 1 makes only 1 probe call and changes nothing
  let healthyCalls = 0;
  const healthyRes = await montageLib.applyScene1OpenEyesStartGuard({
    retimingJson: structuredClone(baseRetiming),
    setptsExpr: baseSetpts,
    flowDurationSec: 8.04,
    ciroDurationSec: 7,
    sceneNum: 1,
    probeEyeBlinksAtTimes: async (times) => {
      healthyCalls += 1;
      return times.map((sec) => ({ sec, faceDetected: true, meanEar: 0.22, eyesClosed: false }));
    },
  });
  assert.equal(healthyCalls, 1);
  assert.equal(healthyRes.adjustedMs, 0);
  assert.equal(healthyRes.setptsExpr, baseSetpts);

  // 3. Scene 2+ is never touched and Seatbelt/Vision exceptions fail open without crashing
  let sc2Calls = 0;
  const sc2Res = await montageLib.applyScene1OpenEyesStartGuard({
    retimingJson: structuredClone(baseRetiming),
    setptsExpr: baseSetpts,
    flowDurationSec: 8.04,
    ciroDurationSec: 7,
    sceneNum: 2,
    probeEyeBlinksAtTimes: async () => { sc2Calls += 1; return []; },
  });
  assert.equal(sc2Calls, 0);
  assert.equal(sc2Res.adjustedMs, 0);

  const failOpenRes = await montageLib.applyScene1OpenEyesStartGuard({
    retimingJson: structuredClone(baseRetiming),
    setptsExpr: baseSetpts,
    flowDurationSec: 8.04,
    ciroDurationSec: 7,
    sceneNum: 1,
    probeEyeBlinksAtTimes: async () => { throw new Error('EPERM: Seatbelt blocked Vision'); },
  });
  assert.equal(failOpenRes.adjustedMs, 0);
  assert.equal(failOpenRes.setptsExpr, baseSetpts);
});

test('V02 + Montage: mergeProject propagates stutter_detected & no_speech to upstream-context.json and tryEmitMontageCiroWords reuses voice-clock.json on Flow visual fallback', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-v02-fallback-words-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'studio-data');
  const projectsRoot = path.join(root, 'projects');
  const episodesRoot = path.join(projectsRoot, 'episodes');
  const runtimeMontageDir = path.join(root, 'runtime-montage');
  const projectId = 'proj_v02';
  const episodeId = 'ep-v02-montage-words';
  const epDataDir = path.join(episodesRoot, episodeId, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(projectsRoot, projectId), { recursive: true });
  fs.mkdirSync(epDataDir, { recursive: true });

  const stamp = 'v02stamp';
  const masterWavName = `tts_voz_ciro_1x_fiel_${stamp}.wav`;
  const bpName = `blueprint_voz_ciro_flow_${stamp}.json`;
  // 3 scenes x 12 frames @ 24fps = 0.5s each = 1.5s total (36000 samples @ 24kHz)
  const masterSamples = new Float32Array(montageLib.SR * 1.5);
  for (let i = 0; i < masterSamples.length; i++) masterSamples[i] = Math.sin(i * 0.04) * 0.12;
  fs.writeFileSync(path.join(dataDir, masterWavName), montageLib.encodeWavBuf(masterSamples, montageLib.SR));
  const sceneSamples = masterSamples.slice(0, Math.round(montageLib.SR * 0.5));
  for (const sNum of [1, 2, 3]) {
    fs.writeFileSync(path.join(dataDir, `sw_${sNum}.wav`), montageLib.encodeWavBuf(sceneSamples, montageLib.SR));
  }
  makeSilentMp4(path.join(dataDir, 'synced_s1.mp4'), 0.5);
  makeSilentMp4(path.join(dataDir, 'synced_s2.mp4'), 0.5);

  // Scene 1 retiming looks clean in wav2vec2 (fluidez 94%), yet manifest flags stutter_detected -> MUST still emit stutter_detected window!
  writeJson(path.join(dataDir, 'ret_s1.json'), {
    version_formato: 'flow-retiming-1',
    escena: 1,
    omisiones_flow_detectadas: [],
    resumen_sincronizacion: { metodo_alineacion: 'wav2vec2_ctc', indice_fluidez_pct: 94 },
    segmentos_video: [],
    palabras_sincronizadas: [
      { palabra: 'Uno', ciro_seg: [0.05, 0.22], flow_seg: [0.05, 0.22], desfase_corregido_ms: 0 },
      { palabra: 'dos.', ciro_seg: [0.24, 0.44], flow_seg: [0.24, 0.44], desfase_corregido_ms: 0 },
    ],
  });
  writeJson(path.join(dataDir, 'ret_s2.json'), {
    version_formato: 'flow-retiming-1',
    escena: 2,
    omisiones_flow_detectadas: [],
    resumen_sincronizacion: { metodo_alineacion: 'wav2vec2_ctc', indice_fluidez_pct: 91 },
    segmentos_video: [],
    palabras_sincronizadas: [
      { palabra: 'Tres', ciro_seg: [0.05, 0.22], flow_seg: [0.05, 0.22], desfase_corregido_ms: 0 },
      { palabra: 'cuatro.', ciro_seg: [0.24, 0.44], flow_seg: [0.24, 0.44], desfase_corregido_ms: 0 },
    ],
  });

  writeJson(path.join(dataDir, bpName), {
    titulo: 'Prueba V02 y Fallback Words',
    escenas: [
      { escena: 1, duracion_seg: 0.5, frame_count_24fps: 12, needsFlow: true, copy: 'Uno dos.' },
      { escena: 2, duracion_seg: 0.5, frame_count_24fps: 12, needsFlow: true, copy: 'Tres cuatro.' },
      { escena: 3, duracion_seg: 0.5, frame_count_24fps: 12, needsFlow: true, copy: 'Cinco seis.' },
    ],
  });
  writeJson(path.join(dataDir, `session_meta_${stamp}.json`), {
    masterWavFileName: masterWavName,
    revision: stamp,
    sceneWavs: [
      { escena: 1, fileName: 'sw_1.wav', durationSec: 0.5 },
      { escena: 2, fileName: 'sw_2.wav', durationSec: 0.5 },
      { escena: 3, fileName: 'sw_3.wav', durationSec: 0.5 },
    ],
    takesByScene: {
      '1': [{ takeId: 't1', audioRevision: stamp, duracionSeg: 0.5, origUploadName: 'flow1.mp4', syncedVideoFileName: 'synced_s1.mp4', retimingFileName: 'ret_s1.json' }],
      '2': [{ takeId: 't2', audioRevision: stamp, duracionSeg: 0.5, origUploadName: 'flow2.mp4', syncedVideoFileName: 'synced_s2.mp4', retimingFileName: 'ret_s2.json' }],
    },
    selectedTakeByScene: { '1': 't1', '2': 't2' },
    finalVideo: null,
    documents: [],
  });
  writeJson(path.join(dataDir, 'projects.json'), [
    {
      id: projectId,
      name: 'Proyecto V02',
      masterWavFileName: masterWavName,
      jsonFileName: bpName,
      voiceId: 'v1',
      scriptText: 'Uno dos. Tres cuatro. Cinco seis.',
      calibration: { status: 'ready' },
    },
  ]);

  // Seed Stage 1 voice-clock.json (wav2vec2_ctc) and initial upstream-context.json
  writeJson(path.join(epDataDir, 'voice-clock.json'), {
    schemaVersion: 'studio-technical-1',
    clockAlignmentMethod: 'wav2vec2_ctc',
    source: { kind: 'audio', durationMs: 1500, sha256: 'a'.repeat(64) },
    words: [
      { id: 'w000001', text: 'Uno', startMs: 50, endMs: 220 },
      { id: 'w000002', text: 'dos.', startMs: 240, endMs: 440 },
      { id: 'w000003', text: 'Tres', startMs: 550, endMs: 720 },
      { id: 'w000004', text: 'cuatro.', startMs: 740, endMs: 940 },
      { id: 'w000005', text: 'Cinco', startMs: 1060, endMs: 1240 },
      { id: 'w000006', text: 'seis.', startMs: 1260, endMs: 1460 },
    ],
  });
  writeJson(path.join(epDataDir, 'upstream-context.json'), {
    audienceProfile: 'General',
    mandatoryVisualCoverageWindows: [],
    naturalPauseWindows: [],
    sceneArcMetadata: [],
  });

  const inputHash = 'hash_v02_test';
  const manifest = {
    id: projectId,
    episodeId,
    flow: {
      scenes: [
        {
          scene: 1,
          status: 'ready',
          file: 'projects/proj_v02/02-flow/flow1.mp4',
          inputHash,
          validation: {
            dialogue: 'stutter_detected',
            repeatedSpans: [{ startWordIndex: 0, endWordIndex: 1, text: 'uno dos' }],
          },
        },
        {
          scene: 2,
          status: 'ready',
          file: 'projects/proj_v02/02-flow/flow2.mp4',
          inputHash,
          validation: { dialogue: 'no_speech', coverageRatio: 0 },
        },
        {
          scene: 3,
          status: 'missing_video',
          visualFallback: true,
          inputHash,
        },
      ],
    },
  };
  writeJson(path.join(projectsRoot, projectId, 'manifest.json'), manifest);

  const service = montageLib.createMontageService({
    dataDir,
    projectsRoot,
    episodesRoot,
    runtimeMontageDir,
    core: {
      cfg: { root, studioData: dataDir, projectsRoot, episodesRoot },
      context: () => ({
        project: JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8'))[0],
        blueprint: JSON.parse(fs.readFileSync(path.join(dataDir, bpName), 'utf8')),
        session: JSON.parse(fs.readFileSync(path.join(dataDir, `session_meta_${stamp}.json`), 'utf8')),
        manifest,
        inputHash,
      }),
    },
  });

  const merged = await service.mergeProject(projectId);
  assert.deepEqual(merged.missingVideoScenes, [3]);

  // 1. upstream-context.json must include stutter_detected (scene 1), no_speech (scene 2), and missing_flow_scene (scene 3)
  const writtenUpstream = JSON.parse(fs.readFileSync(path.join(epDataDir, 'upstream-context.json'), 'utf8'));
  const reasonsByScene = new Map(writtenUpstream.mandatoryVisualCoverageWindows.map((w) => [w.sceneIndex, w.reason]));
  assert.equal(reasonsByScene.get(1), 'stutter_detected');
  assert.equal(reasonsByScene.get(2), 'no_speech');
  assert.equal(reasonsByScene.get(3), 'missing_flow_scene');

  // 2. montage-ciro-words.json must NOT abort because Scene 3 fell back to missing_video; it must reuse voice-clock.json words!
  assert.ok(merged.montageWordsPath && fs.existsSync(merged.montageWordsPath), 'Expected montage-ciro-words.json to be emitted');
  const emittedWordsDoc = JSON.parse(fs.readFileSync(merged.montageWordsPath, 'utf8'));
  assert.equal(emittedWordsDoc.words.length, 6);
  assert.equal(emittedWordsDoc.words[4].text, 'Cinco');
  assert.equal(emittedWordsDoc.words[4].startMs, 1060);
  assert.equal(emittedWordsDoc.words[5].text, 'seis.');
  assert.equal(emittedWordsDoc.words[5].endMs, 1460);
});

test('prepareSceneSync slices master WAV on exact 24fps CFR grid (frame_count_24fps / 24) and commitSceneSync serializes session_meta across processes via file-lock.cjs', async (t) => {
  const { spawn } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-cfr-slice-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const dataDir = path.join(root, 'studio-data');
  const projectsRoot = path.join(root, 'projects');
  const episodesRoot = path.join(projectsRoot, 'episodes');
  const runtimeMontageDir = path.join(root, 'runtime-montage');
  const projectId = 'proj_cfr';
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(path.join(projectsRoot, projectId, '02-flow'), { recursive: true });

  const stamp = 'cfrlock1';
  const masterWavName = `tts_voz_ciro_1x_fiel_${stamp}.wav`;
  const bpName = `blueprint_voz_ciro_flow_${stamp}.json`;
  // Scene 1: frame_count_24fps = 13 (13 * 1000 = 13000 samples @ 24kHz), even though duracion_seg is rounded to 0.50!
  // Scene 2: frame_count_24fps = 11 (11 * 1000 = 11000 samples @ 24kHz, [13000..24000])
  // Fill Scene 1 samples with +0.20 and Scene 2 samples with -0.30 so we can verify exact sample boundary 13000!
  const masterSamples = new Float32Array(24000);
  masterSamples.fill(0.20, 0, 13000);
  masterSamples.fill(-0.30, 13000, 24000);
  fs.writeFileSync(path.join(dataDir, masterWavName), montageLib.encodeWavBuf(masterSamples, montageLib.SR));

  const flowVidPath = path.join(projectsRoot, projectId, '02-flow', 'scene2.mp4');
  makeSilentMp4(flowVidPath, 0.5);

  writeJson(path.join(dataDir, bpName), {
    titulo: 'CFR Slice & Lock',
    escenas: [
      { escena: 1, duracion_seg: 0.50, frame_count_24fps: 13, needsFlow: true, copy: 'Primera.' },
      { escena: 2, duracion_seg: 0.50, frame_count_24fps: 11, needsFlow: true, copy: 'Segunda.' },
    ],
  });
  // Deliberately omit pre-sliced sceneWavs so prepareSceneSync slices directly from masterWavPath!
  writeJson(path.join(dataDir, `session_meta_${stamp}.json`), {
    masterWavFileName: masterWavName,
    revision: stamp,
    sceneWavs: [],
    takesByScene: {},
    selectedTakeByScene: {},
    finalVideo: null,
    documents: [],
  });
  writeJson(path.join(dataDir, 'projects.json'), [
    {
      id: projectId,
      name: 'Proyecto CFR Lock',
      masterWavFileName: masterWavName,
      jsonFileName: bpName,
      voiceId: 'v1',
      scriptText: 'Primera. Segunda.',
      calibration: { status: 'ready' },
    },
  ]);

  let capturedCiroSamples = null;
  const fakeFlowWav = path.join(root, 'flow16.wav');
  fs.writeFileSync(fakeFlowWav, montageLib.encodeWavBuf(new Float32Array(8000), 16000));

  const service = montageLib.createMontageService({
    dataDir,
    projectsRoot,
    episodesRoot,
    runtimeMontageDir,
    phoneticWorker: {
      extractFlowAudio16kAsync: async () => ({
        wavPath: fakeFlowWav,
        wavBuf: fs.readFileSync(fakeFlowWav),
        floatSamples: new Float32Array(8000),
        sampleRate: 16000,
        cleanup: () => {},
      }),
    },
    flowPhoneticRetime: {
      ...require('../lib/flow-phonetic-retime.cjs'),
      alignDualPhoneticWordsAsync: async (opts) => {
        capturedCiroSamples = opts.ciroSamples;
        return {
          ciroWords: [{ word: 'Segunda.', start: 0.05, end: 0.35, score: 0.92 }],
          flowWords: [{ word: 'Segunda.', start: 0.05, end: 0.35, score: 0.92 }],
          omittedWords: [],
        };
      },
    },
    renderRetimedFlowVideoWithFfmpeg: async ({ outVideoPath, frameCount }) => {
      fs.writeFileSync(outVideoPath, 'stub-mp4');
      return { outVideoPath, streamCopySpec: montageLib.buildStreamCopySpec(160, 288, frameCount) };
    },
  });

  const prepared2 = await service.prepareSceneSync({
    projectId,
    targetScene: 2,
    videoFilePath: flowVidPath,
    videoFileName: 'scene2.mp4',
  });
  assert.ok(capturedCiroSamples, 'Expected ciroSamples to be sliced from master WAV');
  assert.equal(
    capturedCiroSamples.length,
    11000,
    'Scene 2 slice length must equal frame_count_24fps (11) * 1000 = 11000 samples (not 0.50 * 24000 = 12000)',
  );
  assert.ok(
    capturedCiroSamples[0] < -0.25,
    `Scene 2 slice must start at exact sample 13000 (frame 13, value ~ -0.30), got ${capturedCiroSamples[0]} (old duracion_seg=0.50 would start at 12000 with +0.20!)`,
  );

  // Cross-process file-lock verification on session_meta_<stamp>.json.lock:
  // Hold the lock in a real child OS process for 250ms while committing Scene 1 in child & Scene 2 in parent concurrently;
  // neither take may be lost!
  const montageModulePath = path.resolve(__dirname, '../lib/montage-service.cjs');
  const childScript = `
    const montageLib = require(${JSON.stringify(montageModulePath)});
    const fileLock = require(${JSON.stringify(path.resolve(__dirname, '../../../packages/core/file-lock.cjs'))});
    const path = require('node:path');
    const dataDir = ${JSON.stringify(dataDir)};
    const lockFile = path.join(dataDir, ${JSON.stringify(`session_meta_${stamp}.json.lock`)});
    const svc = montageLib.createMontageService({
      dataDir,
      projectsRoot: ${JSON.stringify(projectsRoot)},
      episodesRoot: ${JSON.stringify(episodesRoot)},
      runtimeMontageDir: ${JSON.stringify(runtimeMontageDir)},
    });
    const rel = fileLock.acquireFileLockSync(lockFile, { action: 'external.hold', coordinationRoot: dataDir, timeoutMs: 3000 });
    process.stdout.write('LOCKED\\n');
    setTimeout(async () => {
      rel();
      await svc.commitSceneSync({
        projectId: ${JSON.stringify(projectId)},
        masterWavName: ${JSON.stringify(masterWavName)},
        stamp: 'child_s1',
        escena: 1,
        expectedSceneRevision: ${JSON.stringify(stamp)},
        preferLatestTake: true,
        isFromProjectFlow: true,
        outVideoFileName: 'child_s1.mp4',
        outRetimingFileName: 'child_r1.json',
        takeDraft: { takeId: 'take_child_s1', audioRevision: ${JSON.stringify(stamp)}, escena: 1, duracionSeg: 13 / 24, fluidezPct: 95 },
      });
      process.exit(0);
    }, 220);
  `;

  const child = spawn(process.execPath, ['-e', childScript], { stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', (chunk) => {
      if (String(chunk).includes('LOCKED')) resolve();
    });
    child.once('error', reject);
  });

  const t0 = Date.now();
  const [, childExit] = await Promise.all([
    service.commitSceneSync(prepared2),
    new Promise((resolve) => child.once('exit', resolve)),
  ]);
  const elapsedMs = Date.now() - t0;
  assert.equal(childExit, 0);
  assert.ok(elapsedMs >= 150, `Parent commitSceneSync must wait for child file-lock release (waited ${elapsedMs}ms)`);

  const finalMeta = JSON.parse(fs.readFileSync(path.join(dataDir, `session_meta_${stamp}.json`), 'utf8'));
  assert.equal(finalMeta.takesByScene['1']?.length, 1, 'Child process take on Scene 1 must be preserved');
  assert.equal(finalMeta.takesByScene['2']?.length, 1, 'Parent process take on Scene 2 must be preserved');
});
