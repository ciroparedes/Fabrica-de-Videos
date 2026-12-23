'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { approval, verifyMaster, rejectedSegments } = require('../lib/voice-alignment.cjs');

function fixture() {
  const rate = 24000;
  const wavBuf = Buffer.alloc(44 + rate * 2);
  wavBuf.write('RIFF'); wavBuf.writeUInt32LE(wavBuf.length - 8, 4); wavBuf.write('WAVEfmt ', 8);
  wavBuf.writeUInt32LE(16, 16); wavBuf.writeUInt16LE(1, 20); wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(rate, 24); wavBuf.writeUInt32LE(rate * 2, 28); wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34); wavBuf.write('data', 36); wavBuf.writeUInt32LE(rate * 2, 40);
  for (let i = 2400; i < 16800; i++) wavBuf.writeInt16LE(Math.round(Math.sin(i * 0.07) * 5000), 44 + i * 2);
  const clock = {
    source: { sha256: createHash('sha256').update(wavBuf).digest('hex'), durationMs: 1000 },
    words: [{ id: 'w000099', text: 'Ticlio.', startMs: 750, endMs: 990 }],
    segments: [{ id: 's1', firstWordId: 'w000099', lastWordId: 'w000099' }],
  };
  const worker = { alignSinglePhoneticAsync: async ({ samples, sampleRate, copyText }) => {
    assert.equal(samples.length, rate);
    assert.equal(sampleRate, rate);
    assert.equal(copyText, 'Ticlio.');
    return { words: [{ start: 0.10, end: 0.70, score: 0.86 }] };
  } };
  return { wavBuf, scriptText: 'Ticlio.', clock, worker };
}

test('el guion de ambas procedencias obliga a conservar el texto enviado a la voz', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-approval-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(approval(root, 'Sin encargo'), null);
  fs.mkdirSync(path.join(root, '00-guion'));
  fs.writeFileSync(path.join(root, '00-guion/script-draft.md'), 'Fueron 32 casos.\n');
  for (const manualScript of [false, true]) {
    fs.writeFileSync(path.join(root, '00-guion/brief.json'), JSON.stringify({ presenter: false, manualScript }));
    assert.equal(approval(root, 'Fueron 32 casos.').presenter, false);
    assert.throws(() => approval(root, 'Fueron 33 casos.'), /guion aprobado/);
  }
});

test('un hueco con señal obliga a realinear, conservar ids y mantener intacto el reloj anterior', async () => {
  const f = fixture();
  const before = JSON.stringify(f.clock);
  const map = await verifyMaster(f);
  assert.equal(JSON.stringify(f.clock), before);
  assert.equal(map.verified, true);
  assert.equal(map.sourceSha256, f.clock.source.sha256);
  assert.deepEqual(map.words, [{ id: 'w000099', text: 'Ticlio.', startMs: 100, endMs: 700 }]);
  assert.equal(map.repairs.length, 1);
  assert.deepEqual(map.diagnostics.map(d => d.reason), ['unmarkedSpeech', 'noSignal']);
  const recheck = await verifyMaster({ ...f, clock: { ...f.clock, words: map.words }, worker: {} });
  assert.deepEqual(recheck.repairs, []);
});

test('no se aprueban silencios, baja confianza, otro guion o un WAV distinto', async () => {
  const f = fixture();
  for (const start of [0.8, 0.1]) {
    const worker = { alignSinglePhoneticAsync: async () => ({ words: [{ start, end: .95, score: start === .8 ? 1 : .01 }] }) };
    await assert.rejects(verifyMaster({ ...f, worker }), /sin alinear|insuficiente/);
  }
  await assert.rejects(verifyMaster({ ...f, scriptText: 'Lima.' }), /guion aprobado/);
  f.wavBuf[44]++;
  await assert.rejects(verifyMaster(f), /no corresponde/);
});

