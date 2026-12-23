const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voz-stages-test-'));
const data = path.join(root, 'data');
const output = path.join(root, 'exports');
const downloads = path.join(root, 'downloads');
process.env.VOZ_CIRO_DISABLE_DOTENV = '1';
process.env.VOZ_CIRO_DATA_DIR = data;
process.env.VOZ_CIRO_EXPORT_DIR = output;
process.env.VOZ_CIRO_DOWNLOADS_DIR = downloads;
process.env.FABRICA_PROJECTS_ROOT = path.join(root, 'productions');
process.env.FABRICA_DELIVERY_DIR = path.join(root, 'Videos IA');
process.env.VOZ_CIRO_VOICE_DIR = path.join(root, 'voices');
const { server, sessionFingerprint, emitStage1EpisodeArtifacts, normalizeEmotionRegisterKey } = require('../server');
let base;
test.before(async () => { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(async () => { await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
function write(name, value) { fs.writeFileSync(path.join(data, name), JSON.stringify(value, null, 2)); }
function snapshot({ includeCoordination = true } = {}) {
  const result = {};
  function visit(dir) {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) visit(file);
      else if (includeCoordination || path.basename(dir) !== '.runtime' || !/^coordination\.sqlite(?:-(?:journal|wal|shm))?$/.test(item.name)) {
        result[file] = [fs.statSync(file).mtimeMs, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
      }
    }
  }
  visit(root); return result;
}
function fixture({ ready = true, complete = true } = {}) {
  const wav = 'tts_voz_ciro_1x_fiel_fixture.wav';
  const blueprintName = 'blueprint_voz_ciro_flow_fixture.json';
  const blueprint = { titulo: 'Fixture', escenas: [1, 2].map(escena => ({ escena, duracion_seg: 4, copy: 'Una escena de prueba completa.', copy_original: 'Una escena de prueba completa.', tiempos_voz_seg: { inicio_voz: 0, fin_voz: 3.9 } })) };
  const buf = Buffer.alloc(44 + 8 * 24000 * 2);
  buf.write('RIFF'); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(24000, 24); buf.writeUInt32LE(48000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(buf.length - 44, 40);
  for (let i = 0; i < 8 * 24000; i++) buf.writeInt16LE(Math.round(Math.sin(i * 0.07) * 5000), 44 + i * 2);
  fs.writeFileSync(path.join(data, wav), buf);
  const meta = { masterWavFileName: wav, revision: 'fixture', sceneRevisions: { '1': 'audio1', '2': 'audio2' }, sceneWavs: [], takesByScene: {}, selectedTakeByScene: {}, finalVideo: null };
  for (const escena of [1, 2]) {
    const fileName = `scene_${escena}.wav`; fs.writeFileSync(path.join(data, fileName), buf.subarray(0, 44 + 4 * 24000 * 2));
    meta.sceneWavs.push({ escena, fileName, duracion_seg: 4 });
    const take = { takeId: `take${escena}`, escena, audioRevision: `audio${escena}`, duracionSeg: 4, syncedVideoFileName: `scene_${escena}.mp4`, retimingFileName: `report_${escena}.json` };
    fs.writeFileSync(path.join(data, take.syncedVideoFileName), Buffer.alloc(32));
    write(take.retimingFileName, { escena, segmentos_video: [] });
    meta.takesByScene[escena] = complete || escena === 1 ? [take] : [];
    meta.selectedTakeByScene[escena] = take.takeId;
  }
  const finalName = 'final_fixture.mp4'; fs.writeFileSync(path.join(data, finalName), Buffer.alloc(32));
  if (ready) meta.finalVideo = { fileName: finalName, url: `/history/${finalName}`, fingerprint: sessionFingerprint(blueprint, meta), scenesIncluded: [1, 2], durationSec: 8, width: 720, height: 1280, fps: 24 };
  const project = { id: 'fixture', name: 'Fixture', scriptText: 'Texto original.', voiceId: 'auto', masterWavFileName: wav, jsonFileName: blueprintName, resources: [], calibration: { status: 'ready', revision: 'fixture', scenes: [] } };
  write('projects.json', [project]); write(blueprintName, blueprint); write('session_meta_fixture.json', meta);
  return { project, blueprint, meta, wav };
}
async function post(route, body) { const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; }

test('project creation provisions its folder and publishes only successful requests', async () => {
  const core = require('../../../packages/core/projects.cjs');
  const projectsRoot = core.cfg.projectsRoot;
  const indexFile = path.join(data, 'projects.json');
  const project = { name: 'Nuevo proyecto de prueba' };

  fs.writeFileSync(indexFile, '[]');
  fs.writeFileSync(projectsRoot, 'Ruta ocupada', { flag: 'wx' });
  try {
    const blocked = await post('/api/projects', project);
    assert.equal(blocked.status, 500);
    assert.equal(fs.readFileSync(indexFile, 'utf8'), '[]');
  } finally {
    fs.unlinkSync(projectsRoot);
  }

  const created = await post('/api/projects', project);
  assert.equal(created.status, 201);
  const { id } = created.body.project;
  assert.equal(fs.lstatSync(core.projectDir(id)).isDirectory(), true);
  assert.deepEqual(core.list(), [{ id, name: project.name }]);

  const backup = path.join(data, 'projects-before-write-failure.json');
  fs.renameSync(indexFile, backup);
  fs.mkdirSync(indexFile);
  try {
    const failedWrite = await post('/api/projects', { name: 'Alta sin catálogo disponible' });
    assert.equal(failedWrite.status, 500);
    assert.deepEqual(fs.readdirSync(projectsRoot), [id]);
  } finally {
    fs.rmdirSync(indexFile);
    fs.renameSync(backup, indexFile);
  }
  assert.deepEqual(core.list(), [{ id, name: project.name }]);
});

test('workflow project retries keep one ID, its title and existing artifacts', async () => {
  const core = require('../../../packages/core/projects.cjs');
  write('projects.json', []);
  const workflowKey = 'a'.repeat(64);
  const title = 'El título elegido';
  const first = await post('/api/projects', {name: title, workflowKey});
  assert.equal(first.status, 201);
  assert.equal(first.body.created, true);
  const {id} = first.body.project;
  const research = path.join(core.projectDir(id), '00-guion');
  fs.mkdirSync(research);
  fs.writeFileSync(path.join(research, 'script-draft.md'), 'El texto aprobado.');
  fs.writeFileSync(path.join(research, 'meta.json'), JSON.stringify({title: 'Otro título editorial'}));
  core.save(id, {id, name: title});
  assert.throws(() => core.editorial.promoteProjectResearchToVoice(id, {cfg: core.cfg}), {code: 'STAGE_AUDIT_REQUIRED'});

  const duplicate = await post('/api/projects', {name: 'Otro intento', workflowKey});
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.created, false);
  assert.equal(duplicate.body.project.id, id);
  assert.equal(duplicate.body.project.name, title);
  assert.equal(duplicate.body.project.scriptText || '', '');
  assert.equal(fs.readFileSync(path.join(research, 'script-draft.md'), 'utf8'), 'El texto aprobado.');
  assert.equal(core.context(id).manifest.name, title);
  assert.deepEqual(core.list(), [{id, name: title}]);

  const independentKey = 'b'.repeat(64);
  const interruptedId = `proj_wf_${independentKey}`;
  fs.mkdirSync(core.projectDir(interruptedId));
  const independent = await post('/api/projects', {name: title, workflowKey: independentKey});
  assert.equal(independent.status, 201);
  assert.equal(independent.body.project.id, interruptedId);
  assert.notEqual(independent.body.project.id, id);
});

test('production render lock blocks source mutation and is released after an ordinary request', async () => {
  fixture();
  const core = require('../../../packages/core/projects.cjs');
  const release = core.lock('fixture', 'render');
  const before = fs.readFileSync(path.join(data, 'projects.json'));
  try {
    const response = await post('/api/projects/update', {projectId: 'fixture', scriptText: 'Cambio durante render.'});
    assert.equal(response.status, 409);
    assert.deepEqual(fs.readFileSync(path.join(data, 'projects.json')), before);
  } finally { release(); }
  const response = await post('/api/projects/update', {projectId: 'fixture', name: 'Nuevo nombre'});
  assert.equal(response.status, 200);
  assert.equal(fs.existsSync(path.join(core.projectDir('fixture'), '.operation.lock')), false);
});
test('shared voice samples remain available through history without exposing the voice registry', async () => {
  const voiceRoot=process.env.VOZ_CIRO_VOICE_DIR;
  const sample='training_samples/current.wav'; fs.mkdirSync(path.join(voiceRoot,'training_samples'),{recursive:true});
  fs.writeFileSync(path.join(voiceRoot,sample),Buffer.from('isolated voice sample'));
  fs.writeFileSync(path.join(voiceRoot,'voices.json'),JSON.stringify([{id:'fixture-voice',sourceFile:sample,consentFile:'studio-sample-1.wav'}]));
  const response=await fetch(base+'/history/'+sample);assert.equal(response.status,200);assert.equal(await response.text(),'isolated voice sample');
  assert.equal((await fetch(base+'/history/voices.json')).status,404);
  assert.equal((await fetch(base+'/history/unregistered.wav')).status,404);
  assert.equal(fs.existsSync(path.join(data,'voices.json')),false);
});

test('cache clearing removes only regenerable files and preserves all blueprints, sessions and shared voice bytes', async () => {
  const {project}=fixture();
  write('blueprint_voz_ciro_flow_historical.json',{titulo:'Entrega anterior conservada'});
  write('session_meta_historical.json',{masterWavFileName:'historical.wav'});
  const sharedVoice=path.join(process.env.VOZ_CIRO_VOICE_DIR,'studio-sample-1.wav');
  fs.writeFileSync(sharedVoice,Buffer.from('isolated consent evidence'));
  const cacheFile=path.join(data,'segment_cache','seg_isolated.wav'),temporary=path.join(data,'tmp_isolated.wav');
  fs.writeFileSync(cacheFile,Buffer.from('regenerable segment'));fs.writeFileSync(temporary,Buffer.from('regenerable conversion'));
  const before=snapshot({ includeCoordination: false });
  const result=await post('/api/cache/clear',{});assert.equal(result.status,200);assert.equal(result.body.cleared,true);assert.equal(result.body.removedFiles,2);
  assert.equal(fs.existsSync(cacheFile),false);assert.equal(fs.existsSync(temporary),false);
  delete before[cacheFile];delete before[temporary];assert.deepEqual(snapshot({ includeCoordination: false }),before);
  assert.ok(fs.existsSync(path.join(data,project.jsonFileName)));
});

test('global cache clearing waits for any production writer before removing temporary files', async () => {
  fixture();const core=require('../../../packages/core/projects.cjs');
  const temporary=path.join(data,'tmp_busy.wav');fs.writeFileSync(temporary,Buffer.from('active writer input'));
  const release=core.lock('fixture','render');
  try { const result=await post('/api/cache/clear',{});assert.equal(result.status,409);assert.equal(fs.readFileSync(temporary,'utf8'),'active writer input'); }
  finally {release();fs.unlinkSync(temporary);}
});

test('GET /api/fabrica/settings/overview reports the Flow profile and counts only removable cache files', async (t) => {
  const core = require('../../../packages/core/projects.cjs');
  const previousCfg = core.cfg;
  const previousRuntime = process.env.FABRICA_FLOW_RUNTIME_DIR;
  t.after(() => {
    core.cfg = previousCfg;
    if (previousRuntime === undefined) delete process.env.FABRICA_FLOW_RUNTIME_DIR;
    else process.env.FABRICA_FLOW_RUNTIME_DIR = previousRuntime;
  });
  const sandbox = path.join(root, 'overview');
  const runtime = path.join(sandbox, 'flow');
  const paths = {
    projectsRoot: path.join(sandbox, 'projects'),
    libraryRoot: path.join(sandbox, 'library'),
    studioData: path.join(sandbox, 'studio'),
    voiceRoot: path.join(sandbox, 'voices'),
  };
  const profile = path.join(runtime, 'profile');
  process.env.FABRICA_FLOW_RUNTIME_DIR = runtime;
  core.cfg = { ...previousCfg, ...paths, root: sandbox };
  for (const dir of [...Object.values(paths), profile]) fs.mkdirSync(dir, { recursive: true });
  const cache = path.join(paths.studioData, 'segment_cache');
  fs.mkdirSync(path.join(cache, 'ignored'), { recursive: true });
  fs.mkdirSync(path.join(paths.studioData, 'tmp_directory'));
  for (const file of ['segment_cache/segment.txt', 'segment_cache/ignored/nested.txt', 'tmp_conversion.txt', 'keep.txt']) {
    fs.writeFileSync(path.join(paths.studioData, file), 'test');
  }
  const overview = async () => {
    const before = snapshot();
    const res = await fetch(base + '/api/fabrica/settings/overview');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(snapshot(), before);
    return body;
  };
  const ready = await overview();
  assert.equal(ready.reasoningEffort, 'low');
  const setLevel = (effort, origin = base) => fetch(base + '/api/fabrica/settings/reasoning', {
    method: 'PUT', headers: {'Content-Type':'application/json', Origin:origin}, body:JSON.stringify({effort}),
  });
  assert.equal((await setLevel('high')).status, 200);
  assert.equal((await overview()).reasoningEffort, 'high');
  assert.equal((await setLevel('other')).status, 400);
  assert.equal((await setLevel('low', 'https://example.org')).status, 403);
  assert.equal((await overview()).reasoningEffort, 'high');
  assert.equal((await setLevel('low')).status, 200);
  assert.deepEqual(ready.paths, { ...paths, flowProfileDir: profile });
  assert.deepEqual(ready.pathStatus, {
    projectsRoot: 'ready', libraryRoot: 'ready', studioData: 'ready', voiceRoot: 'ready', flowProfileDir: 'ready',
  });
  assert.equal(ready.temporaryFiles, 2);

  fs.renameSync(cache, path.join(paths.studioData, 'old_cache'));
  fs.renameSync(profile, path.join(runtime, 'old_profile'));
  fs.renameSync(paths.voiceRoot, path.join(sandbox, 'old_voices'));
  fs.writeFileSync(paths.voiceRoot, 'not a directory');
  const incomplete = await overview();
  assert.equal(incomplete.pathStatus.flowProfileDir, 'missing');
  assert.equal(incomplete.pathStatus.voiceRoot, 'unavailable');
  assert.equal(incomplete.temporaryFiles, null);
});

test('GET config and projects leave every stored file unchanged and expose no full-audio URL', async () => {
  fixture(); const before = snapshot();
  for (const route of ['/api/config', '/api/projects']) {
    const res = await fetch(base + route); assert.equal(res.status, 200); const body = await res.json();
    assert.equal(body.projects[0].masterWavUrl, undefined);
    if (body.history) assert.equal(body.history[0].url, undefined);
    if (body.latestBlueprintData) assert.equal(body.latestBlueprintData.continuousUrl, undefined);
  }
  assert.deepEqual(snapshot(), before);
});
test('merge rejects incomplete scenes and nonexistent overrides before rendering', async () => {
  fixture({ complete: false, ready: false });
  const missing = await post('/api/flow-video-merge', { projectId: 'fixture' });
  assert.equal(missing.status, 409); assert.deepEqual(missing.body.missingScenes, [2]);
  const invalid = await post('/api/flow-video-merge', { projectId: 'fixture', selectedTakes: { '1': 'does-not-exist' } });
  assert.equal(invalid.status, 409);
});
test('stage 3 does not regenerate legacy reports and retired documents/export endpoint returns 404', async () => {
  const { meta } = fixture();
  meta.documents = [{ kind: 'analysis', fileName: 'old-analysis.json', url: '/history/old-analysis.json' }];
  write('old-analysis.json', { schemaVersion: 'video-analysis-1' });
  write('session_meta_fixture.json', meta);
  const before = snapshot();
  const status = await fetch(base + '/api/projects/documents/status?projectId=fixture');
  assert.equal(status.status, 404);
  const retiredExport = await fetch(base + '/api/projects/documents/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'fixture' }) });
  assert.equal(retiredExport.status, 404);
  assert.deepEqual(snapshot(), before);
});
test('changing the chosen take invalidates final and documents without deleting historical files', async () => {
  const { meta } = fixture();
  meta.takesByScene['1'].push({ ...meta.takesByScene['1'][0], takeId: 'alternate' }); write('session_meta_fixture.json', meta);
  const selected = await post('/api/flow-scene-take/select', { projectId: 'fixture', escena: 1, takeId: 'alternate' });
  assert.equal(selected.status, 200); assert.equal(selected.body.sessionMeta.finalVideo, null);
  assert.equal(fs.existsSync(path.join(data, 'final_fixture.mp4')), true);
});
test('changing script archives previous revision and invalidates document status', async () => {
  const { project } = fixture();
  const changed = await post('/api/projects/update', { projectId: 'fixture', scriptText: 'Un guion nuevo.' });
  assert.equal(changed.status, 200); assert.equal(changed.body.project.calibration.status, 'stale');
  assert.equal(changed.body.project.masterWavFileName, '');
  assert.equal(changed.body.project.previousRevisions[0].masterWavFileName, project.masterWavFileName);
  assert.equal(fs.existsSync(path.join(data, project.masterWavFileName)), true);
});

test('partial calibration persists valid scenes and resumes them without a new synthesis', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const section = source.slice(source.indexOf('const activeCalibrations = new Set();'), source.indexOf('function hydrateProject('));
  const sceneFolder = path.join(root, 'calibration'); fs.mkdirSync(sceneFolder, { recursive: true });
  let project = { id: 'resume-test', name: 'Resume', resources: [] };
  const validBlock = { copy_bloque: 'Una locución completa.', duracion_seg: 4 };
  let pass = 0, exported = 0;
  const clone = value => structuredClone(value);
  const context = vm.createContext({
    fs, path, crypto, Buffer, structuredClone, DATA_DIR: sceneFolder,
    readProjectsRaw: () => [clone(project)], readSessionMeta: () => null,
    updateProjectRecord: (id, mutate) => { project = clone(mutate(clone(project))); return clone(project); },
    archiveProjectRevision: p => { p.masterWavFileName = ''; p.jsonFileName = ''; },
    listHydratedProjects: () => [clone(project)], updateJobStatus() {},
    getBlueprintFileNameFromWav: name => name.replace('tts_voz_ciro_1x_fiel_', 'blueprint_voz_ciro_flow_').replace('.wav', '.json'),
    ensureSessionSceneWavsAndMeta: () => ({ sceneWavs: [], takesByScene: {}, selectedTakeByScene: {} }),
    saveSessionMeta() {}, syncProjectDeliverablesToTikTokFolder: options => { assert.equal(options.stage, 1); exported++; },
    buildMasterBlueprintAndWavs: async options => {
      const plan = { bloques: [{ copy_bloque: 'Primera.' }, { copy_bloque: 'Segunda.' }] };
      await options.onPlan(plan);
      if (pass++ === 0) {
        const ready = { status: 'ready', calibratedBlock: validBlock, attempts: 1 };
        const pending = { status: 'pending', calibratedBlock: { copy_bloque: 'Segunda.' }, attempts: 8, reason: 'tail_too_long' };
        await options.onSceneProgress({ index: 0, result: ready, wavBuffer: Buffer.from('preserved-audio') });
        await options.onSceneProgress({ index: 1, result: pending });
        return { status: 'pending', blueprint: null, cleanContinuousWavBuf: null, sceneResults: [ready, pending], plan };
      }
      assert.equal(options.resumeScenes[0].wavBuffer.toString(), 'preserved-audio');
      assert.equal(options.resumeScenes[1].status, 'pending');
      assert.equal(options.resumePlan.bloques.length, 2);
      const ready = { status: 'ready', calibratedBlock: validBlock, attempts: 2 };
      await options.onSceneProgress({ index: 1, result: ready, wavBuffer: Buffer.from('second-audio') });
      return { status: 'ready', blueprint: { escenas: [] }, cleanContinuousWavBuf: Buffer.from('internal-master'), sceneResults: [options.resumeScenes[0], ready], plan };
    },
  });
  vm.runInContext(section + '\nglobalThis.run = runProjectCalibration;', context);
  const args = { projectId: 'resume-test', apiKey: 'test', voiceId: 'auto', scriptText: 'Texto original.' };
  const partial = await context.run(args);
  assert.equal(partial.status, 'pending'); assert.equal(exported, 0);
  assert.equal(project.calibration.scenes[0].status, 'ready');
  assert.equal(fs.readFileSync(path.join(sceneFolder, project.calibration.scenes[0].wavFileName)).toString(), 'preserved-audio');
  assert.equal(fs.readdirSync(sceneFolder).some(file => file.startsWith('tts_')), false);
  const complete = await context.run({ ...args, resume: true });
  assert.equal(complete.status, 'ready');
  assert.equal(project.calibration.scenes.length, 2);
  assert.equal(complete.continuousUrl, undefined); assert.equal(complete.continuousWavBase64, undefined);
  assert.equal(project.calibration.scenes[0].wavBuffer, undefined);
});

function routeRunner(start, end, overrides) {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const route = source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
  const context = vm.createContext({ Buffer, fs, path, DATA_DIR: data, getDefaultGeminiApiKey: () => '',
    req: { method: 'POST', headers: {} }, res: {}, updateJobStatus() {},
    sendJson: (res, status, body) => ({ status, body }), ...overrides });
  vm.runInContext(`globalThis.run = async () => { ${route} };`, context);
  return context.run;
}
for (const scenario of ['replace', 'source-changed-during-transcription', 'calibration-running']) {
  test(`transcription protects revision state: ${scenario}`, async () => {
    let project = fixture().project;
    const originalWav = project.masterWavFileName;
    const busy = new Set(scenario === 'calibration-running' ? ['fixture'] : []);
    let archived = 0, transcribed = 0;
    const run = routeRunner("    if (pathname === '/api/transcribe-media'", '    // 8. Smart Context Analysis', {
      pathname: '/api/transcribe-media', activeCalibrations: busy,
      parseJsonBody: async () => ({ projectId: 'fixture', fileName: 'new.wav', fileBase64: 'YXVkaW8=' }),
      readProjectsRaw: () => [structuredClone(project)],
      convertAnyMediaToWav24kBuffer: async () => ({ cleanWavBuf: Buffer.from('test'), durationSec: 4 }),
      transcribeWavBufferToSpanish: async () => { transcribed++; if (scenario === 'source-changed-during-transcription') project.scriptText = 'Un cambio más reciente.'; return { transcript: 'Una narración nueva.', summaryTopic: 'Prueba' }; },
      archiveProjectRevision: p => { archived++; p.previousRevisions = [{ masterWavFileName: p.masterWavFileName }]; p.masterWavFileName = ''; p.jsonFileName = ''; },
      updateProjectRecord: (id, mutate) => { project = mutate(project); return project; },
      listHydratedProjects: () => [project],
    });
    const result = await run();
    if (scenario === 'replace') {
      assert.equal(result.status, 200); assert.equal(archived, 1);
      assert.equal(project.calibration.status, 'stale'); assert.equal(project.masterWavFileName, '');
      assert.equal(project.previousRevisions[0].masterWavFileName, originalWav);
      assert.equal(project.scriptText, 'Una narración nueva.');
    } else {
      assert.equal(result.status, 409); assert.equal(archived, 0);
      assert.equal(project.masterWavFileName, originalWav);
      if (scenario === 'calibration-running') assert.equal(transcribed, 0);
      else assert.equal(project.scriptText, 'Un cambio más reciente.');
    }
  });
}

test('merge commit preserves unselected takes added during ffmpeg and applies rendered override', async () => {
  const { createMontageService } = require('../lib/montage-service.cjs');
  const { project, blueprint, meta } = fixture();
  meta.takesByScene['1'].push({ ...meta.takesByScene['1'][0], takeId: 'rendered-alternate' });
  let stored = structuredClone(meta);
  const svc = createMontageService({
    dataDir: data,
    projectsRoot: process.env.FABRICA_PROJECTS_ROOT,
    requireCurrentProjectSession: () => project,
    readSessionMeta: () => structuredClone(stored),
    saveSessionMeta: (_wav, target) => { stored = structuredClone(target); },
    sessionFingerprint,
    getSessionStampFromWav: () => 'fixture',
    probeFlowVideo: async () => ({ width: 720, height: 1280, fps: 24, durationSec: 4, hasAudio: true }),
    mergeSceneVideosWithContinuousAudio: async () => {
      stored.takesByScene['1'].push({ ...meta.takesByScene['1'][0], takeId: 'background-unselected' });
      return { streamCopyUsed: false, mergeMode: 'reencode' };
    },
    invalidateFinal: (target) => { target.finalVideo = null; target.documents = []; },
    syncDeliverables() {},
    updateProjectRecord: () => project,
    updateJobStatus() {},
  });
  const result = await svc.mergeProject(project.id, { selectedTakes: { '1': 'rendered-alternate' } });
  assert.equal(result.projectId, project.id);
  assert.ok(stored.takesByScene['1'].some(take => take.takeId === 'background-unselected'));
  assert.equal(stored.selectedTakeByScene['1'], 'rendered-alternate');
  assert.equal(stored.finalVideo.selectedTakes['1'], 'rendered-alternate');
  assert.equal(stored.finalVideo.fingerprint, sessionFingerprint(blueprint, stored));
});

test('calibration policy 3-15 and legacy 4-6-8-10 are preserved per revision and structural scene count changes sync takes by audioRevision', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const section = source.slice(source.indexOf('const activeCalibrations = new Set();'), source.indexOf('function hydrateProject('));
  const sceneFolder = path.join(root, 'calibration-policy');
  fs.mkdirSync(sceneFolder, { recursive: true });
  const legacyPolicy = { policyId: 'legacy-4-6-8-10-v1', allowedSeconds: [4, 6, 8, 10], maxTailSeconds: 0.5 };
  let project = {
    id: 'policy-test',
    name: 'Policy',
    resources: [],
    masterWavFileName: 'tts_voz_ciro_1x_fiel_old.wav',
    calibration: {
      revision: 'rev-old',
      status: 'pending',
      calibrationPolicy: legacyPolicy,
      plan: { bloques: [{ copy_bloque: 'Uno' }, { copy_bloque: 'Dos' }] },
      scenes: [
        { index: 0, status: 'ready', audioRevision: 'rev-1', calibratedBlock: { duracion_seg: 4 } },
        { index: 1, status: 'pending', audioRevision: 'rev-2', calibratedBlock: { duracion_seg: 8 } },
      ],
    },
  };
  let savedMeta = null;
  let receivedPolicy = null;
  const clone = (v) => structuredClone(v);
  const context = vm.createContext({
    fs, path, crypto, Buffer, structuredClone, DATA_DIR: sceneFolder,
    readProjectsRaw: () => [clone(project)],
    readSessionMeta: () => ({
      sceneRevisions: { '1': 'rev-1' },
      takesByScene: { '1': [{ takeId: 'take-s1', audioRevision: 'rev-1' }] },
      selectedTakeByScene: { '1': 'take-s1' },
    }),
    updateProjectRecord: (_id, mutate) => { project = clone(mutate(clone(project))); return clone(project); },
    archiveProjectRevision: () => {},
    listHydratedProjects: () => [clone(project)],
    updateJobStatus() {},
    getBlueprintFileNameFromWav: (name) => name.replace('tts_voz_ciro_1x_fiel_', 'blueprint_voz_ciro_flow_').replace('.wav', '.json'),
    ensureSessionSceneWavsAndMeta: () => ({ sceneWavs: [], takesByScene: {}, selectedTakeByScene: {} }),
    saveSessionMeta: (_wav, meta) => { savedMeta = clone(meta); },
    syncProjectDeliverablesToTikTokFolder() {},
    buildMasterBlueprintAndWavs: async (options) => {
      receivedPolicy = options.calibrationPolicy;
      // Simulate Escalón 3 splitting scene 2 into scenes 2 and 3 while reusing scene 1 without re-synthesizing
      const plan = {
        calibrationPolicy: options.calibrationPolicy,
        bloques: [{ copy_bloque: 'Uno' }, { copy_bloque: 'Dos A' }, { copy_bloque: 'Dos B' }],
      };
      await options.onPlan(plan);
      const s0 = { status: 'ready', audioRevision: 'rev-1', calibratedBlock: { bloque: 1, revision: 'rev-1', duracion_seg: 4, copy_bloque: 'Uno' } };
      const s1 = { status: 'ready', calibratedBlock: { bloque: 2, revision: 'rev-2a', duracion_seg: 6, copy_bloque: 'Dos A' } };
      const s2 = { status: 'ready', calibratedBlock: { bloque: 3, revision: 'rev-2b', duracion_seg: 6, copy_bloque: 'Dos B' } };
      await options.onSceneProgress({ index: 1, result: s1, wavBuffer: Buffer.from('wav-2a') });
      await options.onSceneProgress({ index: 2, result: s2, wavBuffer: Buffer.from('wav-2b') });
      return {
        status: 'ready',
        blueprint: { escenas: [{ escena: 1 }, { escena: 2 }, { escena: 3 }] },
        cleanContinuousWavBuf: Buffer.from('master-3-scenes'),
        sceneResults: [s0, s1, s2],
        plan,
      };
    },
  });
  vm.runInContext(section + '\nglobalThis.run = runProjectCalibration;', context);
  const res = await context.run({ projectId: 'policy-test', apiKey: 'test', voiceId: 'auto', scriptText: '', resume: true });
  assert.equal(res.status, 'ready');
  // Pinned legacy policy was preserved across resume
  assert.equal(receivedPolicy.policyId, 'legacy-4-6-8-10-v1');
  assert.deepEqual(Array.from(receivedPolicy.allowedSeconds), [4, 6, 8, 10]);
  // Calibration scenes synced to 3 scenes and preserved valid take for rev-1
  assert.equal(project.calibration.scenes.length, 3);
  assert.equal(savedMeta.takesByScene['1'][0].takeId, 'take-s1');
  assert.equal(savedMeta.selectedTakeByScene['1'], 'take-s1');
});

test('scene-emotion endpoint accepts flexible 3-15 integer durations and video-only changes trigger zero TTS calls', async () => {
  const timing = require('../lib/scene-timing');
  const { project, blueprint, meta } = fixture();
  meta.takesByScene['1'].push({ ...meta.takesByScene['1'][0], takeId: 'take-2' });
  write('session_meta_fixture.json', meta);
  project.calibration = {
    status: 'ready',
    calibrationPolicy: { policyId: 'flow-3-15-v3', allowedSeconds: timing.ALLOWED_SECONDS, maxTailSeconds: 0.5 },
    plan: { bloques: [{ duracion_objetivo_seg: 4, copy_bloque: 'Uno', copy_original_bloque: 'Uno' }] },
    scenes: [{ status: 'ready', calibratedBlock: { duracion_seg: 4, copy_bloque: 'Uno' } }],
  };
  let calibrated = 0;
  let capturedResumePlan = null;
  const runEmotion = routeRunner(
    "    if (pathname === '/api/smart-blueprint/scene-emotion'",
    "    // 8b. POST /api/flow-video-retime",
    {
      pathname: '/api/smart-blueprint/scene-emotion',
      structuredClone,
      sceneTiming: timing,
      normalizeEmotionRegisterKey: (k) => k || 'normal',
      parseJsonBody: async () => ({ projectId: project.id, sceneNumber: 1, durationSec: 13, copy: 'Idea completa de trece segundos.' }),
      readProjectsRaw: () => [structuredClone(project)],
      hydrateProject: (p) => ({ ...p, blueprint }),
      runProjectCalibration: async (opts) => {
        calibrated++;
        capturedResumePlan = opts.resumePlan;
        return { status: 'ready', blueprint: { escenas: [{ escena: 1, duracion_seg: 13 }] } };
      },
    }
  );
  const resValid = await runEmotion();
  assert.equal(resValid.status, 200);
  assert.equal(calibrated, 1);
  assert.equal(capturedResumePlan.bloques[0].duracion_objetivo_seg, 13);

  // Video take selection triggers 0 calibration / 0 TTS calls
  const takeChange = await post('/api/flow-scene-take/select', { projectId: 'fixture', escena: 1, takeId: 'take-2' });
  assert.equal(takeChange.status, 200);
  assert.equal(calibrated, 1);
});

test('runProjectCalibration persists shifted scene WAV checkpoints on disk after merge/split and resumes cleanly', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const section = source.slice(
    source.indexOf('const activeCalibrations = new Set();'),
    source.indexOf('function hydrateProject(')
  );
  const sceneFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-shifted-'));
  let project = { id: 'shifted-test', name: 'Shifted', scriptText: 'Guion completo.', voiceId: 'auto' };
  let callNum = 0;

  const context = vm.createContext({
    Buffer, crypto, fs, path, structuredClone, DATA_DIR: sceneFolder,
    updateJobStatus() {}, archiveProjectRevision() {},
    readProjectsRaw: () => [structuredClone(project)],
    updateProjectRecord: (id, mutate) => { project = mutate(structuredClone(project)); return project; },
    listHydratedProjects: () => [project],
    getBlueprintFileNameFromWav: (w) => `${w}.json`,
    getSessionStampFromWav: () => 'shifted',
    ensureSessionSceneWavsAndMeta: () => ({ sceneWavs: [], takesByScene: {}, selectedTakeByScene: {} }),
    readSessionMeta: () => null,
    saveSessionMeta() {},
    syncProjectDeliverablesToTikTokFolder() {},
    buildMasterBlueprintAndWavs: async (options) => {
      callNum++;
      if (callNum === 1) {
        // Initial pass: 4 scenes, then scenes 0 and 1 merge into 1 scene, shifting scene 2 (ready) -> index 1 and scene 3 (pending) -> index 2
        const merged0 = { status: 'ready', calibratedBlock: { bloque: 1, duracion_seg: 7, copy_bloque: 'Unidas uno y dos.' } };
        const shiftedReady = { status: 'ready', calibratedBlock: { bloque: 2, duracion_seg: 5, copy_bloque: 'Escena desplazada.' } };
        const shiftedPending = { status: 'pending', transportError: true, calibratedBlock: { bloque: 3, duracion_seg: 6, copy_bloque: 'Pendiente final.' } };
        const planAfterMerge = {
          bloques: [
            { bloque: 1, duracion_objetivo_seg: 7, copy_bloque: 'Unidas uno y dos.' },
            { bloque: 2, duracion_objetivo_seg: 5, copy_bloque: 'Escena desplazada.' },
            { bloque: 3, duracion_objetivo_seg: 6, copy_bloque: 'Pendiente final.' },
          ],
        };
        await options.onPlan(planAfterMerge);
        // Simulate initial 4 slots written before merge
        await options.onSceneProgress({ index: 2, result: shiftedReady, wavBuffer: Buffer.from('wav-shifted-ready'), totalScenes: 4 });
        await options.onSceneProgress({ index: 3, result: shiftedPending, wavBuffer: null, totalScenes: 4 });
        // Now merge happens: totalScenes becomes 3, rewriting index 0, 1, 2 and truncating index 3
        await options.onSceneProgress({ index: 0, result: merged0, wavBuffer: Buffer.from('wav-merged-0'), totalScenes: 3 });
        await options.onSceneProgress({ index: 1, result: shiftedReady, wavBuffer: Buffer.from('wav-shifted-ready'), totalScenes: 3 });
        await options.onSceneProgress({ index: 2, result: shiftedPending, wavBuffer: null, totalScenes: 3 });
        return {
          status: 'pending',
          blueprint: null,
          cleanContinuousWavBuf: null,
          sceneResults: [merged0, shiftedReady, shiftedPending],
          plan: planAfterMerge,
        };
      }
      // Second pass (resume: true): verify shifted scene at index 1 has its exact wavBuffer from disk
      assert.equal(options.resumeScenes.length, 3);
      assert.equal(options.resumeScenes[0].status, 'ready');
      assert.equal(options.resumeScenes[0].wavBuffer.toString(), 'wav-merged-0');
      assert.equal(options.resumeScenes[1].status, 'ready');
      assert.equal(options.resumeScenes[1].wavBuffer.toString(), 'wav-shifted-ready');
      assert.equal(options.resumeScenes[1].calibratedBlock.copy_bloque, 'Escena desplazada.');
      assert.equal(options.resumeScenes[2].status, 'pending');
      const finalReady = { status: 'ready', calibratedBlock: { bloque: 3, duracion_seg: 6, copy_bloque: 'Pendiente final.' } };
      await options.onSceneProgress({ index: 2, result: finalReady, wavBuffer: Buffer.from('wav-final-2'), totalScenes: 3 });
      return {
        status: 'ready',
        blueprint: { escenas: [{ escena: 1, duracion_seg: 7 }, { escena: 2, duracion_seg: 5 }, { escena: 3, duracion_seg: 6 }] },
        cleanContinuousWavBuf: Buffer.from('master-wav'),
        sceneResults: [options.resumeScenes[0], options.resumeScenes[1], finalReady],
        plan: options.resumePlan,
      };
    },
  });
  vm.runInContext(section + '\nglobalThis.run = runProjectCalibration;', context);

  const partial = await context.run({ projectId: 'shifted-test', apiKey: 'test', voiceId: 'auto', scriptText: 'Guion completo.' });
  assert.equal(partial.status, 'pending');
  assert.equal(project.calibration.scenes.length, 3);
  assert.equal(project.calibration.scenes[1].status, 'ready');
  assert.equal(fs.readFileSync(path.join(sceneFolder, project.calibration.scenes[1].wavFileName)).toString(), 'wav-shifted-ready');

  const resumed = await context.run({ projectId: 'shifted-test', apiKey: 'test', voiceId: 'auto', scriptText: 'Guion completo.', resume: true });
  assert.equal(resumed.status, 'ready');
  assert.equal(project.calibration.scenes.length, 3);
});

test('GET /api/config redacts apiKey and normalizes the triste register', async () => {
  fixture();
  const cfgRes = await fetch(base + '/api/config');
  assert.equal(cfgRes.status, 200);
  const cfgBody = await cfgRes.json();
  assert.equal(cfgBody.apiKey, '');
  assert.equal(typeof cfgBody.hasDefaultApiKey, 'boolean');

  assert.equal(normalizeEmotionRegisterKey('triste'), 'triste');
});
test('POST /api/flow-video-retime-batch deduplicates retried Flow attempts and syncs only the latest attempt per scene', async () => {
  const { createMontageService, encodeWavBuf } = require('../lib/montage-service.cjs');
  const { project, blueprint, meta } = fixture({ ready: false, complete: false });
  for (const sc of [1, 2]) {
    fs.writeFileSync(path.join(data, `scene_${sc}.wav`), encodeWavBuf(new Float32Array(24000 * 4), 24000));
  }
  meta.takesByScene = { '1': [], '2': [] };
  meta.selectedTakeByScene = {};
  let stored = structuredClone(meta);

  const flowDir = path.join(process.env.FABRICA_PROJECTS_ROOT, project.id, '02-flow', 'fixture');
  fs.mkdirSync(flowDir, { recursive: true });
  const attempt1Abs = path.join(flowDir, 'scene-1-attempt1.mp4');
  const attempt2Abs = path.join(flowDir, 'scene-1-attempt2.mp4');
  const scene2Abs = path.join(flowDir, 'scene-2-attempt1.mp4');
  for (const abs of [attempt1Abs, attempt2Abs, scene2Abs]) {
    fs.writeFileSync(abs, Buffer.from(`bytes:${path.basename(abs)}`));
  }
  const shaOf = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

  const syncedCalls = [];
  const svc = createMontageService({
    dataDir: data,
    projectsRoot: process.env.FABRICA_PROJECTS_ROOT,
    core: {
      context: () => ({
        project,
        blueprint,
        session: structuredClone(stored),
        revision: 'fixture',
        inputHash: 'hash-current',
        manifest: {
          flow: {
            scenes: [
              { scene: 1, attempt: 1, status: 'ready', inputHash: 'hash-current', file: attempt1Abs, sha256: shaOf(attempt1Abs) },
              { scene: 1, attempt: 2, status: 'ready', inputHash: 'hash-current', file: attempt2Abs, sha256: shaOf(attempt2Abs) },
              { scene: 2, attempt: 1, status: 'ready', inputHash: 'hash-current', file: scene2Abs, sha256: shaOf(scene2Abs) },
            ],
          },
        },
      }),
      resolveFile: (p) => path.resolve(p),
      relative: (p) => p,
      fileHash: shaOf,
      status: () => ({ stages: [] }),
    },
    requireCurrentProjectSession: () => project,
    readSessionMeta: () => structuredClone(stored),
    saveSessionMeta: (_wav, target) => { stored = structuredClone(target); },
    sessionFingerprint,
    getSessionStampFromWav: () => 'fixture',
    probeFlowVideo: async () => ({ width: 720, height: 1280, fps: 24, durationSec: 4, hasAudio: true }),
    phoneticWorker: {
      extractFlowAudios16kBatchAsync: async (items) =>
        items.map(() => ({
          wavPath: null,
          wavBuf: Buffer.alloc(44),
          floatSamples: new Float32Array(16000 * 4),
          sampleRate: 16000,
          cleanup() {},
        })),
      extractFlowAudio16kAsync: async () => ({
        wavPath: null,
        wavBuf: Buffer.alloc(44),
        floatSamples: new Float32Array(16000 * 4),
        sampleRate: 16000,
        cleanup() {},
      }),
      readCiroAlignmentCache: () => null,
    },
    flowPhoneticRetime: {
      ...require('../lib/flow-phonetic-retime.cjs'),
      alignDualPhoneticWordsAsync: async () => null,
    },
    renderRetimedFlowVideoWithFfmpeg: async ({ flowVideoPath, outVideoPath, targetWidth, targetHeight, frameCount, escenaNum }) => {
      syncedCalls.push({ targetScene: escenaNum, videoFileName: path.basename(flowVideoPath) });
      fs.writeFileSync(outVideoPath, Buffer.alloc(32));
      return {
        outVideoPath,
        streamCopySpec: { version: 1, width: targetWidth, height: targetHeight, fps: 24, frameCount },
      };
    },
    invalidateFinal: (target) => { target.finalVideo = null; },
    syncDeliverables() {},
    updateProjectRecord: () => project,
    updateJobStatus() {},
  });

  const plan = svc.inspectMontagePlan(project.id);
  assert.equal(plan.pendingSyncScenes.length, 2);
  assert.deepEqual(
    plan.pendingSyncScenes.map((s) => ({ scene: s.scene, file: path.basename(s.flowItem.file) })),
    [
      { scene: 1, file: 'scene-1-attempt2.mp4' },
      { scene: 2, file: 'scene-2-attempt1.mp4' },
    ],
  );

  const syncOut = await svc.syncPendingScenes(project.id, { plan });
  assert.equal(syncOut.results.length, 2);
  syncedCalls.sort((a, b) => a.targetScene - b.targetScene);
  assert.deepEqual(syncedCalls, [
    { targetScene: 1, videoFileName: 'scene-1-attempt2.mp4' },
    { targetScene: 2, videoFileName: 'scene-2-attempt1.mp4' },
  ]);
  assert.equal(stored.takesByScene['1'][0].origUploadName, 'scene-1-attempt2.mp4');
  assert.equal(stored.takesByScene['1'][0].origVideoFileName, null, '02-flow clips must not duplicate flow_original_*');
  assert.equal(stored.takesByScene['2'][0].origUploadName, 'scene-2-attempt1.mp4');
});

test('GET /api/fabrica/projects/:id/status and /file serve telemetry, episodeOverview, contact-sheet, cover, and tiktok-md safely', async () => {
  fixture();
  const core = require('../../../packages/core/projects.cjs');
  const epDir = path.join(core.cfg.episodesRoot, 'ep-http-fixture');
  fs.mkdirSync(path.join(epDir, 'data'), { recursive: true });
  fs.mkdirSync(path.join(epDir, 'work/stills'), { recursive: true });
  fs.mkdirSync(path.join(epDir, 'output'), { recursive: true });
  fs.writeFileSync(
    path.join(epDir, 'data/direction.md'),
    '# Historia\n\n### [0.0s - 4.0s] 1. Hook\n- **Modo:** presenter-hook\n- **Titular Hook:** «DEMO»\n',
  );
  fs.writeFileSync(path.join(epDir, 'work/stills/audit_contact_sheet.jpg'), Buffer.from('jpeg-sheet'));
  fs.writeFileSync(path.join(epDir, 'output/portada-tiktok.png'), Buffer.from('png-cover'));
  fs.writeFileSync(path.join(epDir, 'output/tiktok.md'), '# Copy TikTok\n\n#IA\n');

  const ctx = core.context('fixture');
  core.save('fixture', { ...ctx.manifest, episodeId: 'ep-http-fixture' });

  const statusRes = await fetch(`${base}/api/fabrica/projects/fixture/status`);
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.ok(statusJson.telemetry);
  assert.equal(statusJson.project.episodeId, 'ep-http-fixture');
  assert.deepEqual(statusJson.stages.map(s=>s.id),['research','voice','direction','production','review','render']);

  const sheetRes = await fetch(`${base}/api/fabrica/projects/fixture/file?kind=contact-sheet`);
  assert.equal(sheetRes.status, 200);
  assert.equal(sheetRes.headers.get('content-type'), 'image/jpeg');
  assert.equal(await sheetRes.text(), 'jpeg-sheet');

  const coverRes = await fetch(`${base}/api/fabrica/projects/fixture/file?kind=cover`);
  assert.equal(coverRes.status, 200);
  assert.equal(coverRes.headers.get('content-type'), 'image/png');
  assert.equal(await coverRes.text(), 'png-cover');

  const mdRes = await fetch(`${base}/api/fabrica/projects/fixture/file?kind=tiktok-md`);
  assert.equal(mdRes.status, 200);
  assert.match(mdRes.headers.get('content-type') || '', /^text\/markdown/);
  assert.match(await mdRes.text(), /# Copy TikTok/);
});

test('las métricas de un proyecto se limitan a agregados y omiten archivos corruptos o enlazados', async t => {
  fixture();
  const core = require('../../../packages/core/projects.cjs');
  const report = path.join(core.projectDir('fixture'), 'work/workflow-metrics.json');
  fs.mkdirSync(path.dirname(report), {recursive:true});
  t.after(() => fs.rmSync(report, {force:true}));
  const metrics = async () => {
    const response = await fetch(base + '/api/fabrica/projects/fixture/status');
    assert.equal(response.status, 200);
    return (await response.json()).workflowMetrics;
  };
  assert.equal(await metrics(), null);
  fs.writeFileSync(report, JSON.stringify({
    activeMs: 1800, engine: {requested:'auto', selected:'video', used:'video', compositor:'python'},
    models: [{model:'astra', requested:'low', sent:'low', confirmed:null, other:'excluded'}],
    stages: {'4. Render': {drawMs: 122, encodeMs: 100, instructionBytes: 511, inputTokens:-99, other:'excluded'}},
    tokens:{totalTokens:450}, operationsMs:{voice:315, render:230}, runs:{other:'excluded'},
  }));
  const result = await metrics();
  assert.equal(result.activeMs, 1800);
  assert.equal(result.engine.used, 'video');
  assert.equal(result.engine.compositor, 'python');
  assert.deepEqual(result.models, [{model:'astra', requested:'low', sent:'low'}]);
  assert.deepEqual(result.stages['4. Render'], {drawMs:122, encodeMs:100, instructionBytes:511});
  assert.doesNotMatch(JSON.stringify(result), /excluded/);
  fs.writeFileSync(report, '{');
  assert.equal(await metrics(), null);
  fs.unlinkSync(report);
  fs.symlinkSync(path.join(data,'projects.json'), report);
  assert.equal(await metrics(), null);
});

test('el video creativo terminado sirve la versión vigente por Range sin habilitar el paquete de publicación', async t => {
  fixture();
  const core = require('../../../packages/core/projects.cjs');
  const original = core.context('fixture').manifest;
  const project = core.projectDir('fixture');
  const draft = path.join(project,'00-guion/script-draft.md');
  const request = path.join(project,'work/workflow-request.json');
  const brief = path.join(project,'00-guion/brief.json');
  const paths=[draft,request,brief].map(file=>[file,fs.existsSync(file)?fs.readFileSync(file):null]);
  t.after(() => {
    core.save('fixture', original);
    for (const [file,bytes] of paths) {
      if (bytes) fs.writeFileSync(file,bytes);
      else fs.rmSync(file,{force:true});
    }
  });
  const episodeId = 'ep-preview';
  const dir = path.join(core.cfg.episodesRoot, episodeId);
  const inputs = 'd'.repeat(64);
  const movie = path.join(dir, 'work/reviews', 'creative-'+inputs+'-0-32/candidate.mp4');
  fs.mkdirSync(path.dirname(movie), {recursive:true});
  fs.mkdirSync(path.dirname(draft), {recursive:true});
  fs.mkdirSync(path.dirname(request), {recursive:true});
  fs.writeFileSync(draft,'Texto original.');
  fs.writeFileSync(request,'{"delivery":"creative"}');
  fs.writeFileSync(brief,'{}');
  fs.mkdirSync(path.join(dir,'data'), {recursive:true});
  fs.mkdirSync(path.join(dir,'source'), {recursive:true});
  fs.mkdirSync(path.join(dir,'output'), {recursive:true});
  fs.writeFileSync(path.join(dir,'output/tiktok.md'), 'Obsoleto');
  fs.writeFileSync(path.join(dir,'data/editorial.json'), '{"version":2}');
  fs.copyFileSync(draft,path.join(dir,'data/script.txt'));
  fs.copyFileSync(brief,path.join(dir,'data/brief.json'));
  fs.writeFileSync(path.join(dir,'source/master.wav'), 'voice');
  fs.writeFileSync(movie, '0123456789');
  const finalFile=path.join(dir,'output/final.mp4');
  fs.copyFileSync(movie,finalFile);
  const sha256 = core.fileHash(movie);
  fs.writeFileSync(path.join(path.dirname(movie),'report.json'),
    JSON.stringify({cut:'episode',inputs,frames:32,width:1080,height:1920,sha256}));
  const preview = {status:'ready',episodeId,sha256,inputs,frames:32,file:path.relative(core.cfg.root,movie),
    finalFile:path.relative(core.cfg.root,finalFile),
    sources: Object.fromEntries(['source/master.wav','data/editorial.json','data/script.txt','data/brief.json'].map(name=>[name,core.fileHash(path.join(dir,name))]))};
  const save = (changes={}) => core.save('fixture', {
    ...original,episodeId,preview:{...preview,...changes},render:{status:'pending'},
  });
  const status = async () => (await fetch(base+'/api/fabrica/projects/fixture/status')).json();
  save();
  const state = await status();
  assert.equal(state.delivery,'creative');
  assert.equal(state.preview.label,'Video terminado');
  assert.equal(state.preview.finalFile,preview.finalFile);
  assert.equal(state.preview.url,'/api/fabrica/projects/fixture/file?kind=preview&sha='+sha256);
  assert.equal(state.render.status,'pending');
  assert.equal(state.episodeOverview.deliverables.coverAvailable,false);
  assert.deepEqual(state.stageAudits,{});
  const url=base+state.preview.url;
  const range=await fetch(url,{headers:{Range:'bytes=2-4'}});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('content-range'),'bytes 2-4/10');
  assert.equal(await range.text(),'234');
  const download=await fetch(url+'&download=1');
  assert.match(download.headers.get('content-disposition'),/attachment.*fixture\.mp4/);
  assert.equal(await download.text(),'0123456789');
  assert.equal((await fetch(url.replace(sha256,inputs))).status,409);
  for(const kind of ['final','tiktok-md','cover']){
    assert.equal((await fetch(base+'/api/fabrica/projects/fixture/file?kind='+kind)).status,404);
  }
  fs.writeFileSync(path.join(dir,'output/descripcion.txt'), 'Música andina #Cultura');
  fs.writeFileSync(path.join(dir,'output/portada-tiktok.png'), 'arte');
  save({tiktok:{files:['descripcion.txt','portada-tiktok.png']}});
  const files=(await status()).episodeOverview.deliverables;
  assert.equal(await (await fetch(base+files.tiktokMdUrl)).text(),'Música andina #Cultura');
  assert.equal(await (await fetch(base+files.coverUrl)).text(),'arte');
  const archive = async () => {
    const response = await fetch(base+'/api/fabrica/projects/fixture/save-package',{
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({sha:sha256})
    });
    assert.equal(response.status,200);
    return (await response.json()).dir;
  };
  const archived=await archive();
  assert.equal(archived,await archive());
  assert.deepEqual(fs.readdirSync(archived).sort(),['descripcion.txt','final.mp4','portada-tiktok.png']);
  assert.equal(fs.readFileSync(path.join(archived,'descripcion.txt'),'utf8'),'Música andina #Cultura');
  save();
  fs.writeFileSync(request,'{"delivery":"publication"}');
  const promoting=await status();
  assert.equal(promoting.delivery,'publication');
  assert.equal(promoting.preview.url,state.preview.url);
  fs.writeFileSync(request,'{"delivery":"creative"}');
  fs.writeFileSync(draft,'Texto nuevo.');
  assert.equal((await fetch(url)).status,409);
  fs.writeFileSync(draft,'Texto original.');
  for (const change of [{episodeId:'other'}, {revisionId:'pending'}, {frames:8}, {file:movie}, {sources:{}}, {file:preview.finalFile}, {finalFile:preview.file}]) {
    save(change);
    assert.deepEqual((await status()).preview,{status:'stale'});
    assert.equal((await fetch(url)).status,409);
  }
  save();
  const master=path.join(dir,'source/master.wav');
  fs.writeFileSync(master,'changed');
  assert.deepEqual((await status()).preview,{status:'stale'});
  assert.equal((await fetch(url)).status,409);
  fs.writeFileSync(master,'voice');
  const other=movie+'.old';
  fs.renameSync(movie,other);
  fs.symlinkSync(other,movie);
  assert.equal((await fetch(url)).status,409);
  fs.unlinkSync(movie);
  fs.writeFileSync(movie,'different bytes');
  assert.equal((await fetch(url)).status,409);
});

test('missing Flow scenes never stop retime-batch or montage merge and synthesize black gaps over continuous 1.0x voice with mandatory visual coverage', async () => {
  const { execFileSync } = require('node:child_process');
  const ffmpegBin = require('ffmpeg-static');
  const ffprobeBin = require('ffprobe-static').path;
  const core = require('../../../packages/core/projects.cjs');
  const { meta, wav } = fixture({ complete: false, ready: false });
  const masterVoicePath = path.join(data, wav);
  const masterVoiceSha = crypto.createHash('sha256').update(fs.readFileSync(masterVoicePath)).digest('hex');
  const voicePcm = (file, filters = []) => execFileSync(ffmpegBin, [
    '-nostdin', '-v', 'error', '-i', file, '-map', '0:a:0', ...filters, '-f', 's16le', '-',
  ]);
  const expectedVoice = voicePcm(masterVoicePath, ['-af', 'aresample=48000,apad,atrim=end_sample=384000,asetpts=N/SR/TB']);
  const expectedVoiceSha = crypto.createHash('sha256').update(expectedVoice).digest('hex');
  assert.equal(expectedVoice.length, 384000 * 2);
  function assertMontageMedia(file) {
    assert.equal(fs.existsSync(file), true);
    const {streams} = JSON.parse(execFileSync(ffprobeBin, [
      '-v', 'error', '-show_streams', '-of', 'json', file,
    ], {encoding: 'utf8'}));
    const picture = streams.find(stream => stream.codec_type === 'video');
    const voice = streams.find(stream => stream.codec_type === 'audio');
    assert.equal(picture.avg_frame_rate, '24/1');
    assert.equal(picture.nb_frames, '192');
    assert.equal(Number(picture.duration), 8);
    assert.equal(voice.codec_name, 'flac');
    assert.equal(voice.sample_rate, '48000');
    assert.equal(Number(voice.start_time), 0);
    assert.equal(Number(voice.duration), 8);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(masterVoicePath)).digest('hex'), masterVoiceSha);
    assert.equal(crypto.createHash('sha256').update(voicePcm(file)).digest('hex'), expectedVoiceSha);
  }

  // Replace Scene 1 stub bytes with a real 4s 720x1280 24fps H.264 MP4; Scene 2 has NO take at all.
  const scene1Mp4 = path.join(data, meta.takesByScene['1'][0].syncedVideoFileName);
  execFileSync(ffmpegBin, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#102038:s=720x1280:r=24:d=4',
    '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
    '-t', '4',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    scene1Mp4,
  ], { stdio: 'ignore' });

  // Reset manifest for 'fixture' and record Scene 2 as missing in Flow (e.g. policy rejection)
  fs.rmSync(core.projectDir('fixture'), { recursive: true, force: true });
  core.recordMissingFlowScene('fixture', {
    scene: 2,
    reason: 'Rechazo de política en Google Flow',
    code: 'POLICY_REJECTED',
  });

  // Link 1: retime-batch succeeds with 200 even when 0 raw Flow clips exist on disk
  const batchRes = await post('/api/flow-video-retime-batch', { projectId: 'fixture' });
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.body.syncedCount, 0);
  assert.deepEqual(batchRes.body.missingFlowScenes, [2]);

  // Link 2 & 3: merge succeeds automatically for recorded missing_video scene, outputting 8s MP4 + mandatory coverage
  const mergePartial = await post('/api/flow-video-merge', { projectId: 'fixture' });
  assert.equal(mergePartial.status, 200, JSON.stringify(mergePartial.body));
  assert.deepEqual(mergePartial.body.missingVideoScenes, [2]);
  assert.equal(mergePartial.body.finalVideo.width, 720);
  assert.equal(mergePartial.body.finalVideo.height, 1280);
  const partialMp4Path = path.join(data, mergePartial.body.finalVideo.fileName);
  assertMontageMedia(partialMp4Path);
  const mandatoryPartial = mergePartial.body.finalVideo.upstreamCoverage?.mandatoryVisualCoverageWindows || [];
  assert.ok(
    mandatoryPartial.some(
      (w) => w.sceneIndex === 2 && w.startMs === 4000 && w.endMs === 8000 && w.reason === 'missing_flow_scene',
    ),
    `Expected missing_flow_scene window [4000..8000], got ${JSON.stringify(mandatoryPartial)}`,
  );

  // Even when 0/2 scenes have Flow clips (100% black gaps + continuous 1.0x voice), allowMissingScenes builds a valid 8s MP4
  meta.takesByScene['1'] = [];
  meta.takesByScene['2'] = [];
  write('session_meta_fixture.json', meta);
  const mergeAllBlack = await post('/api/flow-video-merge', {
    projectId: 'fixture',
    allowMissingScenes: true,
  });
  assert.equal(mergeAllBlack.status, 200, JSON.stringify(mergeAllBlack.body));
  assert.deepEqual(mergeAllBlack.body.missingVideoScenes, [1, 2]);
  assertMontageMedia(path.join(data, mergeAllBlack.body.finalVideo.fileName));
  const allBlackMandatory = mergeAllBlack.body.finalVideo.upstreamCoverage?.mandatoryVisualCoverageWindows || [];
  assert.equal(allBlackMandatory.filter((w) => w.reason === 'missing_flow_scene').length, 2);
});

