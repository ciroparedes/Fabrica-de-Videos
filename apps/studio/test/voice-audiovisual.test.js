'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-audiovisual-'));
const data = path.join(root, 'studio-data');
Object.assign(process.env, {
  FABRICA_PROJECTS_ROOT:root, FABRICA_WORKSPACE_ROOT:root, VOZ_CIRO_DATA_DIR:data,
  VOZ_CIRO_VOICE_DIR:path.join(root, 'voices'), VOZ_CIRO_DISABLE_DOTENV:'1',
  GEMINI_API_KEY:'test-only', FABRICA_WORKFLOW_VOICE_REVIEW:'',
});
const studio = require('../server');
const voice = require('../lib/voice-alignment.cjs');
const core = require('../../../packages/core/projects.cjs');
const sha = data => createHash('sha256').update(data).digest('hex');
const read = file => JSON.parse(fs.readFileSync(file));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const id = 'audiovisual', job = path.join(root, id);
const script = 'Uno. Dos. Tres.';
const brief = path.join(job, '00-guion/brief.json');
const profile = path.join(job, 'work/direction-profile.json');
const request = path.join(job, 'work/workflow-request.json');
const beats = [213, 398, 511, 760].map((durationMs, afterWord) => ({id:'beat'+afterWord, afterWord, durationMs}));
beats.push({id:'solo-voz', afterWord:1, durationMs:0});

test.before(async () => {
  fs.mkdirSync(path.dirname(brief), {recursive:true});
  fs.mkdirSync(path.dirname(profile), {recursive:true});
  fs.writeFileSync(path.join(job, '00-guion/script-draft.md'), script + '\n');
  save(path.join(data, 'projects.json'), [{id, name:'Prueba', scriptText:script, voiceId:'mock'}]);
  await new Promise(resolve => studio.server.listen(0, '127.0.0.1', resolve));
});
test.after(async () => {
  await new Promise(resolve => studio.server.close(resolve));
  fs.rmSync(root, {recursive:true, force:true});
});

function prepareStory() {
  save(brief, {storyBeats:beats, presenter:true, manualScript:false});
  save(profile, {profile:'estudio', narrative:true, audiovisual:true});
  save(request, {delivery:'creative', presenter:true, presenterVersion:1});
}

function tone(n) {
  const b = Buffer.alloc(44 + 48000);
  b.write('RIFF'); b.writeUInt32LE(b.length-8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(48000, 40);
  for (let i=0; i<24000; i++) b.writeInt16LE(Math.round(Math.sin(i * .05 * n) * 7000), 44 + i*2);
  return b;
}

test('solo se escuchan de forma no bloqueante los guiones creativos con dirección audiovisual', () => {
  prepareStory();
  const approved = voice.approval(job, script);
  assert.equal(approved.creativeAudition, true);
  assert.equal(approved.pausePlan.length, 4);
  save(request, {...read(request), delivery:'publication'});
  assert.equal(voice.approval(job, script).creativeAudition, false);
  save(request, {delivery:'creative', presenter:false});
  save(brief, {...read(brief), presenter:false});
  assert.equal(voice.approval(job, script).creativeAudition, true);
  for (const disable of [
    () => save(profile, {...read(profile), audiovisual:false}),
    () => save(brief, {...read(brief), manualScript:true}),
    () => save(request, {...read(request), reuseVoice:'original'}),
  ]) {
    prepareStory();
    disable();
    const approval = voice.approval(job, script);
    assert.equal(approval.pausePlan, undefined);
    assert.equal(approval.creativeAudition, undefined);
  }
});

test('reservas PCM de inicio, interior y cierre sobreviven a reintentos, selección y reanudación', async t => {
  prepareStory();
  const calls = [], heard = [];
  t.mock.method(core.stageAudits, 'assertStageAuditGate', () => {});
  t.mock.method(https, 'request', (_opts, cb) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.write = message => calls.push(JSON.parse(message).input[0].content[0].text);
    req.end = () => {
      const res = new EventEmitter();
      res.statusCode = 200;
      cb(res);
      const audio = {type:'audio', data:tone(calls.length).toString('base64')};
      res.emit('data', Buffer.from(JSON.stringify({steps:[{type:'model_output', content:[audio]}]})));
      res.emit('end');
    };
    return req;
  });
  const verify = voice.verifyMaster;
  t.mock.method(voice, 'verifyMaster', opts => verify({...opts, worker:{
    alignSinglePhoneticAsync:async ({samples}) => {
      assert.ok(samples.length >= 23988 && samples.length <= 25012);
      return {words:[{score:.95, start:.02, end:.98}]};
    },
  }}));
  const first = {start:.3, end:.8, expected:'Uno', heard:'Una'};
  // The interval includes some of the middle take. Only the last word was flagged.
  const last = {start:2.5, end:3.8, expected:'Tres', heard:'Tren'};
  t.mock.method(voice, 'listen', async wav => {
    const defects = heard.length === 1 ? [last] : [first,last];
    heard.push(sha(wav));
    return {approved:false, sourceSha256:sha(wav), defects};
  });
  const prepare = async resume => {
    const res = await fetch('http://127.0.0.1:' + studio.server.address().port + '/api/smart-blueprint', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({projectId:id, resume}),
    });
    return res.json();
  };
  const result = await prepare(false);
  assert.equal(result.status, 'ready', JSON.stringify(result.error));
  assert.deepEqual(calls, ['Uno.', 'Dos.', 'Tres.', 'Uno.', 'Tres.', 'Tres.']);
  assert.equal(heard.length, 3);
  const episode = read(path.join(job, 'manifest.json')).episodeId;
  const file = path.join(root, 'episodes', episode, 'data/voice-clock.json');
  const clock = read(file);
  assert.equal(clock.source.sha256, heard[1]);
  assert.equal(clock.alignment.auditions, undefined);
  assert.equal(clock.voiceWarnings.length, 1);
  assert.match(clock.voiceWarnings[0], /Tres.*Tren/);
  assert.equal(clock.words.map(w => w.text).join(' '), script);
  assert.equal(clock.segments.length, 3);
  assert.equal(clock.pausePlanSha256, sha(JSON.stringify(beats.slice(0,4).map(b => [b.id,b.afterWord,b.durationMs]))));
  const wav = fs.readFileSync(path.join(data, result.continuousFileName));
  assert.equal(sha(wav), clock.source.sha256);
  const frame = ms => Math.round(ms * 24 / 1000);
  assert.equal(clock.pauses.length, 4);
  for (const [i, p] of clock.pauses.entries()) {
    assert.equal(p.afterWord, i);
    assert.equal(p.id, beats[i].id);
    assert.equal(frame(p.endMs) - frame(p.startMs), Math.ceil(beats[i].durationMs * 24 / 1000));
    assert.ok(p.startMs >= (clock.words[i-1]?.endMs ?? 0));
    assert.ok(p.endMs <= (clock.words[i]?.startMs ?? clock.source.durationMs));
    assert.equal(wav.subarray(44+frame(p.startMs)*2000, 44+frame(p.endMs)*2000).some(Boolean), false);
  }
  assert.equal(clock.pauses[0].startMs, 0);
  assert.equal(clock.pauses.at(-1).endMs, clock.source.durationMs);
  const altered = Buffer.from(wav);
  altered.writeInt16LE(200, 44);
  const changedClock = {...clock, source:{...clock.source, sha256:sha(altered)}};
  await assert.rejects(verify({wavBuf:altered, clock:changedClock, scriptText:script}), /no conserva la pausa/);
  assert.equal((await prepare(true)).status, 'ready');
  assert.deepEqual(read(file), clock);
  assert.equal(heard.length, 3);
  assert.equal(calls.length, 6);
  const changed = read(brief);
  changed.storyBeats[0].durationMs++;
  save(brief, changed);
  assert.match((await prepare(true)).error.message, /plan de pausas/);
  assert.equal(calls.length, 6);
});

