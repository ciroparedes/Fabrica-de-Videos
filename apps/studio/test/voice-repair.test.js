'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-voice-repair-'));
const data = path.join(root, 'studio-data');
Object.assign(process.env, {
  FABRICA_PROJECTS_ROOT:root, FABRICA_WORKSPACE_ROOT:root, VOZ_CIRO_DATA_DIR:data,
  VOZ_CIRO_VOICE_DIR:path.join(root, 'voices'), VOZ_CIRO_DISABLE_DOTENV:'1',
  FABRICA_WORKFLOW_VOICE_REVIEW:'codex', GEMINI_API_KEY:'local-test-only',
  FABRICA_WORKFLOW_WORKER:'0', FABRICA_WORKFLOW_REUSE_MEDIA:'0',
});
const studio = require('../server');
const voice = require('../lib/voice-alignment.cjs');
const core = require('../../../packages/core/projects.cjs');
test.after(() => fs.rmSync(root, {recursive:true,force:true}));
const hash = (bytes, copy = '') => createHash('sha256').update(bytes).update(copy).digest('hex');
const json = f => JSON.parse(fs.readFileSync(f));
const save = (f, obj) => fs.writeFileSync(f, JSON.stringify(obj));
const project = () => studio.readProjectsRaw()[0];

function wav(seconds, n) {
  const samples = seconds * 24_000;
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF'); b.writeUInt32LE(b.length-8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24_000, 24); b.writeUInt32LE(48_000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(b.length-44,40);
  for (let i = 0; i < samples; i++) b.writeInt16LE(Math.round(Math.sin(i * .07 * n) * 7000), 44 + i*2);
  return b;
}

function fixture(t, id) {
  const ep = path.join(root,'episodes',id + '-old');
  const job = path.join(root,id);
  for (const dir of [path.join(ep,'data'),path.join(ep,'source'),path.join(job,'work'),path.join(job,'00-guion')]) {
    fs.mkdirSync(dir,{recursive:true});
  }
  const words = ['Mira.', 'Quede.', 'Quieto.'];
  const scriptText = words.join(' ');
  const voiceId = 'ciro-test';
  const revision = id + '1';
  const masterWavFileName = 'tts_voz_ciro_1x_fiel_' + revision + '.wav';
  const master = wav(3,1);
  const sourceSha256 = hash(master);
  const plan = {bloques:words.map((copy,i) => ({
    bloque:i+1, copy_bloque:copy, copy_original_bloque:copy, needsFlow:false,
  }))};
  const scenes = plan.bloques.map((b,i) => {
    const wavFileName = 'calibration_' + revision + '_scene_' + (i+1) + '.wav';
    const bytes = wav(1,i+1);
    fs.writeFileSync(path.join(data,wavFileName),bytes);
    return {status:'ready',wavFileName, audioRevision:hash(bytes,b.copy_bloque),
      calibratedBlock:{...b, duracion_seg:1, frame_count_24fps:24, voice_id_usado:voiceId}};
  });
  const calibration = {status:'ready',revision,plan,scenes,
    fingerprint:hash(JSON.stringify([scriptText,voiceId])), calibrationPolicy:{packingMode:'voice-only'}};
  save(path.join(data,'projects.json'),[{id, name:id, calibration, voiceId, masterWavFileName, scriptText}]);
  fs.writeFileSync(path.join(data,masterWavFileName),master);
  fs.writeFileSync(path.join(ep,'source/master.wav'),master);
  const clock = {
    source:{sha256:sourceSha256,durationMs:3000},
    words:words.map((text,i)=>({id:'w'+i,text,startMs:1000*i,endMs:1000*i+980})),
    segments:words.map((_,i)=>({id:'s'+i,firstWordId:'w'+i,lastWordId:'w'+i})),
  };
  save(path.join(ep,'data/technical.json'),clock);
  save(path.join(ep,'data/voice-clock.json'),clock);
  fs.writeFileSync(path.join(ep,'data/script.txt'),scriptText);
  fs.writeFileSync(path.join(job,'00-guion/script-draft.md'),scriptText);
  save(path.join(job,'00-guion/brief.json'),{presenter:false});
  const episodeId = path.basename(ep);
  const manifest = path.join(job,'manifest.json');
  save(manifest,{id,episodeId,revision,render:{status:'pending'}});
  const file = path.join(job,'work/voice-repair.json');
  const defects = [{start:1.1,end:1.6,expected:'Quede',heard:'Crede'}];
  save(file,{episodeId,sourceSha256,defects});

  // Stub the network, the local phonetic model and the independent listener,
  // keeping the real assembly, mastering, selection and persistence code.
  const calls = [];
  t.mock.method(core.stageAudits,'assertStageAuditGate',()=>{});
  t.mock.method(https,'request',(_opts,cb) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.write = message => calls.push(JSON.parse(message).input[0].content[0].text);
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200;
      cb(res);
      const audio = {type:'audio',data:wav(2,4+calls.length).toString('base64')};
      res.emit('data',Buffer.from(JSON.stringify({steps:[{type:'model_output',content:[audio]}]})));
      res.emit('end');
    };
    return req;
  });
  const verifyMaster = voice.verifyMaster;
  t.mock.method(voice,'verifyMaster',opts=>verifyMaster({...opts,worker:{
    alignSinglePhoneticAsync:async ({samples})=>({words:[{score:.9,start:0,end:samples.length/24_000}]}),
  }}));
  const listener = t.mock.method(voice,'listen',async bytes=>({sourceSha256:hash(bytes),approved:true,defects:[]}));
  return {ep,job,manifest,file,calls,listener,scenes,defects,sourceSha256,episodeId,
    run:()=>studio.repairProjectVoice(id,file)};
}