test('scene-emotion preserves plain scriptText without JSON.stringify, Stage 1 emits voice-clock.json for early story CLI, and Bookend 24fps CFR+FLAC merge has zero AAC priming drift', async () => {
  const { execFileSync } = require('node:child_process');
  const ffmpegBin = require('ffmpeg-static');
  const ffprobeBin = require('ffprobe-static').path;
  const core = require('../../../packages/core/projects.cjs');

  // 1. Verify /api/smart-blueprint/scene-emotion preserves plain project.scriptText and saves project.sceneEmotionOverrides
  const timing = require('../lib/scene-timing');
  const { project, blueprint } = fixture();
  project.scriptText = 'Texto plano original que jamás debe volverse JSON serializado.';
  let capturedScriptText = null;
  let updatedRecord = structuredClone(project);
  const vm = require('node:vm');
  const srvSrc = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const emotionSlice = srvSrc.slice(
    srvSrc.indexOf("    if (pathname === '/api/smart-blueprint/scene-emotion'"),
    srvSrc.indexOf('    // 8b. POST /api/flow-video-retime'),
  );
  const fnEmotion = vm.runInNewContext(
    `(async () => {\n${emotionSlice}\n})`,
    {
      pathname: '/api/smart-blueprint/scene-emotion',
      req: { method: 'POST', headers: {} },
      res: {},
      getDefaultGeminiApiKey: () => 'mock',
      structuredClone,
      sceneTiming: timing,
      unwrapPlainScriptText: core.unwrapPlainScriptText,
      normalizeEmotionRegisterKey: (k) => k || 'normal',
      parseJsonBody: async () => ({ projectId: project.id, sceneNumber: 1, emotion: 'alegre' }),
      readProjectsRaw: () => [structuredClone(updatedRecord)],
      hydrateProject: (p) => ({ ...p, blueprint }),
      updateProjectRecord: (_id, mut) => {
        updatedRecord = mut(structuredClone(updatedRecord));
        return updatedRecord;
      },
      runProjectCalibration: async (opts) => {
        capturedScriptText = opts.scriptText;
        return { status: 'ready', blueprint };
      },
      sendJson: (_res, statusCode, payload) => ({ statusCode, payload }),
    },
  );
  const emoRes = await fnEmotion();
  assert.equal(emoRes.statusCode, 200);
  assert.equal(capturedScriptText, 'Texto plano original que jamás debe volverse JSON serializado.');
  assert.equal(updatedRecord.scriptText, 'Texto plano original que jamás debe volverse JSON serializado.');
  assert.equal(updatedRecord.scriptText.trim().startsWith('{'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(updatedRecord.sceneEmotionOverrides['1'])), {
    emocion_principal: 'alegre',
    registro_voz: 'alegre',
  });

  // 2. Bookend 3-scene fixture:
  // Escena 1 = 4s (96 frames, needsFlow: true)
  // Escena 2 = 5.125s (123 frames at 24fps, non-integer seconds, needsFlow: false)
  // Escena 3 = 3s (72 frames, needsFlow: true)
  // Total = 291 frames = 12.125s = 12125ms = 291,000 samples at 24000 Hz
  const totalFrames = 96 + 123 + 72; // 291 frames
  const sampleRate = 24000;
  const totalSamples = totalFrames * 1000; // 291000 samples (exact 12.125s)
  const totalDurationMs = Math.round((totalFrames * 1000) / 24); // 12125ms
  const wavName = 'tts_voz_ciro_1x_fiel_bookend.wav';
  const wavBuf = Buffer.alloc(44 + totalSamples * 2);
  wavBuf.write('RIFF');
  wavBuf.writeUInt32LE(wavBuf.length - 8, 4);
  wavBuf.write('WAVEfmt ', 8);
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(sampleRate, 24);
  wavBuf.writeUInt32LE(sampleRate * 2, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36);
  wavBuf.writeUInt32LE(wavBuf.length - 44, 40);
  for (let i = 0; i < totalSamples; i++) {
    wavBuf.writeInt16LE(Math.round(Math.sin(i * 0.09) * 6000), 44 + i * 2);
  }
  const masterWavPath = path.join(data, wavName);
  fs.writeFileSync(masterWavPath, wavBuf);

  const bpBookendName = 'blueprint_voz_ciro_flow_bookend.json';
  const bpBookend = {
    titulo: 'Bookend Precision Test',
    duracion_total_seg: 12.125,
    total_escenas: 3,
    escenas: [
      {
        escena: 1,
        needsFlow: true,
        rol_narrativo: 'Hook inicial',
        duracion_seg: 4,
        duracion_ms: 4000,
        frame_count_24fps: 96,
        copy: '¿Por qué fallan los prompts largos?',
        copy_original: '¿Por qué fallan los prompts largos?',
        tiempos_voz_seg: { inicio_voz: 0.08, fin_voz: 3.72, pausa_final: 0.28 },
      },
      {
        escena: 2,
        needsFlow: false,
        rol_narrativo: 'Desarrollo visual continuo',
        duracion_seg: 5.125,
        duracion_ms: 5125,
        frame_count_24fps: 123,
        copy: 'Porque mezclan contexto estático con reglas operativas sin estructura modular.',
        copy_original: 'Porque mezclan contexto estático con reglas operativas sin estructura modular.',
        tiempos_voz_seg: { inicio_voz: 0.06, fin_voz: 4.92, pausa_final: 0.205 },
      },
      {
        escena: 3,
        needsFlow: true,
        rol_narrativo: 'Cierre',
        duracion_seg: 3,
        duracion_ms: 3000,
        frame_count_24fps: 72,
        copy: 'Sepáralos en skills verificables hoy.',
        copy_original: 'Sepáralos en skills verificables hoy.',
        tiempos_voz_seg: { inicio_voz: 0.05, fin_voz: 2.75, pausa_final: 0.25 },
      },
    ],
  };

  const s1Mp4 = path.join(data, 'bookend_s1_sync.mp4');
  const s3Mp4 = path.join(data, 'bookend_s3_sync.mp4');
  fs.writeFileSync(path.join(data, 'scene_3.wav'), wavBuf.subarray(0, 44 + 3 * 24000 * 2));
  execFileSync(ffmpegBin, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#14243d:s=720x1280:r=24:d=4',
    '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
    '-t', '4',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    s1Mp4,
  ], { stdio: 'ignore' });
  execFileSync(ffmpegBin, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=#1f304a:s=720x1280:r=24:d=3',
    '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono',
    '-t', '3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    s3Mp4,
  ], { stdio: 'ignore' });

  const plainScript = bpBookend.escenas.map((s) => s.copy).join(' ');
  const bookendMeta = {
    masterWavFileName: wavName,
    revision: 'revbookend',
    sceneRevisions: { 1: 'a1', 2: 'a2', 3: 'a3' },
    sceneWavs: [
      { escena: 1, fileName: 'scene_1.wav', duracion_seg: 4 },
      { escena: 2, fileName: 'scene_2.wav', duracion_seg: 5.125 },
      { escena: 3, fileName: 'scene_3.wav', duracion_seg: 3 },
    ],
    takesByScene: {
      1: [{ takeId: 'tk1', escena: 1, audioRevision: 'a1', duracionSeg: 4, syncedVideoFileName: 'bookend_s1_sync.mp4' }],
      // Scene 2 intentionally has ZERO Flow takes (needsFlow: false)!
      3: [{ takeId: 'tk3', escena: 3, audioRevision: 'a3', duracionSeg: 3, syncedVideoFileName: 'bookend_s3_sync.mp4' }],
    },
    selectedTakeByScene: { 1: 'tk1', 3: 'tk3' },
    finalVideo: null,
  };
  const bookendProject = {
    id: 'proj_bookend_stage1',
    name: 'Bookend Precision Test',
    scriptText: plainScript,
    voiceId: 'voice-ciro',
    masterWavFileName: wavName,
    jsonFileName: bpBookendName,
    calibration: {
      status: 'ready',
      revision: 'revbookend',
      fingerprint: crypto.createHash('sha256').update(JSON.stringify([plainScript, 'voice-ciro'])).digest('hex'),
      scenes: [],
    },
  };
  write('projects.json', [bookendProject]);
  write(bpBookendName, bpBookend);
  write('session_meta_bookend.json', bookendMeta);

  // Emit Stage 1 artifacts and verify voice-clock.json + upstream-context.json + script.txt + early `story context` CLI
  const emitted = emitStage1EpisodeArtifacts({
    projectId: bookendProject.id,
    proj: bookendProject,
    calibration: { revision: 'revbookend' },
    blueprint: bpBookend,
    result: { cleanContinuousWavBuf: wavBuf, sceneResults: [] },
    plainScriptText: plainScript,
  });
  assert.ok(emitted && /^[a-z0-9][a-z0-9-]{0,79}$/.test(emitted.episodeId));
  const voiceClock = JSON.parse(fs.readFileSync(emitted.voiceClockPath, 'utf8'));
  assert.equal(voiceClock.schemaVersion, 'studio-technical-1');
  assert.equal(voiceClock.clockKind, 'voice-clock');
  assert.equal(voiceClock.source.durationMs, totalDurationMs);
  assert.equal(voiceClock.visual.shots.length, 3);
  assert.deepEqual(Object.keys(voiceClock.visual.shots[0].regions).sort(), ['face', 'head']);
  assert.deepEqual(voiceClock.visual.shots[1].regions, {});
  assert.equal(voiceClock.visual.shots[1].startMs, 4000);
  assert.equal(voiceClock.visual.shots[1].endMs, 9125);
  assert.deepEqual(Object.keys(voiceClock.visual.shots[2].regions).sort(), ['face', 'head']);

  const upstreamCtx = JSON.parse(fs.readFileSync(emitted.upstreamContextPath, 'utf8'));
  assert.deepEqual(upstreamCtx.mandatoryVisualCoverageWindows, [
    { startMs: 4000, endMs: 9125, reason: 'bookend_visual_body', scene: 2, sceneIndex: 2 },
  ]);
  assert.equal(fs.readFileSync(emitted.scriptPath, 'utf8').trim(), plainScript);


  // 3. Merge via /api/flow-video-merge WITHOUT Scene 2 clip -> 24fps CFR + FLAC lossless with 0 drift
  const mergeRes = await post('/api/flow-video-merge', {
    projectId: bookendProject.id,
    selectedWavFileName: wavName,
  });
  assert.equal(mergeRes.status, 200, JSON.stringify(mergeRes.body));
  const mergedMp4Path = path.join(data, mergeRes.body.finalVideo.fileName);
  assert.equal(fs.existsSync(mergedMp4Path), true);

  const probe = JSON.parse(
    execFileSync(
      ffprobeBin,
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mergedMp4Path],
      { encoding: 'utf8' },
    ),
  );
  const vStream = probe.streams.find((s) => s.codec_type === 'video');
  const aStream = probe.streams.find((s) => s.codec_type === 'audio');
  assert.equal(vStream.r_frame_rate, '24/1');
  assert.equal(vStream.avg_frame_rate, '24/1');
  assert.equal(Number(vStream.nb_frames), totalFrames);
  assert.equal(aStream.codec_name, 'flac');
  assert.equal(Number(aStream.sample_rate), 48000);

  assert.equal(Number(probe.streams.find(s=>s.codec_type==='audio').start_time),0);
  assert.ok(
    Math.abs(Number(probe.format.duration) * 1000 - totalDurationMs) < 0.5,
    `Expected ffprobe format.duration * 1000 ~${totalDurationMs}, got ${Number(probe.format.duration) * 1000}`,
  );
  // 4. Re-emitting Stage 1 with same script preserves episodeId when direction.md exists,
  //    while replacing the script mints a fresh episodeId so stale direction.md never leaks.
  fs.writeFileSync(path.join(emitted.epDataDir, 'direction.md'), '# Historia Visual\n', 'utf8');
  const reEmittedSame = emitStage1EpisodeArtifacts({
    projectId: bookendProject.id,
    proj: bookendProject,
    calibration: { revision: 'revbookend2' },
    blueprint: bpBookend,
    result: { cleanContinuousWavBuf: wavBuf, sceneResults: [] },
    plainScriptText: plainScript,
  });
  assert.equal(reEmittedSame.episodeId, emitted.episodeId);

  const replacedScript = 'Nuevo guion totalmente distinto sobre panadería artesanal.';
  const reEmittedDifferent = emitStage1EpisodeArtifacts({
    projectId: bookendProject.id,
    proj: { ...bookendProject, scriptText: replacedScript },
    calibration: { revision: 'revbookend3' },
    blueprint: { ...bpBookend, escenas: [{ ...bpBookend.escenas[0], copy: replacedScript }] },
    result: { cleanContinuousWavBuf: wavBuf, sceneResults: [] },
    plainScriptText: replacedScript,
  });
  assert.notEqual(reEmittedDifferent.episodeId, emitted.episodeId);
  assert.equal(fs.existsSync(path.join(reEmittedDifferent.epDataDir, 'direction.md')), false);
});