test('la voz nueva verifica sobre el PCM completo antes de crear su reloj', async () => {
  const f = fixture();
  const scenes = [{ copy: 'Ticlio.', duracion_seg: 1 }];
  const map = await verifyMaster({ ...f, clock: null, scenes });
  assert.equal(map.verified, true);
  assert.equal(map.words[0].id, 'w000001');
  assert.equal(map.segments[0].firstWordId, 'w000001');
  assert.equal(map.windows.length, 1);
  await assert.rejects(verifyMaster({ ...f, clock: null, scenes: [{ copy: 'Cusco.' }] }), /guion aprobado/);
});

test('la calibración verifica el guion y la elección de presentador antes de guardar el máster', async t => {
  const vm = require('node:vm');
  const f = fixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-calibration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectId = 'voz';
  const dir = path.join(root, projectId, '00-guion');
  fs.mkdirSync(dir, { recursive: true });
  const original = '  ' + f.scriptText + '\r\n';
  fs.writeFileSync(path.join(dir, 'script-draft.md'), original);
  fs.writeFileSync(path.join(dir, 'brief.json'), JSON.stringify({ presenter: false }));
  let project = { id: projectId };
  const src = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const section = src.slice(src.indexOf('const activeCalibrations ='), src.indexOf('function hydrateProject('));
  let calls = 0, emitted;
  const context = vm.createContext({
    fs, path, DATA_DIR: root, structuredClone, crypto: require('node:crypto'),
    readProjectsRaw: () => [project], listHydratedProjects: () => [project],
    updateProjectRecord: (id, mutate) => (project = structuredClone(mutate(structuredClone(project)))),
    archiveProjectRevision() {}, readSessionMeta() {}, saveSessionMeta() {},
    resolveActiveStudioWorkspaceRoots: () => ({ projectsRoot: root }),
    voiceAlignment: { approval, verifyMaster: opts => verifyMaster({ ...opts, worker: f.worker }) },
    productionCore: { stageAudits: { assertStageAuditGate: () => {} } },
    getBlueprintFileNameFromWav: () => 'test.json',
    ensureSessionSceneWavsAndMeta: () => ({ sceneWavs: [] }),
    emitStage1EpisodeArtifacts: opts => { emitted = opts; },
    buildMasterBlueprintAndWavs: async opts => {
      calls++;
      assert.equal(opts.calibrationPolicy.packingMode, 'voice-only');
      return {
        status: 'ready', cleanContinuousWavBuf: f.wavBuf, sceneResults: [],
        blueprint: { escenas: [{ copy: opts.rawScriptText, duracion_seg: 1 }] },
      };
    },
  });
  vm.runInContext(section, context);
  const args = { projectId, voiceId: 'auto', scriptText: f.scriptText };
  await assert.rejects(context.runProjectCalibration({ ...args, scriptText: 'Lima.' }), /guion aprobado/);
  assert.equal(calls, 0);
  const result = await context.runProjectCalibration(args);
  assert.equal(result.status, 'ready');
  assert.equal(emitted.alignment.verified, true);
  assert.equal(emitted.plainScriptText, original);
  assert.equal(emitted.alignment.sourceSha256, f.clock.source.sha256);
  assert.equal(result.calibration.fingerprint, createHash('sha256').update(JSON.stringify([f.scriptText, 'auto'])).digest('hex'));
  const rejected = {approved:false, defects:[{start:0.14,end:0.42,expected:'Ticlio',heard:'Ticio'}]};
  let checks = 0;
  Object.assign(context.voiceAlignment, {
    reviewEnabled: () => true, rejectedSegments,
    listen: async () => checks++ ? {approved:true, defects:[]} : rejected,
  });
  emitted = null;
  await context.runProjectCalibration(args);
  assert.equal(checks, 2);
  assert.equal(emitted.alignment.auditions.length, 2);
  assert.equal(emitted.alignment.auditions[1].approved, true);
  emitted = null;
  const beforeFailure = calls;
  context.voiceAlignment.listen = async () => rejected;
  await assert.rejects(context.runProjectCalibration(args), /Locución rechazada/);
  assert.equal(calls - beforeFailure, 3);
  assert.equal(project.calibration.status, 'pending');
  assert.equal(project.calibration.rejectedVoice.reports.length, 3);
  assert.equal(emitted, null);
  const exhausted = structuredClone(project.calibration);
  for (const resume of [true, false]) {
    await assert.rejects(context.runProjectCalibration({...args, resume}), /agotaron las dos correcciones/);
    assert.equal(calls - beforeFailure, 3);
    assert.deepEqual(project.calibration, exhausted);
  }

  // Changing the voice creates a genuine new source. A failed listen after
  // two rejections must preserve the remaining single attempt across resume.
  const replacement = {...args, voiceId:'otra-voz', resume:true};
  let turn = 0;
  const build = context.buildMasterBlueprintAndWavs;
  const takes = [];
  context.buildMasterBlueprintAndWavs = async opts => {
    const saved = opts.resumeScenes?.[0];
    takes.push(saved?.wavBuffer ? 'reused' : saved?.freshVoiceTake ? 'fresh' : 'first');
    if (!saved?.wavBuffer) {
      await opts.onSceneProgress({
        index:0, totalScenes:1, wavBuffer:f.wavBuf,
        result:{status:'ready', calibratedBlock:{copy_bloque:f.scriptText}},
      });
    }
    return build(opts);
  };
  context.voiceAlignment.listen = async () => {
    if (++turn === 3) throw new Error('Escucha interrumpida');
    return {...rejected, reviewer:'lector-' + turn};
  };
  await assert.rejects(context.runProjectCalibration(replacement), /Escucha interrumpida/);
  assert.equal(project.calibration.rejectedVoice.reports.length, 2);
  context.voiceAlignment.reviewEnabled = () => false;
  await assert.rejects(context.runProjectCalibration(replacement), /coordinador de Codex/);
  context.voiceAlignment.reviewEnabled = () => true;
  context.voiceAlignment.listen = async () => ({approved:true, defects:[], reviewer:'lector-3'});
  assert.equal((await context.runProjectCalibration(replacement)).status, 'ready');
  assert.deepEqual(Array.from(emitted.alignment.auditions, a => a.reviewer), ['lector-1', 'lector-2', 'lector-3']);
  assert.deepEqual(takes, ['first', 'fresh', 'fresh', 'reused']);
  assert.equal(project.calibration.rejectedVoice, undefined);

  // Earlier pending calibrations had a single report.
  project.calibration.status = 'pending';
  project.calibration.rejectedVoice = {report: rejected, affected: [0]};
  context.voiceAlignment.listen = async () => rejected;
  const oldCalls = calls;
  await assert.rejects(context.runProjectCalibration(replacement), /agotaron las dos correcciones/);
  assert.equal(calls - oldCalls, 2);
});

