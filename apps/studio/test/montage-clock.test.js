'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {createMontageService, encodeWavBuf, SR} = require('../lib/montage-service.cjs');
const phonetic = require('../lib/phonetic-align-worker.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data));

function fixture(t, derived = false, tail = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ciro-target-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const dataDir = path.join(root, 'studio-data');
  const flow = path.join(root, 'project', '02-flow', 'clip.mp4');
  const episode = path.join(root, 'episodes', 'prueba', 'data');
  for (const dir of [dataDir, path.dirname(flow), episode]) fs.mkdirSync(dir, {recursive: true});
  const master = encodeWavBuf(new Float32Array(SR * 6 + (tail ? 1000 : 0)), SR);
  const project = {id: 'project', masterWavFileName: 'master.wav', jsonFileName: 'blueprint.json'};
  const masterPath = path.join(dataDir, project.masterWavFileName);
  fs.writeFileSync(masterPath, master);
  const source = {sha256: hash(master), durationMs: tail ? 6042 : 6000};
  const words = [
    {id: 'w000001', text: 'Modelo', startMs: 4102, endMs: 4510},
    {id: 'w000002', text: 'Astra,', startMs: 4641, endMs: 4941},
    {id: 'w000003', text: 'aquí.', startMs: 5228, endMs: 5860},
  ];
  const alignment = {verified: true, sourceSha256: source.sha256};
  const clockPath = path.join(episode, 'voice-clock.json');
  const pauses = tail ? [{id:'tail',afterWord:3,startMs:6000,endMs:6042}] : undefined;
  save(clockPath, {source, words, alignment, clockAlignmentMethod: 'wav2vec2_ctc', pauses});
  const correctionPath = path.join(episode, 'alignment.json');
  if (derived) {
    words[1].endMs = 4881;
    save(correctionPath, {...alignment, words, clockSha256: hash(fs.readFileSync(clockPath))});
  }
  const blueprint = {
    storyPartition: {presenterVersion: 1, timingSha256: hash(fs.readFileSync(derived ? correctionPath : clockPath))},
    escenas: [
      {escena: 1, needsFlow: true, copy: 'Modelo Astra,', frame_count_24fps: 122},
      {escena: 2, needsFlow: true, copy: 'aquí.', frame_count_24fps: 22},
    ],
  };
  if (tail) blueprint.escenas.push({escena:3,needsFlow:false,copy:'',frame_count_24fps:1});
  save(path.join(dataDir, project.jsonFileName), blueprint);
  const manifest = {episodeId: 'prueba'};
  save(path.join(root, 'project/manifest.json'), manifest);
  fs.writeFileSync(flow, 'input marker');
  const clip = {width: 720, height: 1280, durationSec: 7, fps: 24, hasAudio: true};
  const audio = {floatSamples: new Float32Array(16000 * 7), sampleRate: 16000, flowCacheKey: 'flow-key'};
  const inputs = [];
  t.mock.method(phonetic, 'alignDualPhoneticAsync', async request => {
    inputs.push(request);
    return {
      ciroWords: request.targetWords.map(w => ({...w, end: w.word === 'Astra,' ? 5.063 : w.end})),
      flowWords: request.targetWords.map(w => ({...w, start: w.start + 0.7, end: w.end + 0.7})),
    };
  });
  let meta = {
    revision: 'rev1', masterWavFileName: project.masterWavFileName,
    selectedTakeByScene: {}, takesByScene: {},
    sceneWavs: blueprint.escenas.map(({escena, frame_count_24fps}) => {
      const fileName = 'scene-' + escena + '.wav';
      const bytes = encodeWavBuf(new Float32Array(frame_count_24fps * 1000), SR);
      fs.writeFileSync(path.join(dataDir, fileName), bytes);
      return {escena, fileName, sha256: hash(bytes)};
    }),
  };
  const service = createMontageService({
    projectsRoot: root, dataDir, episodesRoot: path.join(root, 'episodes'),
    core: {context: () => ({project, manifest, blueprint}), relative: p => p},
    readProjectsRaw: () => [project], updateProjectRecord: () => project,
    requireCurrentProjectSession: () => project, readSessionMeta: () => structuredClone(meta),
    saveSessionMeta: (_, updated) => {meta = updated;},
    phoneticWorker: {
      extractFlowAudio16kAsync: async () => audio,
      extractFlowAudios16kBatchAsync: async () => [audio, audio],
    },
    probeEyeBlinksAtTimes: async () => [], probeFlowVideo: async () => clip,
    renderRetimedFlowVideoWithFfmpeg: async ({outVideoPath}) => fs.writeFileSync(outVideoPath, 'marker'),
    mergeSceneVideosWithContinuousAudio: async () => ({}),
  });
  const single = () => service.prepareSceneSync({projectId: project.id, targetScene: 1, videoFilePath: flow});
  const batch = () => service.syncPendingScenes(project.id, {
    targetItems: [1, 2].map(scene => ({file: flow, scene, validation: clip})),
  });
  return {single, batch, service, words, source, inputs, masterPath, clockPath, correctionPath, blueprint, dataDir};
}

test('direct presenter pipeline uses the sealed end of Astra even if a slice proposes 5063 ms', async t => {
  const {single, inputs, masterPath, source} = fixture(t);
  const result = await single();
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].flowCacheKey, 'flow-key');
  assert.equal(inputs[0].targetWords[1].end, 4.941);
  assert.equal(result.takeDraft.finVozCiro, 4.941);
  assert.equal(result.retimingJson.palabras_sincronizadas[1].ciro_seg[1], 4.941);
  assert.equal(result.retimingJson.segmentos_video.at(-1).ciro_rango_seg[0], 4.941);
  assert.equal(hash(fs.readFileSync(masterPath)), source.sha256);
});