test('Stage 1 continuous-flow-13-15s emits CIRO_FRONTAL_REGIONS on all shots with empty mandatoryVisualCoverageWindows, and Stage 3 populates coverage only on failed Flow clips', async () => {
  const { execFileSync } = require('node:child_process');
  const ffmpegBin = require('ffmpeg-static');
  const core = require('../../../packages/core/projects.cjs');

  // 3 continuous Flow scenes: 14s + 15s + 13s = 42s (1008 frames @ 24fps, all needsFlow: true)
  const sampleRate = 24000;
  const totalSec = 14 + 15 + 13; // 42s
  const totalSamples = totalSec * sampleRate;
  const wavName = 'tts_voz_ciro_1x_fiel_contflow.wav';
  const wavBuf = Buffer.alloc(44 + totalSamples * 2);
  wavBuf.write('RIFF');
  wavBuf.writeUInt32LE(wavBuf.length - 8, 4);
  wavBuf.write('WAVEfmt ', 8);
  wavBuf.writeUInt32LE(16, 16);
  wavBuf.writeUInt16LE(1, 20);
  wavBuf.writeUInt16LE(1, 22);
  wavBuf.writeUInt32LE(sampleRate, 24);
  wavBuf.writeUInt32LE(sampleRate * 2, 28);
  wavBuf.writeUInt16LE(2, 32);
  wavBuf.writeUInt16LE(16, 34);
  wavBuf.write('data', 36);
  wavBuf.writeUInt32LE(wavBuf.length - 44, 40);
  fs.writeFileSync(path.join(data, wavName), wavBuf);

  const bpName = 'blueprint_voz_ciro_flow_contflow.json';
  const bpCont = {
    titulo: 'Flujo Continuo 13 a 15s',
    duracion_total_seg: 42,
    total_escenas: 3,
    escenario_primera_y_ultima_escena: {
      nombre_escenario: 'Estudio Editorial Grafito',
      escenas_que_lo_usan: [1, 3],
      descripcion_escenario: 'Estudio oscuro con profundidad espacial. Escenario vacío sin personas.',
    },
    escenas: [
      { escena: 1, needsFlow: true, escenario: 'Mismo escenario base (Ingrediente Flow)', duracion_seg: 14, duracion_ms: 14000, frame_count_24fps: 336, copy: 'Bloque continuo uno de catorce segundos a velocidad natural.' },
      { escena: 2, needsFlow: true, duracion_seg: 15, duracion_ms: 15000, frame_count_24fps: 360, copy: 'Bloque continuo dos de quince segundos para el medallón circular en el cuerpo.' },
      { escena: 3, needsFlow: true, escenario: 'Mismo escenario base (Ingrediente Flow)', duracion_seg: 13, duracion_ms: 13000, frame_count_24fps: 312, copy: 'Bloque continuo tres de trece segundos para el cierre completo.' },
    ],
  };
  const plainScript = bpCont.escenas.map((s) => s.copy).join(' ');
  const projCont = {
    id: 'proj_cont_13_15',
    name: 'Flujo Continuo 13 a 15s',
    scriptText: plainScript,
    voiceId: 'voice-ciro',
    masterWavFileName: wavName,
    jsonFileName: bpName,
    calibration: {
      status: 'ready',
      revision: 'revcont',
      fingerprint: crypto.createHash('sha256').update(JSON.stringify([plainScript, 'voice-ciro'])).digest('hex'),
      scenes: [],
    },
  };

  // Emit Stage 1 artifacts BEFORE Flow runs
  const emitted = emitStage1EpisodeArtifacts({
    projectId: projCont.id,
    proj: projCont,
    calibration: { revision: 'revcont' },
    blueprint: bpCont,
    result: { cleanContinuousWavBuf: wavBuf, sceneResults: [] },
    plainScriptText: plainScript,
  });
  assert.ok(emitted && fs.existsSync(emitted.voiceClockPath));
  const vc = JSON.parse(fs.readFileSync(emitted.voiceClockPath, 'utf8'));
  assert.equal(vc.visual.hasPresenter, true);
  assert.equal(vc.visual.shots.length, 3);
  assert.deepEqual(
    vc.visual.shots.map((s) => [s.startMs, s.endMs, Object.keys(s.regions).sort()]),
    [
      [0, 14000, ['face', 'head']],
      [14000, 29000, ['face', 'head']],
      [29000, 42000, ['face', 'head']],
    ],
  );
  const upStage1 = JSON.parse(fs.readFileSync(emitted.upstreamContextPath, 'utf8'));
  assert.deepEqual(upStage1.mandatoryVisualCoverageWindows, []);
  assert.deepEqual(
    upStage1.sceneArcMetadata.map((m) => [m.sceneIndex, m.needsFlow, m.hasSharedScenario]),
    [
      [1, true, true],
      [2, true, false],
      [3, true, true],
    ],
  );

  // Now simulate Stage 3 where Scene 1 & Scene 3 succeed in Flow, while Scene 2 fails with missing_video
  fs.writeFileSync(path.join(data, 'cont_s1.wav'), wavBuf.subarray(0, 44 + 14 * sampleRate * 2));
  fs.writeFileSync(path.join(data, 'cont_s2.wav'), wavBuf.subarray(0, 44 + 15 * sampleRate * 2));
  fs.writeFileSync(path.join(data, 'cont_s3.wav'), wavBuf.subarray(0, 44 + 13 * sampleRate * 2));
  const s1Video = path.join(data, 'cont_s1_sync.mp4');
  const s3Video = path.join(data, 'cont_s3_sync.mp4');
  execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'color=c=#14243d:s=160x288:r=24:d=14', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '14', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', s1Video], { stdio: 'ignore' });
  execFileSync(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'color=c=#1f304a:s=160x288:r=24:d=13', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '13', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', s3Video], { stdio: 'ignore' });

  const contMeta = {
    masterWavFileName: wavName,
    revision: 'revcont',
    sceneRevisions: { 1: 'c1', 2: 'c2', 3: 'c3' },
    sceneWavs: [
      { escena: 1, fileName: 'cont_s1.wav', duracion_seg: 14 },
      { escena: 2, fileName: 'cont_s2.wav', duracion_seg: 15 },
      { escena: 3, fileName: 'cont_s3.wav', duracion_seg: 13 },
    ],
    takesByScene: {
      1: [{ takeId: 'ctk1', escena: 1, audioRevision: 'c1', duracionSeg: 14, syncedVideoFileName: 'cont_s1_sync.mp4' }],
      3: [{ takeId: 'ctk3', escena: 3, audioRevision: 'c3', duracionSeg: 13, syncedVideoFileName: 'cont_s3_sync.mp4' }],
    },
    selectedTakeByScene: { 1: 'ctk1', 3: 'ctk3' },
    finalVideo: null,
  };
  write('projects.json', [projCont]);
  write(bpName, bpCont);
  write('session_meta_contflow.json', contMeta);
  // Simulate: Scene 1 failed on attempt 1 then succeeded on attempt 2, Scene 2 failed with missing_video, and Scene 3 succeeded with omissions_detected
  core.recordMissingFlowScene(projCont.id, { scene: 1, reason: 'Intento 1 temporal', code: 'FLOW_TEMP' });
  const ctxFlow = core.context(projCont.id);
  core.save(projCont.id, {
    ...ctxFlow.manifest,
    flow: {
      scenes: [
        ...(ctxFlow.manifest.flow?.scenes || []),
        {
          scene: 1,
          attempt: 2,
          status: 'ready',
          file: 'cont_s1_sync.mp4',
          inputHash: ctxFlow.inputHash,
          validation: { dialogue: 'verified', omittedWords: [] },
        },
        {
          scene: 2,
          attempt: 1,
          status: 'missing_video',
          inputHash: ctxFlow.inputHash,
          reason: 'Fallo en Flow',
        },
        {
          scene: 3,
          attempt: 1,
          status: 'ready',
          file: 'cont_s3_sync.mp4',
          inputHash: ctxFlow.inputHash,
          validation: { dialogue: 'omissions_detected', omittedWords: ['completo'] },
        },
      ],
    },
  });

  const mergeCont = await post('/api/flow-video-merge', {
    projectId: projCont.id,
    selectedWavFileName: wavName,
  });
  assert.equal(mergeCont.status, 200, JSON.stringify(mergeCont.body));
  assert.deepEqual(mergeCont.body.missingVideoScenes, [2]);
  assert.deepEqual(
    mergeCont.body.finalVideo.upstreamCoverage.mandatoryVisualCoverageWindows.map((w) => [w.sceneIndex, w.startMs, w.endMs, w.reason]),
    [
      [2, 14000, 29000, 'missing_flow_scene'],
      [3, 29000, 42000, 'omissions_detected'],
    ],
  );
  // Episode upstream-context.json is also updated immediately on Stage 3 merge
  const upAfterMerge = JSON.parse(fs.readFileSync(emitted.upstreamContextPath, 'utf8'));
  assert.deepEqual(
    upAfterMerge.mandatoryVisualCoverageWindows.map((w) => [w.sceneIndex, w.startMs, w.endMs, w.reason]),
    [
      [2, 14000, 29000, 'missing_flow_scene'],
      [3, 29000, 42000, 'omissions_detected'],
    ],
  );
});

test('POST /api/montage/run is idempotent with zero flow_original_* duplication, supports ?sha= Toma 1 vs Toma 2 preview, and accepts binary octet-stream uploads', async () => {
  const { execFileSync } = require('node:child_process');
  const ffmpegBin = require('ffmpeg-static');
  const core = require('../../../packages/core/projects.cjs');
  const { encodeWavBuf } = require('../lib/montage-service.cjs');

  const prevDisableAlign = process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN;
  process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN = '1';
  try {
    const pid = 'proj_demo_local';
    const wavName = 'tts_voz_ciro_1x_fiel_mrun.wav';
    const bpName = 'blueprint_voz_ciro_flow_mrun.json';
    const bp = {
      titulo: 'Montaje Run Test',
      escenas: [
        { escena: 1, duracion_seg: 2, frame_count_24fps: 48, copy: 'Uno dos tres.', copy_original: 'Uno dos tres.', tiempos_voz_seg: { inicio_voz: 0.1, fin_voz: 1.8 } },
        { escena: 2, duracion_seg: 2, frame_count_24fps: 48, copy: 'Cuatro cinco seis.', copy_original: 'Cuatro cinco seis.', tiempos_voz_seg: { inicio_voz: 0.1, fin_voz: 1.8 } },
      ],
    };
    const makeToneWav = (sec) => {
      const samples = new Float32Array(24000 * sec);
      for (let i = 2400; i < samples.length - 4800; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * 220 * i) / 24000);
      return encodeWavBuf(samples, 24000);
    };
    fs.writeFileSync(path.join(data, wavName), makeToneWav(4));
    fs.writeFileSync(path.join(data, 'mrun_s1.wav'), makeToneWav(2));
    fs.writeFileSync(path.join(data, 'mrun_s2.wav'), makeToneWav(2));
    write(bpName, bp);
    write('session_meta_mrun.json', {
      masterWavFileName: wavName,
      revision: 'mrun',
      sceneRevisions: { '1': 'mrun_r1', '2': 'mrun_r2' },
      sceneWavs: [
        { escena: 1, fileName: 'mrun_s1.wav', duracion_seg: 2 },
        { escena: 2, fileName: 'mrun_s2.wav', duracion_seg: 2 },
      ],
      takesByScene: { '1': [], '2': [] },
      selectedTakeByScene: {},
      finalVideo: null,
    });
    const proj = {
      id: pid,
      name: 'Montaje Run',
      scriptText: 'Uno dos tres. Cuatro cinco seis.',
      voiceId: 'auto',
      masterWavFileName: wavName,
      jsonFileName: bpName,
      resources: [],
      calibration: { status: 'ready', revision: 'mrun', scenes: [] },
    };
    write('projects.json', [proj]);

    const makeClip = (outFile, color) => {
      execFileSync(
        ffmpegBin,
        [
          '-v', 'error', '-y',
          '-f', 'lavfi', '-i', `color=c=${color}:s=720x1280:r=24:d=2`,
          '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=16000:duration=2',
          '-t', '2',
          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          outFile,
        ],
        { stdio: 'ignore' },
      );
    };
    const clipS1T1 = path.join(root, 'mrun_s1_t1.mp4');
    const clipS1T2 = path.join(root, 'mrun_s1_t2.mp4');
    const clipS2 = path.join(root, 'mrun_s2.mp4');
    makeClip(clipS1T1, 'navy');
    makeClip(clipS1T2, 'darkgreen');
    makeClip(clipS2, 'maroon');

    core.prepareFlow(pid);
    const regS1T1 = core.registerFlow(pid, { scene: 1, file: clipS1T1, attempt: 1, skipDialogueCheck: true });
    core.registerFlow(pid, { scene: 2, file: clipS2, attempt: 1, skipDialogueCheck: true });

    const beforeOrigCount = fs.readdirSync(data).filter((f) => f.startsWith('flow_original_')).length;
    const run1 = await post('/api/montage/run', { projectId: pid });
    assert.equal(run1.status, 200, JSON.stringify(run1.body));
    assert.equal(run1.body.ok, true);
    assert.equal(run1.body.streamCopyUsed, true);
    assert.equal(run1.body.mergeMode, 'stream-copy');
    assert.deepEqual(run1.body.autoSyncedScenes.map((s) => s.scene), [1, 2]);
    const afterOrigCount = fs.readdirSync(data).filter((f) => f.startsWith('flow_original_')).length;
    assert.equal(afterOrigCount, beforeOrigCount, 'Clips in 02-flow/ must NOT create duplicate flow_original_* files');

    const take1S1 = run1.body.sessionMeta.takesByScene['1'][0];
    assert.equal(take1S1.origVideoFileName, null);
    assert.ok(take1S1.origVideoRelPath);
    assert.match(take1S1.origVideoUrl, /\?kind=flow&scene=1&sha=[0-9a-f]{16}$/);

    // Second call is idempotent (0 scenes re-synced, instant stream-copy merge)
    const run2 = await post('/api/montage/run', { projectId: pid });
    assert.equal(run2.status, 200, JSON.stringify(run2.body));
    assert.equal(run2.body.autoSyncedScenes.length, 0);
    assert.equal(run2.body.streamCopyUsed, true);

    // Register a new Toma 2 for Scene 1, run again -> only Scene 1 syncs, AND both Toma 1 & Toma 2 previews resolve distinctly via &sha=
    const regS1T2 = core.registerFlow(pid, { scene: 1, file: clipS1T2, attempt: 2, skipDialogueCheck: true });
    const run3 = await post('/api/montage/run', { projectId: pid });
    assert.equal(run3.status, 200, JSON.stringify(run3.body));
    assert.deepEqual(run3.body.autoSyncedScenes.map((s) => s.scene), [1]);

    const t1Res = await fetch(`${base}/api/fabrica/projects/${pid}/file?kind=flow&scene=1&sha=${regS1T1.sha256.slice(0, 16)}`);
    const t2Res = await fetch(`${base}/api/fabrica/projects/${pid}/file?kind=flow&scene=1&sha=${regS1T2.sha256.slice(0, 16)}`);
    assert.equal(t1Res.status, 200);
    assert.equal(t2Res.status, 200);
    const t1Buf = Buffer.from(await t1Res.arrayBuffer());
    const t2Buf = Buffer.from(await t2Res.arrayBuffer());
    assert.equal(crypto.createHash('sha256').update(t1Buf).digest('hex'), regS1T1.sha256);
    assert.equal(crypto.createHash('sha256').update(t2Buf).digest('hex'), regS1T2.sha256);

    // Binary application/octet-stream manual upload to POST /api/flow-video-retime
    const rawClipBytes = fs.readFileSync(clipS2);
    const binRes = await fetch(`${base}/api/flow-video-retime`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Project-Id': pid,
        'X-Scene': '2',
        'X-File-Name': encodeURIComponent('manual_scene_02.mp4'),
        'X-Master-Wav': encodeURIComponent(wavName),
      },
      body: rawClipBytes,
    });
    const binBody = await binRes.json();
    assert.equal(binRes.status, 200, JSON.stringify(binBody));
    assert.equal(binBody.escena, 2);
    assert.ok(binBody.take?.origVideoFileName?.startsWith('flow_original_'), 'External binary upload persists its own origVideoFileName');
  } finally {
    if (prevDisableAlign === undefined) delete process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN;
    else process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN = prevDisableAlign;
  }
});