function take(tag) {
  const bytes = Buffer.from(tag);
  return {
    result:{cleanContinuousWavBuf:bytes},
    alignment:{verified:true, sourceSha256:sha(bytes),
      words:[{id:'w1', text:'Luna.', startMs:100, endMs:900}],
      segments:[{firstWordId:'w1', lastWordId:'w1'}]},
  };
}

test('si la escucha no está disponible, queda aviso sin aprobación ni otra síntesis', async () => {
  const original = take('original');
  const state = {attempts:0,reports:[]};
  const selected = await voice.reviewCreative({
    ...original, scriptText:'Luna.', state, persist() {},
    audition:async () => { throw new Error('sin servicio'); },
    retry:async () => assert.fail('No hay un defecto localizado'),
  });
  assert.equal(selected.result, original.result);
  assert.equal(selected.alignment.auditions, undefined);
  assert.match(selected.alignment.voiceWarnings[0], /escucha independiente/);
  assert.equal(state.attempts, 0);
});

test('el presupuesto sobrevive a una interrupción y solo se acredita el nuevo máster verificado', async () => {
  const original = take('original'), replacement = take('válida');
  const state = {attempts:0,reports:[]};
  const attempts = [], heard = [];
  let committed = 0;
  const run = {
    ...original, state, scriptText:'Luna.',
    audition:async bytes => {
      const approved = sha(bytes) === replacement.alignment.sourceSha256;
      heard.push(sha(bytes));
      return {sourceSha256:sha(bytes), approved,
        defects:approved ? [] : [{start:.1,end:.7,expected:'Luna',heard:'Lupa'}]};
    },
    retry:async (affected, attempt) => {
      attempts.push({affected,attempt});
      return {...replacement, commit:() => { committed++; }};
    },
  };
  let saved;
  await assert.rejects(voice.reviewCreative({...run, persist:() => {
    saved = structuredClone(state);
    if (saved.attempts === 1) throw new Error('interrupción tras reservar');
  }}), /interrupción/);
  const selected = await voice.reviewCreative({...run, state:saved, persist() {}});
  assert.deepEqual(attempts,[{affected:[0],attempt:2}]);
  assert.equal(committed,1);
  assert.deepEqual(heard, [original.alignment.sourceSha256, replacement.alignment.sourceSha256]);
  assert.equal(selected.alignment.auditions.at(-1).sourceSha256, replacement.alignment.sourceSha256);
  assert.equal(selected.alignment.voiceWarnings, undefined);
});

test('un reemplazo técnicamente inválido no borra la última locución verificada', async () => {
  const original = take('original');
  const state = {attempts:0,reports:[]};
  const selected = await voice.reviewCreative({
    ...original, scriptText:'Luna.', state, persist() {},
    audition:async bytes => ({sourceSha256:sha(bytes), approved:false,
      defects:[{start:.1,end:.7,expected:'Luna',heard:'Lupa'}]}),
    retry:async () => { throw new Error('Sin señal'); },
  });
  assert.equal(state.attempts, 2);
  assert.equal(selected.result, original.result);
  assert.equal(selected.alignment.auditions, undefined);
  assert.equal(selected.alignment.voiceWarnings.length, 2);
  assert.match(selected.alignment.voiceWarnings[1], /Luna.*Lupa/);
});