test('una revisión conserva las tomas buenas, reloj y máster anteriores y publica otra revisión', async t => {
  const f = fixture(t,'recibo');
  const previous = project();
  // The reported listening window crosses the first block, but the quote
  // belongs to the second. The cached original also belongs to other episodes.
  save(f.file,{...json(f.file),defects:[{...f.defects[0],start:.9}]});
  const cache = path.join(data,'segment_cache','seg_' + hash(previous.voiceId + '||Quede.').slice(0,28) + '.wav');
  const cached = wav(1,8);
  fs.writeFileSync(cache,cached);
  const files = ['data/voice-clock.json','data/technical.json','source/master.wav'];
  const before = files.map(name => hash(fs.readFileSync(path.join(f.ep,name))));
  const result = await f.run();
  assert.equal(result.status,'ready');
  assert.notEqual(result.episodeId,f.episodeId);
  assert.deepEqual(f.calls,['Quede.']);
  assert.ok(fs.readFileSync(cache).equals(cached));
  assert.equal(f.listener.mock.callCount(),1);
  const active = project();
  assert.deepEqual(active.previousRevisions[0].calibration,previous.calibration);
  assert.equal(active.previousRevisions[0].sealedEpisodeId,f.episodeId);
  assert.equal(hash(fs.readFileSync(path.join(data,previous.masterWavFileName))),f.sourceSha256);
  assert.deepEqual(files.map(name => hash(fs.readFileSync(path.join(f.ep,name)))),before);
  for (const i of [0,2]) {
    const s = active.calibration.scenes[i];
    assert.equal(s.wavFileName,f.scenes[i].wavFileName);
    assert.equal(hash(fs.readFileSync(path.join(data,s.wavFileName)),s.calibratedBlock.copy_bloque),f.scenes[i].audioRevision);
  }
  assert.notEqual(active.calibration.scenes[1].wavFileName,f.scenes[1].wavFileName);
  const manifest = json(f.manifest);
  assert.equal(manifest.episodeHistory[0].episodeId,f.episodeId);
  assert.deepEqual(manifest.voiceRepair,{previousEpisodeId:f.episodeId,sourceSha256:f.sourceSha256,affected:[1],attempts:1});
  const next = json(path.join(root,'episodes',result.episodeId,'data/voice-clock.json'));
  assert.equal(next.source.sha256,hash(fs.readFileSync(path.join(data,active.masterWavFileName))));
  assert.ok(next.words[2].startMs > 2800);
  assert.equal(next.alignment.auditions.at(-1).approved,true);
  await assert.rejects(f.run(), /episodio activo/);
  assert.equal(f.calls.length,1);
});