test('concurrent prepareSceneSync + commitSceneSync avoids global sessionFingerprint 409 while still enforcing per-scene audioRevision 409', async () => {
  const { createMontageService, encodeWavBuf } = require('../lib/montage-service.cjs');
  const { project, blueprint, meta } = fixture({ ready: false, complete: false });
  for (const sc of [1, 2]) {
    fs.writeFileSync(path.join(data, `scene_${sc}.wav`), encodeWavBuf(new Float32Array(24000 * 4), 24000));
  }
  meta.takesByScene = { '1': [], '2': [] };
  meta.selectedTakeByScene = {};
  let stored = structuredClone(meta);

  const flowDir = path.join(process.env.FABRICA_PROJECTS_ROOT, project.id, '02-flow', 'fixture');
  fs.mkdirSync(flowDir, { recursive: true });
  const c1 = path.join(flowDir, 'scene-01-conc.mp4');
  const c2 = path.join(flowDir, 'scene-02-conc.mp4');
  fs.writeFileSync(c1, Buffer.from('clip-1'));
  fs.writeFileSync(c2, Buffer.from('clip-2'));

  const svc = createMontageService({
    dataDir: data,
    projectsRoot: process.env.FABRICA_PROJECTS_ROOT,
    requireCurrentProjectSession: () => project,
    readSessionMeta: () => structuredClone(stored),
    saveSessionMeta: (_wav, target) => { stored = structuredClone(target); },
    sessionFingerprint,
    getSessionStampFromWav: () => 'fixture',
    probeFlowVideo: async () => ({ width: 720, height: 1280, fps: 24, durationSec: 4, hasAudio: true }),
    phoneticWorker: {
      extractFlowAudio16kAsync: async () => ({
        wavPath: null,
        wavBuf: Buffer.alloc(44),
        floatSamples: new Float32Array(16000 * 4),
        sampleRate: 16000,
        cleanup() {},
      }),
      readCiroAlignmentCache: () => null,
    },
    flowPhoneticRetime: {
      ...require('../lib/flow-phonetic-retime.cjs'),
      alignDualPhoneticWordsAsync: async () => null,
    },
    renderRetimedFlowVideoWithFfmpeg: async ({ outVideoPath, targetWidth, targetHeight, frameCount }) => {
      fs.writeFileSync(outVideoPath, Buffer.alloc(32));
      return { outVideoPath, streamCopySpec: { version: 1, width: targetWidth, height: targetHeight, fps: 24, frameCount } };
    },
    invalidateFinal: (t) => { t.finalVideo = null; },
    syncDeliverables() {},
    updateProjectRecord: () => project,
    updateJobStatus() {},
  });

  // Prepare BOTH scenes concurrently BEFORE either commits
  const [prep1, prep2] = await Promise.all([
    svc.prepareSceneSync({ projectId: project.id, targetScene: 1, videoFilePath: c1, videoFileName: 'scene-01-conc.mp4' }),
    svc.prepareSceneSync({ projectId: project.id, targetScene: 2, videoFilePath: c2, videoFileName: 'scene-02-conc.mp4' }),
  ]);

  // Committing both succeeds without false 409 because sceneRevisions['1'] and ['2'] remain valid
  const [com1, com2] = await Promise.all([svc.commitSceneSync(prep1), svc.commitSceneSync(prep2)]);
  assert.equal(com1.escena, 1);
  assert.equal(com2.escena, 2);
  assert.equal(stored.takesByScene['1'].length, 1);
  assert.equal(stored.takesByScene['2'].length, 1);

  // Changing ONLY Scene 1's audioRevision MUST reject stale commit for Scene 1 with 409
  stored.sceneRevisions['1'] = 'audio1_changed';
  await assert.rejects(() => svc.commitSceneSync(prep1), (err) => err.statusCode === 409);
});