test('solo se vuelve a sintetizar el bloque que contiene el defecto audible', () => {
  const alignment = {
    words: [0,1,2].map(i => ({id: 'w'+i, startMs:i*1000, endMs:i*1000+950})),
    segments: [0,1,2].map(i => ({firstWordId:'w'+i, lastWordId:'w'+i})),
  };
  assert.deepEqual(rejectedSegments(alignment, [{start:1.04,end:1.3}]), [1]);
  assert.deepEqual(rejectedSegments(alignment, [{start:1.88,end:2.1}]), [1,2]);
  assert.throws(() => rejectedSegments(alignment, [{start:4,end:5}]), /bloque/);
});

test('se reintenta el intervalo si expira el alineador y se conserva la causa real al fallar', async () => {
  const f = fixture();
  let calls = 0;
  let previous;
  const worker = {alignSinglePhoneticAsync: async request => {
    assert.equal(request.strict, true);
    if (calls++ === 0) {
      assert.equal(request.timeoutMs, 60000);
      previous = request.samples;
      throw new Error('Phonetic worker timed out after 60000ms');
    }
    assert.equal(request.timeoutMs, 180000);
    assert.equal(request.samples, previous);
    return f.worker.alignSinglePhoneticAsync(request);
  }};
  assert.equal((await verifyMaster({...f, worker})).verified, true);
  assert.equal(calls, 2);
  worker.alignSinglePhoneticAsync = async () => { throw new Error('modelo ilegible'); };
  await assert.rejects(verifyMaster({...f, worker}), /Falló el alineador local en .*modelo ilegible/);
});