test('el segundo intento parte del primer diagnóstico y descarta solo las tomas cuestionadas', async t => {
  const f = fixture(t,'pista');
  let count = 0;
  f.listener.mock.mockImplementation(async bytes=>{
    const approved = ++count === 2;
    return {sourceSha256:hash(bytes),approved,defects:approved ? [] : f.defects};
  });
  const result = await f.run();
  assert.deepEqual(f.calls,['Quede.','Quede.']);
  assert.equal(result.attempts,2);
  const clock = json(path.join(root,'episodes',result.episodeId,'data/voice-clock.json'));
  assert.deepEqual(clock.alignment.auditions.map(a=>a.approved),[false,true]);
  assert.equal(clock.alignment.auditions[1].sourceSha256,clock.source.sha256);
});

test('un cambio concurrente durante la escucha no publica una toma ni sobrescribe el episodio', async t => {
  const f = fixture(t,'concurrente');
  const before = project();
  f.listener.mock.mockImplementation(async bytes=>{
    save(f.manifest,{...json(f.manifest),revision:'otro-encargo'});
    return {sourceSha256:hash(bytes),approved:true,defects:[]};
  });
  await assert.rejects(f.run(),/episodio activo/);
  assert.equal(json(f.manifest).revision,'otro-encargo');
  assert.equal(project().masterWavFileName,before.masterWavFileName);
  assert.deepEqual(project().calibration,before.calibration);
});

test('un error persistente agota dos tomas incluso al reanudar y conserva la aprobación original', async t => {
  const f = fixture(t,'faro');
  const previous = project(), manifest = json(f.manifest);
  f.listener.mock.mockImplementation(async bytes=>({sourceSha256:hash(bytes),approved:false,defects:f.defects}));
  await assert.rejects(f.run(),/Locución rechazada/);
  await assert.rejects(f.run(),/agotaron/);
  assert.deepEqual(f.calls,['Quede.','Quede.']);
  assert.deepEqual(project().calibration,previous.calibration);
  assert.equal(project().masterWavFileName,previous.masterWavFileName);
  assert.deepEqual(json(f.manifest),manifest);
});

test('rechaza diagnóstico sin cita, bloque alterado, reloj adulterado y revisión desde fuera del flujo sin gastar API', async t => {
  const f = fixture(t,'ruta');
  const packet = json(f.file);
  save(f.file,{...packet,defects:[{...packet.defects[0],expected:'Hola'}]});
  await assert.rejects(f.run(),/frase denunciada/);
  save(f.file,packet);
  const tech = path.join(f.ep,'data/technical.json');
  const old = json(tech);
  save(tech,{...old,words:[]});
  await assert.rejects(f.run(),/reloj cambiaron/);
  save(tech,old);
  fs.appendFileSync(path.join(data,f.scenes[2].wavFileName),'X');
  await assert.rejects(f.run(),/bloque de origen/);
  assert.equal(f.calls.length,0);
  const cli = spawnSync(process.execPath,[path.resolve(__dirname,'../../../scripts/fabrica.mjs'),
    'voice','retry','--project','ruta','--repair-file',f.file],
    {env:{...process.env,FABRICA_WORKFLOW_VOICE_REVIEW:''},encoding:'utf8'});
  assert.equal(cli.status,1);
  assert.match(cli.stderr,/coordinador de Codex/);
});