test('stream-copy merge with non-integer frame_count_24fps + isBlackGap passes ffprobe with 0 drift and falls back cleanly to re-encode on mismatched resolution', async () => {
  const { execFileSync } = require('node:child_process');
  const ffmpegBin = require('ffmpeg-static');
  const { createMontageService, encodeWavBuf } = require('../lib/montage-service.cjs');

  const workDir = path.join(root, 'stream-copy-check');
  fs.mkdirSync(workDir, { recursive: true });
  const svc = createMontageService({
    dataDir: workDir,
    projectsRoot: process.env.FABRICA_PROJECTS_ROOT,
    runtimeMontageDir: path.join(workDir, 'runtime-montage'),
    updateJobStatus() {},
  });

  // Total 72 frames = 3.000s split into non-integer 37 frames (1.541667s) + 35 frames black gap (1.458333s)
  const rawClip = path.join(workDir, 'raw_s1.mp4');
  execFileSync(
    ffmpegBin,
    [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=#1d3557:s=720x1280:r=24:d=2',
      '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono',
      '-t', '2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      rawClip,
    ],
    { stdio: 'ignore' },
  );
  const ciroSceneWav = encodeWavBuf(new Float32Array(Math.round((37 / 24) * 24000)), 24000);
  const fullWavPath = path.join(workDir, 'continuous_3s.wav');
  fs.writeFileSync(fullWavPath, encodeWavBuf(new Float32Array(24000 * 3), 24000));

  const pass1Out = path.join(workDir, 'pass1_s1.mp4');
  const pass1Res = await svc.renderRetimedFlowVideoWithFfmpeg({
    flowVideoPath: rawClip,
    ciroWavBuf: ciroSceneWav,
    setptsExpr: '1.0000',
    targetDurationSec: 37 / 24,
    frameCount: 37,
    targetWidth: 720,
    targetHeight: 1280,
    outVideoPath: pass1Out,
    escenaNum: 1,
  });
  assert.equal(pass1Res.streamCopySpec.version, 1);
  assert.equal(pass1Res.streamCopySpec.frameCount, 37);

  // Merge via stream-copy (Scene 1 real 37f + Scene 2 cached black gap 35f = 72f exact)
  const mergedStreamCopy = path.join(workDir, 'merged_sc.mp4');
  const mergeRes = await svc.mergeSceneVideosWithContinuousAudio({
    sceneVideoSpecs: [
      { escena: 1, durationSec: 37 / 24, frameCount: 37, videoPath: pass1Out, streamCopySpec: pass1Res.streamCopySpec, isBlackGap: false },
      { escena: 2, durationSec: 35 / 24, frameCount: 35, videoPath: null, isBlackGap: true },
    ],
    continuousWavPath: fullWavPath,
    targetWidth: 720,
    targetHeight: 1280,
    totalDurationSec: 3.0,
    outVideoPath: mergedStreamCopy,
  });
  assert.equal(mergeRes.streamCopyUsed, true);
  assert.equal(mergeRes.mergeMode, 'stream-copy');

  const inspected = JSON.parse(require('node:child_process').execFileSync(require('ffprobe-static').path,
    ['-v','error','-show_streams','-show_format','-of','json',mergedStreamCopy]));
  assert.equal(inspected.streams.find(s=>s.codec_type==='video').avg_frame_rate,'24/1');
  assert.equal(Number(inspected.streams.find(s=>s.codec_type==='audio').start_time),0);
  assert.ok(Math.abs(Number(inspected.format.duration)-3)<0.005);

  // Heterogeneous resolution / missing streamCopySpec falls back automatically to filtergraph re-encode
  const mergedFallback = path.join(workDir, 'merged_fb.mp4');
  const fbRes = await svc.mergeSceneVideosWithContinuousAudio({
    sceneVideoSpecs: [
      { escena: 1, durationSec: 37 / 24, frameCount: 37, videoPath: pass1Out, streamCopySpec: { ...pass1Res.streamCopySpec, width: 540 }, isBlackGap: false },
      { escena: 2, durationSec: 35 / 24, frameCount: 35, videoPath: null, isBlackGap: true },
    ],
    continuousWavPath: fullWavPath,
    targetWidth: 720,
    targetHeight: 1280,
    totalDurationSec: 3.0,
    outVideoPath: mergedFallback,
  });
  assert.equal(fbRes.streamCopyUsed, false);
  assert.equal(fbRes.mergeMode, 'reencode');
  assert.equal(fs.existsSync(mergedFallback), true);
});