test('a silent final frame on the reserved master does not add a phantom frame on merge', async t => {
  const {batch, service, words, masterPath, source} = fixture(t, true, true);
  await batch();
  const merged = await service.mergeProject('project');
  assert.equal(Math.round(merged.finalVideo.durationSec * 24), 145);
  assert.deepEqual(merged.missingVideoScenes, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(merged.montageWordsPath)).words, words);
  assert.equal(hash(fs.readFileSync(masterPath)), source.sha256);
});

test('batch uses the derived clock and merges all original IDs and times without cumulative frame rounding', async t => {
  const {service, batch, words, inputs, masterPath, source} = fixture(t, true);
  await batch();
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].targetWords[1].end, 4.881);
  assert.equal(inputs[1].targetWords[0].start, 0.145);
  const merged = await service.mergeProject('project', {
    ciroWordsByScene: new Map([[1, [{start: 2, end: 3}, {start: 4, end: 5.063}]]]),
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(merged.montageWordsPath)).words, words);
  assert.equal(hash(fs.readFileSync(masterPath)), source.sha256);
});

test('stale derived clock, mismatched dialogue, or changed master cannot retime an unrelated take', async t => {
  const {single, masterPath, clockPath, blueprint, dataDir, inputs} = fixture(t, true);
  const error = {code: 'FLOW_VOICE_INTEGRITY'};
  const raw = fs.readFileSync(clockPath);
  fs.appendFileSync(clockPath, '\n');
  await assert.rejects(single(), error);
  fs.writeFileSync(clockPath, raw);
  blueprint.escenas[0].copy = 'Modelo B,';
  save(path.join(dataDir, 'blueprint.json'), blueprint);
  await assert.rejects(single(), error);
  blueprint.escenas[0].copy = 'Modelo Astra,';
  save(path.join(dataDir, 'blueprint.json'), blueprint);
  fs.appendFileSync(masterPath, 'changed');
  await assert.rejects(single(), error);
  assert.equal(inputs.length, 0);
});

test('when flow alignment is unavailable DTW still targets the sealed Ciro timing', async t => {
  const {single, blueprint} = fixture(t);
  phonetic.alignDualPhoneticAsync.mock.mockImplementation(async () => null);
  const {retimingJson} = await single();
  assert.equal(retimingJson.resumen_sincronizacion.metodo_alineacion, 'dtw_fallback');
  assert.equal(retimingJson.resumen_sincronizacion.reloj_ciro_sha256, blueprint.storyPartition.timingSha256);
  assert.equal(retimingJson.palabras_sincronizadas[1].ciro_seg[1], 4.941);
  assert.equal(retimingJson.resumen_sincronizacion.fin_voz_ciro_seg, 4.941);
});