test('una primera lectura fonética débil se comprueba otra vez antes del sello', async () => {
  const f = fixture();
  let calls = 0;
  const worker = { alignSinglePhoneticAsync: async args => {
    const result = await f.worker.alignSinglePhoneticAsync(args);
    if (!calls++) result.words[0].score = 0;
    return result;
  } };
  const map = await verifyMaster({ ...f, clock: null, scenes: [{ copy: f.scriptText, duracion_seg: 1 }], worker });
  assert.equal(calls, 2);
  assert.equal(map.verified, true);
  assert.equal(map.diagnostics[0].reason, 'lowConfidence');
  assert.equal(map.repairs.length, 1);
});

test('la pausa al final de una palabra queda fuera del tiempo derivado sin cambiar el original', async () => {
  const f = fixture();
  Object.assign(f.clock.words[0], {startMs: 100, endMs: 990});
  const map = await verifyMaster(f);
  assert.equal(f.clock.words[0].endMs, 990);
  assert.equal(map.words[0].endMs, 730);
  assert.deepEqual(map.refinements, [{id: 'w000099', previousEndMs: 990, endMs: 730}]);
});

test('un conector breve junto a una pausa se contrasta sin desplazar sus vecinos', async () => {
  const {wavBuf} = fixture();
  const scriptText = 'Hola y adiós';
  const scenes = [{copy: scriptText, duracion_seg: 1}];
  const responses = [
    [[.1,.2,1], [.205,.245,.01], [.46,.7,1]],
    [[.12,.23,1], [.41,.45,.18], [.47,.68,1]],
  ];
  const worker = {alignSinglePhoneticAsync: async () => ({
    words: responses.shift().map(([start, end, score]) => ({start, end, score})),
  })};
  const map = await verifyMaster({wavBuf, scriptText, scenes, worker});
  assert.deepEqual(map.words.map(w => w.startMs), [100, 410, 460]);
  assert.equal(map.uncertainWords[0].id, 'w000002');
  assert.equal(map.uncertainWords[0].alternative.startMs, 205);
  assert.equal(map.repairs.length, 1);
});

test('una respiración suave después de una pausa no alarga el subtítulo anterior', async () => {
  const f = fixture();
  for (let i = 7200; i < 16560; i++) {
    const amplitude = i < 13200 ? 0 : 180;
    f.wavBuf.writeInt16LE(Math.round(Math.sin(i * 0.07) * amplitude), 44 + i * 2);
  }
  f.clock.words = [
    {id: 'w000001', text: 'Espera.', startMs: 100, endMs: 700},
    {id: 'w000002', text: 'Y', startMs: 700, endMs: 770},
  ];
  f.clock.segments[0] = {id: 's1', firstWordId: 'w000001', lastWordId: 'w000002'};
  const speech = f.wavBuf.subarray(44 + 2400 * 2, 44 + 4080 * 2);
  speech.copy(f.wavBuf, 44 + 16800 * 2);
  f.clock.source.sha256 = createHash('sha256').update(f.wavBuf).digest('hex');
  const map = await verifyMaster({...f, scriptText: 'Espera. Y'});
  assert.deepEqual(map.words.map(w => w.endMs), [330, 770]);
});