test('Stage 1 aligns words and pre-populates the Ciro cache',async()=>{
  const { alignStage1VoiceClockAsync } = require('../server');
  const { encodeWavBuf } = require('../lib/montage-service.cjs');
  const phoneticWorker = require('../lib/phonetic-align-worker.cjs');

  const epDir = path.join(process.env.FABRICA_PROJECTS_ROOT, 'episodes', 'ep-clock-prio-test');
  const epDataDir = path.join(epDir, 'data');
  fs.mkdirSync(epDataDir, { recursive: true });
  const voiceClockPath = path.join(epDataDir, 'voice-clock.json');
  const s1WavPath = path.join(data, 'stage1_prio_s1.wav');
  const s1WavBuf = encodeWavBuf(new Float32Array(24000 * 3), 24000);
  fs.writeFileSync(s1WavPath, s1WavBuf);

  const voiceClockObj = {
    clockKind: 'voice-clock',
    source: { durationMs: 3000 },
    words: [
      { id: 'w000001', text: 'Hola', startMs: 100, endMs: 500 },
      { id: 'w000002', text: 'mundo.', startMs: 600, endMs: 1200 },
    ],
    segments: [{ id: 's0001', firstWordId: 'w000001', lastWordId: 'w000002', sceneIndex: 1, copy: 'Hola mundo.' }],
  };
  fs.writeFileSync(voiceClockPath, JSON.stringify(voiceClockObj));

  const origCacheDir = process.env.VOZ_CIRO_CIRO_CACHE_DIR;
  const tmpCacheDir = path.join(root, 'ciro-cache-test');
  process.env.VOZ_CIRO_CIRO_CACHE_DIR = tmpCacheDir;
  const fakeWorkerApi = {
    resolveAlignmentPaths: () => ({ alignReady: true }),
    alignSinglePhoneticAsync: async ({ wavBuf, copyText }) => {
      const words = [
        { word: 'Hola', start: 0.24, end: 0.58, score: 0.94 },
        { word: 'mundo.', start: 0.62, end: 1.12, score: 0.96 },
      ];
      phoneticWorker.writeCiroAlignmentCache(wavBuf, copyText, words, 'mps');
      return { words, speechBounds: { startSec: 0.24, endSec: 1.12 }, cacheHit: false };
    },
  };
  try {
    const res = await alignStage1VoiceClockAsync({
      emitted: { voiceClockPath, voiceClock: voiceClockObj },
      blueprint: { escenas: [{ escena: 1, duracion_seg: 3, frame_count_24fps: 72, copy: 'Hola mundo.' }] },
      sessionMeta: { sceneWavs: [{ escena: 1, fileName: 'stage1_prio_s1.wav', duracion_seg: 3 }] },
      dataDir: data,
      phoneticWorkerApi: fakeWorkerApi,
    });
    assert.ok(res && res.clockAlignmentMethod === 'wav2vec2_ctc');
    const updatedClock = JSON.parse(fs.readFileSync(voiceClockPath, 'utf8'));
    assert.equal(updatedClock.clockAlignmentMethod, 'wav2vec2_ctc');
    assert.equal(updatedClock.words[0].startMs, 240);
    assert.equal(updatedClock.words[1].startMs, 620);
    assert.ok(phoneticWorker.readCiroAlignmentCache(s1WavBuf, 'Hola mundo.'), 'Stage 1 must pre-populate Ciro alignment cache');
  } finally {
    if (origCacheDir === undefined) delete process.env.VOZ_CIRO_CIRO_CACHE_DIR;
    else process.env.VOZ_CIRO_CIRO_CACHE_DIR = origCacheDir;
  }
});
test('montage-service hardening: single probe per unvalidated clip, master-WAV fallback keeps wav2vec2, empty binary upload returns 400 with zero orphans, Stage 1 clears stale montage-ciro-words, and batch 16k cleanup on failure', async () => {
  const { createMontageService, encodeWavBuf } = require('../lib/montage-service.cjs');
  const phoneticWorker = require('../lib/phonetic-align-worker.cjs');
  const { execFileSync } = require('node:child_process');
  const ffmpegBin = require('ffmpeg-static');

  // 1. syncPendingScenes: reuses producer's preProbedVideoMeta (1 probe total) and aligns via master WAV when sceneWavs is empty
  const { project, blueprint, meta } = fixture({ ready: false, complete: false });
  meta.sceneWavs = []; // intentionally missing per-scene WAV to trigger master WAV slicing in prepareSceneSync
  meta.takesByScene = { '1': [], '2': [] };
  meta.selectedTakeByScene = {};
  fs.writeFileSync(path.join(data, project.masterWavFileName), encodeWavBuf(new Float32Array(24000 * 8), 24000));
  const clip1Abs = path.join(process.env.FABRICA_PROJECTS_ROOT, project.id, '02-flow', 'rev1', 'scene-01-unvalidated.mp4');
  fs.mkdirSync(path.dirname(clip1Abs), { recursive: true });
  fs.writeFileSync(clip1Abs, Buffer.from('fake-mp4-bytes'));
  const clip1Rel = path.relative(path.resolve(__dirname, '../../..'), clip1Abs);
  let stored = structuredClone(meta);
  let probeCalls = 0;
  let alignCalls = 0;

  const svc = createMontageService({
    dataDir: data,
    projectsRoot: process.env.FABRICA_PROJECTS_ROOT,
    episodesRoot: path.join(process.env.FABRICA_PROJECTS_ROOT, 'episodes'),
    core: {
      context: () => ({
        revision: 'rev1',
        inputHash: 'ih-1',
        project,
        blueprint,
        session: stored,
        manifest: {
          flow: {
            scenes: [{ scene: 1, status: 'ready', inputHash: 'ih-1', file: clip1Rel, sha256: 'e'.repeat(64) }],
          },
        },
      }),
      fileHash: () => 'e'.repeat(64),
      relative: (p) => path.relative(path.resolve(__dirname, '../../..'), p),
      status: () => ({ stages: [] }),
    },
    phoneticWorker: {
      extractFlowAudios16kBatchAsync: async () => [
        { wavPath: null, wavBuf: encodeWavBuf(new Float32Array(16000 * 4), 16000), floatSamples: new Float32Array(16000 * 4), sampleRate: 16000, cleanup() {} },
      ],
      extractFlowAudio16kAsync: async () => ({
        wavPath: null, wavBuf: encodeWavBuf(new Float32Array(16000 * 4), 16000), floatSamples: new Float32Array(16000 * 4), sampleRate: 16000, cleanup() {},
      }),
    },
    flowPhoneticRetime: {
      ...require('../lib/flow-phonetic-retime.cjs'),
      alignDualPhoneticWordsAsync: async () => {
        alignCalls += 1;
        return {
          ciroWords: [{ word: 'Uno.', start: 0.2, end: 0.9, score: 0.95 }],
          flowWords: [{ word: 'Uno.', start: 0.2, end: 0.9, score: 0.95 }],
          ciroBounds: { startSec: 0.2, endSec: 0.9 },
          flowBounds: { startSec: 0.2, endSec: 0.9 },
        };
      },
    },
    probeFlowVideo: async () => {
      probeCalls += 1;
      return { width: 720, height: 1280, fps: 24, durationSec: 4, hasAudio: true };
    },
    renderRetimedFlowVideoWithFfmpeg: async ({ outVideoPath }) => {
      fs.writeFileSync(outVideoPath, Buffer.from('synced-mp4'));
      return { outVideoPath, streamCopySpec: { version: 1, width: 720, height: 1280, fps: 24, bf: 0, g: 24, colorspace: 'bt709', frameCount: 96 } };
    },
    requireCurrentProjectSession: () => project,
    readSessionMeta: () => structuredClone(stored),
    saveSessionMeta: (_w, m) => { stored = structuredClone(m); },
    findProjectByWavOrId: () => project.id,
    readProjectsRaw: () => [project],
    updateProjectRecord: () => project,
    updateJobStatus() {},
  });

  const syncOut = await svc.syncPendingScenes(project.id);
  assert.equal(syncOut.results.length, 1);
  assert.equal(probeCalls, 1, `Expected 1 probeFlowVideo call (reused from producer), got ${probeCalls}`);
  assert.equal(alignCalls, 1, 'prepareSceneSync must still run wav2vec2 when producer lacked per-scene WAV');
  assert.equal(syncOut.results[0].take.metodoAlineacion, 'wav2vec2_ctc');

  // 2. Empty 0-byte binary upload returns HTTP 400 and writes ZERO flow_original_* files
  const beforeOrigs = new Set(fs.readdirSync(data).filter((f) => f.startsWith('flow_original_')));
  const emptyBinHttpRes = await fetch(`${base}/api/flow-video-retime`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Project-Id': project.id,
      'X-Scene': '1',
      'X-File-Name': 'empty.mp4',
    },
    body: new Uint8Array(0),
  });
  const emptyBinRes = { status: emptyBinHttpRes.status, body: await emptyBinHttpRes.json() };
  assert.equal(emptyBinRes.status, 400);
  const afterOrigs = fs.readdirSync(data).filter((f) => f.startsWith('flow_original_') && !beforeOrigs.has(f));
  assert.equal(afterOrigs.length, 0, 'Empty binary upload must not create orphan flow_original_* files');

  // 3. emitStage1EpisodeArtifacts removes stale montage-ciro-words.json when re-emitting Stage 1
  const cleanWav = encodeWavBuf(new Float32Array(24000 * 4), 24000);
  const emittedA = emitStage1EpisodeArtifacts({
    projectId: project.id,
    proj: project,
    calibration: { revision: 'rev_stale_1' },
    blueprint: { titulo: 'Stale Clean', escenas: [{ escena: 1, duracion_seg: 4, duracion_ms: 4000, copy: 'Hola mundo.' }] },
    result: { cleanContinuousWavBuf: cleanWav, sceneResults: [] },
    plainScriptText: 'Hola mundo.',
  });
  const staleMcw = path.join(emittedA.epDataDir, 'montage-ciro-words.json');
  fs.writeFileSync(staleMcw, JSON.stringify({ words: [{ id: 'w1', text: 'OLD', startMs: 0, endMs: 500 }] }));
  assert.equal(fs.existsSync(staleMcw), true);
  emitStage1EpisodeArtifacts({
    projectId: project.id,
    proj: project,
    calibration: { revision: 'rev_stale_2' },
    blueprint: { titulo: 'Stale Clean', escenas: [{ escena: 1, duracion_seg: 4, duracion_ms: 4000, copy: 'Hola nuevo.' }] },
    result: { cleanContinuousWavBuf: cleanWav, sceneResults: [] },
    plainScriptText: 'Hola nuevo.',
  });
  assert.equal(fs.existsSync(staleMcw), false, 'Re-emitting Stage 1 must delete stale montage-ciro-words.json');

  // 4. extractFlowAudios16kBatchAsync cleans up already-extracted temp WAVs when another clip in the batch fails
  const validClip = path.join(root, 'batch_ok.mp4');
  const badClip = path.join(root, 'batch_bad.mp4');
  execFileSync(
    ffmpegBin,
    [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=24:d=1',
      '-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=1',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', validClip,
    ],
    { stdio: 'ignore' },
  );
  fs.writeFileSync(badClip, Buffer.from('not-a-video'));
  const explicitOut1 = path.join(root, 'batch_out_1.wav');
  await assert.rejects(
    () => phoneticWorker.extractFlowAudios16kBatchAsync([{ videoPath: validClip, outWavPath: explicitOut1 }, { videoPath: badClip }], 2),
  );
  assert.equal(fs.existsSync(explicitOut1), false, 'Failed batch extraction must clean up already-extracted WAV files');

  // 5. collectUpstreamCoverageForMerge trusts clean wav2vec2_ctc retiming over minor 1-word Flow brand flag
  const { collectUpstreamCoverageForMerge } = require('../lib/montage-service.cjs');
  const cleanRetimingName = 'retiming_clean_s1.json';
  fs.writeFileSync(
    path.join(data, cleanRetimingName),
    JSON.stringify({
      metodo_alineacion: 'wav2vec2_ctc',
      fluidez_pct: 90,
      omisiones_flow_detectadas: [],
      segmentos_video: [{ tipo: 'habla', ciro_inicio: 0, ciro_fin: 10, velocidad_video: 1.02 }],
    }),
  );
  const flowOmissionsMinor = new Map([
    [
      1,
      {
        scene: 1,
        file: 'projects/p/02-flow/r/scene-01-abc.mp4',
        validation: { dialogue: 'omissions_detected', omittedWords: ['chatgpt'], coverageRatio: 0.968, tailTruncated: false },
      },
    ],
  ]);
  const metaClean = {
    selectedTakeByScene: { '1': 'take_clean_1' },
    takesByScene: { '1': [{ takeId: 'take_clean_1', retimingFileName: cleanRetimingName, origUploadName: 'scene-01-abc.mp4' }] },
  };
  const covClean = collectUpstreamCoverageForMerge(
    data,
    [{ escena: 1, duracion_seg: 10, needsFlow: true }],
    metaClean,
    flowOmissionsMinor,
  );
  assert.equal(covClean.mandatoryVisualCoverageWindows.length, 0, 'Clean phonetic retiming must not be covered by a 1-word minor Flow flag');

  const flowOmissionsMajor = new Map([
    [
      1,
      {
        scene: 1,
        file: 'projects/p/02-flow/r/scene-01-abc.mp4',
        validation: { dialogue: 'omissions_detected', omittedWords: ['una', 'frase', 'entera'], coverageRatio: 0.72, tailTruncated: false },
      },
    ],
  ]);
  const covMajor = collectUpstreamCoverageForMerge(
    data,
    [{ escena: 1, duracion_seg: 10, needsFlow: true }],
    metaClean,
    flowOmissionsMajor,
  );
  assert.equal(covMajor.mandatoryVisualCoverageWindows.length, 1, 'Major >=3-word Flow omission must still trigger fallback coverage');
});

test('visual system serves native identities, guides and fonts without sample media',async()=>{
  const catalog=await (await fetch(base+'/api/fabrica/visual-system')).json();
  assert.ok(catalog.styles.some(s=>s.id==='dada'));
  assert.ok(catalog.styles.some(s=>s.id==='obsidian-fable'));
  assert.ok(catalog.styles.some(s=>s.id==='lupa'));
  assert.ok(catalog.styles.filter(s=>['dada','lupa','relieve','obsidian-fable'].includes(s.id))
    .every(s=>s.hasThumbnail === true));
  assert.equal(catalog.activeStyle,catalog.defaultStyle);
  for(const style of ['dada','obsidian-fable','lupa']){
    const data=await (await fetch(base+'/api/fabrica/visual-system?style='+style)).json();
    assert.equal(data.styleSpec.id,style);
    assert.ok(data.guideMarkdown.length>100);
    assert.deepEqual(data.anchors,[]);
    assert.deepEqual(data.previews,[]);
    assert.equal(data.previewVideoUrl,null);
    const font='/api/fabrica/visual-styles/'+style+'/fonts/'+data.styleSpec.fonts[0].file;
    assert.equal((await fetch(base+font,{method:'HEAD'})).status,200);
  }
  for(const suffix of ['%2e%2e%2f%2e%2e%2f.env','not-found.js','fonts/missing.ttf']){
    assert.ok((await fetch(base+'/api/fabrica/visual-styles/dada/'+suffix)).status>=400);
  }
});
test('Relieve · Cine Editorial 3D conserva su identidad sin muestras del catálogo', async () => {
  const url = base + '/api/fabrica/visual-system';
  const catalog = await (await fetch(url)).json();
  const id = 'relieve';
  assert.ok(catalog.styles.some(s => s.id === id && s.status === 'approved'));
  const style = await (await fetch(url + '?style=' + id)).json();
  assert.equal(style.activeStyle, id);
  assert.equal(style.defaultStyle, catalog.defaultStyle);
  assert.equal(style.styleSpec.name, 'Relieve · Cine Editorial 3D');
  assert.equal(style.styleSpec.musicAllowed, true);
  assert.match(style.styleSpec.typography, /cifras/);
  assert.match(style.styleSpec.variations, /personajes/);
  assert.deepEqual(style.anchors, []);
  assert.deepEqual(style.previews, []);
  assert.equal(style.previewVideoUrl, null);
});
test('P1-9: Stage 1 propagates phonetic alignment failures when alignReady=true and invalidates stale manifest.flow/render on voice or script updates', async () => {
  const { alignStage1VoiceClockAsync, invalidateProjectManifestOnVoiceOrScriptChange } = require('../server');
  const { encodeWavBuf } = require('../lib/montage-service.cjs');
  const core = require('../../../packages/core/projects.cjs');

  // 1. alignStage1VoiceClockAsync returns null when alignReady=false, but throws explicit errors when alignReady=true and alignment fails
  const epDir = path.join(process.env.FABRICA_PROJECTS_ROOT, 'episodes', 'ep-p1-9-align-err');
  const epDataDir = path.join(epDir, 'data');
  fs.mkdirSync(epDataDir, { recursive: true });
  const voiceClockPath = path.join(epDataDir, 'voice-clock.json');
  const wavFileName = 'p1_9_s1.wav';
  fs.writeFileSync(path.join(data, wavFileName), encodeWavBuf(new Float32Array(24000 * 3), 24000));
  const baseVoiceClock = {
    clockKind: 'voice-clock',
    source: { durationMs: 3000 },
    words: [{ id: 'w000001', text: 'Hola', startMs: 0, endMs: 500 }],
    segments: [{ id: 's1', firstWordId: 'w000001', lastWordId: 'w000001' }],
  };
  fs.writeFileSync(voiceClockPath, JSON.stringify(baseVoiceClock));

  const notReadyRes = await alignStage1VoiceClockAsync({
    emitted: { voiceClockPath, voiceClock: baseVoiceClock },
    blueprint: { escenas: [{ escena: 1, duracion_seg: 3, copy: 'Hola mundo.' }] },
    sessionMeta: { sceneWavs: [{ escena: 1, fileName: wavFileName, duracion_seg: 3 }] },
    dataDir: data,
    phoneticWorkerApi: {
      resolveAlignmentPaths: () => ({ alignReady: false }),
      alignSinglePhoneticAsync: async () => { throw new Error('must not run'); },
    },
  });
  assert.equal(notReadyRes, null, 'When alignReady=false, Stage 1 alignment skips gracefully');

  await assert.rejects(
    () =>
      alignStage1VoiceClockAsync({
        emitted: { voiceClockPath, voiceClock: baseVoiceClock },
        blueprint: { escenas: [{ escena: 1, duracion_seg: 3, copy: 'Hola mundo.' }] },
        sessionMeta: { sceneWavs: [{ escena: 1, fileName: wavFileName, duracion_seg: 3 }] },
        dataDir: data,
        phoneticWorkerApi: {
          resolveAlignmentPaths: () => ({ alignReady: true }),
          alignSinglePhoneticAsync: async () => null,
        },
      }),
    (err) => err.code === 'STAGE1_PHONETIC_ALIGN_FAILED',
  );

  await assert.rejects(
    () =>
      alignStage1VoiceClockAsync({
        emitted: { voiceClockPath, voiceClock: baseVoiceClock },
        blueprint: { escenas: [{ escena: 1, duracion_seg: 3, copy: 'Hola mundo.' }] },
        sessionMeta: { sceneWavs: [{ escena: 1, fileName: 'missing_s1.wav', duracion_seg: 3 }] },
        dataDir: data,
        phoneticWorkerApi: {
          resolveAlignmentPaths: () => ({ alignReady: true }),
          alignSinglePhoneticAsync: async () => ({ words: [] }),
        },
      }),
    (err) => err.code === 'STAGE1_ALIGN_SCENE_WAV_MISSING',
  );

  // 2. Re-emitting Stage 1 with a new voice revision invalidates stale manifest.flow & manifest.render
  const { project } = fixture();
  const cleanWav1 = encodeWavBuf(new Float32Array(24000 * 4), 24000);
  const cleanWav2 = encodeWavBuf(new Float32Array(24000 * 4).fill(0.05), 24000);
  const emitted1 = emitStage1EpisodeArtifacts({
    projectId: project.id,
    proj: project,
    calibration: { revision: 'rev_v1' },
    blueprint: { titulo: 'Manifest Inv', escenas: [{ escena: 1, duracion_seg: 4, copy: 'Texto original.' }] },
    result: { cleanContinuousWavBuf: cleanWav1, sceneResults: [] },
    plainScriptText: 'Texto original.',
  });
  const manifestPath = path.join(core.projectDir(project.id), 'manifest.json');
  const seededManifest = {
    ...JSON.parse(fs.readFileSync(manifestPath, 'utf8')),
    imported: { mode: 'montage', upstreamHash: 'old_up', sourceSha256: 'a'.repeat(64) },
    flow: { scenes: [{ scene: 1, status: 'ready', file: 'old.mp4', sha256: 'b'.repeat(64) }] },
    render: { status: 'ready', file: 'output/final.mp4', sha256: 'c'.repeat(64) },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(seededManifest, null, 2));

  emitStage1EpisodeArtifacts({
    projectId: project.id,
    proj: project,
    calibration: { revision: 'rev_v2' },
    blueprint: { titulo: 'Manifest Inv', escenas: [{ escena: 1, duracion_seg: 4, copy: 'Texto original.' }] },
    result: { cleanContinuousWavBuf: cleanWav2, sceneResults: [] },
    plainScriptText: 'Texto original.',
  });
  const afterRecalManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(afterRecalManifest.flow, { scenes: [] }, 'New Stage 1 voice revision must clear stale manifest.flow');
  assert.deepEqual(afterRecalManifest.render, { status: 'pending' }, 'New Stage 1 voice revision must reset manifest.render');
  assert.equal(afterRecalManifest.imported, undefined);
  assert.equal(afterRecalManifest.episodeHistory?.at(-1)?.episodeId, emitted1.episodeId);

  // 3. POST /api/projects/update invalidates manifest.flow & manifest.render when scriptText or voiceId changes, but preserves on name-only update
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      ...afterRecalManifest,
      revision: 'rev_v2',
      flow: { scenes: [{ scene: 1, status: 'ready', file: 's1.mp4', sha256: 'd'.repeat(64) }] },
      render: { status: 'ready', file: 'output/final.mp4' },
    }, null, 2),
  );
  const nameOnly = await post('/api/projects/update', { projectId: project.id, name: 'Título Renombrado' });
  assert.equal(nameOnly.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).flow.scenes.length, 1, 'Name-only update must preserve manifest.flow');

  const scriptUpdate = await post('/api/projects/update', { projectId: project.id, scriptText: 'Guion completamente actualizado.' });
  assert.equal(scriptUpdate.status, 200);
  const afterScriptManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(afterScriptManifest.flow, { scenes: [] }, 'Script update must invalidate manifest.flow');
  assert.deepEqual(afterScriptManifest.render, { status: 'pending' }, 'Script update must invalidate manifest.render');

  // 4. invalidateProjectManifestOnVoiceOrScriptChange also resets manifest on transcription replacement
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      ...afterScriptManifest,
      flow: { scenes: [{ scene: 1, status: 'ready', file: 's1_b.mp4' }] },
      render: { status: 'ready', file: 'output/final.mp4' },
    }, null, 2),
  );
  assert.equal(invalidateProjectManifestOnVoiceOrScriptChange(project.id), true);
  const afterTranscribeManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(afterTranscribeManifest.flow, { scenes: [] });
  assert.deepEqual(afterTranscribeManifest.render, { status: 'pending' });
});
