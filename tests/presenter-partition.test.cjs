'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'presenter-partition-')));
after(() => fs.rmSync(root,{recursive:true,force:true}));
const studio = path.join(root,'studio-data');
Object.assign(process.env, {
  VOZ_CIRO_DISABLE_DOTENV:'1', FABRICA_PROJECTS_ROOT:root, FABRICA_WORKSPACE_ROOT:root,
  VOZ_CIRO_DATA_DIR:studio, VOZ_CIRO_VOICE_DIR:path.join(root,'voices'),
  FABRICA_WORKFLOW_WORKER:'0', FABRICA_WORKFLOW_REUSE_MEDIA:'0',
});
const core = require('../packages/core/projects.cjs');
const { applyPresenterPlan, reuseProjectVoice } = require('../apps/studio/server.js');
const { presenterPartition } = require('../packages/core/presenter-partition.cjs');

function fixture(id, seconds=60, pauses=[]) {
  const ep = path.join(root,'episodes',id);
  const dir = path.join(root,id);
  const durationMs = Math.round(seconds * 1000) + pauses.reduce((sum, p) => sum + p.endMs - p.startMs, 0);
  const size = durationMs * 48;
  const wave = Buffer.alloc(44 + size);
  wave.write('RIFF'); wave.writeUInt32LE(size + 36, 4); wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16,16); wave.writeUInt16LE(1,20); wave.writeUInt16LE(1,22);
  wave.writeUInt32LE(24000,24); wave.writeUInt32LE(48000,28); wave.writeUInt16LE(2,32);
  wave.writeUInt16LE(16,34); wave.write('data',36); wave.writeUInt32LE(size,40);
  for (let i=44; i<wave.length; i+=2) wave.writeInt16LE((i % 65536) - 32768, i);
  const words = Array.from({length:Math.floor(seconds * 2)},(_,i)=>({
    id:'w'+i, text:'Palabra'+i+(i%20===19?'.':''),
    startMs:500*i+11, endMs:500*i+451,
  }));
  for (const p of pauses) {
    wave.fill(0, 44 + p.startMs * 48, 44 + p.endMs * 48);
    for (const word of words.slice(p.afterWord)) {
      word.startMs += p.endMs - p.startMs;
      word.endMs += p.endMs - p.startMs;
    }
  }
  const sha256 = core.hash(wave);
  const scriptText = words.map(w=>w.text).join(' ');
  const masterWavFileName = 'tts_voz_ciro_1x_fiel_'+id+'.wav';
  const jsonFileName = 'blueprint_voz_ciro_flow_'+id+'.json';
  const clock = {
    ...(pauses.length ? {pauses} : {}),
    source:{durationMs,sha256}, alignment:{sourceSha256:sha256,verified:true},
    words, segments:[{firstWordId:words[0].id,lastWordId:words.at(-1).id}],
  };
  const hook = {id:'opening',role:'hook',firstWordId:'w0',lastWordId:'w5',mode:'full',startMs:0,endMs:2951,
    emotion:'alegre',scale:1,hookCameraPreset:'lean-in'};
  const middle = {id:'inset',role:'inset',firstWordId:'w34',lastWordId:'w44',mode:'bust',side:'left',
    startMs:17011,endMs:22451,scale:0.76};
  const end = {id:'closing',role:'closing',firstWordId:words.at(-10).id,lastWordId:words.at(-1).id,
    mode:'full',startMs:words.at(-10).startMs,endMs:durationMs};
  const plan = {version:1,voiceSha256:sha256,durationMs,appearances:[hook,middle,end]};
  const data = name=>path.join(ep,'data',name);
  core.atomic(path.join(dir,'work/workflow-request.json'),{presenter:true,presenterVersion:1,delivery:'creative'});
  core.atomic(path.join(dir,'00-guion/brief.json'),{presenter:true});
  fs.writeFileSync(path.join(dir,'00-guion/script-draft.md'),scriptText);
  core.atomic(data('voice-clock.json'),clock);
  core.atomic(data('technical.json'),clock);
  core.atomic(data('style-pack/style.json'),{id:'saved',presenterBackdrop:{
    colorHex:'#131415',promptEn:'A matte stage, frozen for this episode.'}});
  core.atomic(data('presenter.json'),plan);
  fs.writeFileSync(data('script.txt'),scriptText);
  fs.mkdirSync(path.join(ep,'source'));
  fs.writeFileSync(path.join(ep,'source/master.wav'),wave);
  fs.writeFileSync(path.join(studio,masterWavFileName),wave);
  core.atomic(path.join(studio,jsonFileName),{escenas:[{escena:1,copy:scriptText,needsFlow:false}]});
  core.atomic(path.join(studio,'projects.json'),[{id,name:id,scriptText,masterWavFileName,jsonFileName}]);
  core.save(id,{id,episodeId:id,revision:id,flow:{scenes:[]},render:{status:'pending'}});
  return {ep,dir,id,clock,scriptText,wave,plan,data};
}

test('La partición selecciona únicamente los intervalos solicitados, conserva el PCM y admite reanudar', () => {
  const {id,plan,scriptText,wave,data} = fixture('selective');
  const before = ['voice-clock.json','technical.json','script.txt'].map(name=>core.fileHash(data(name)));
  assert.deepEqual(core.flowScenes(core.context(id)),[]);
  const result = spawnSync(process.execPath, ['scripts/fabrica.mjs','flow','partition','--project',id],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const selected = JSON.parse(result.stdout);
  const ctx=core.context(id);
  assert.deepEqual(selected.appearances.map(x=>x.scenes),[[1],[3],[5]]);
  assert.equal(selected.appearances[1].scale,0.76);
  assert.equal(selected.inputHash,ctx.inputHash);
  assert.equal(ctx.blueprint.escenas.map(s=>s.copy).join(' '),scriptText);
  assert.deepEqual(ctx.blueprint.escenas.map(s=>s.needsFlow),[true,false,true,false,true]);
  assert.equal(ctx.blueprint.escenas.reduce((n,s)=>n+s.frame_count_24fps,0),60*24);
  const restored = Buffer.concat(ctx.session.sceneWavs.map(s=>fs.readFileSync(core.studioFile(s.fileName)).subarray(44)));
  assert.ok(restored.equals(wave.subarray(44)));
  assert.deepEqual(['voice-clock.json','technical.json','script.txt'].map(name=>core.fileHash(data(name))),before);
  const req=core.prepareFlow(id,{visualFallback:true});
  assert.deepEqual(req.scenes.map(s=>s.scene),[1,3,5]);
  assert.ok(req.scenes.every(s=>s.flowSpec.durationSec>=4&&s.flowSpec.durationSec<=15));
  assert.match(req.scenes[0].promptScaffoldEn,/leans forward/);
  assert.match(req.scenes[1].promptScaffoldEn,/frozen for this episode/);
  assert.equal(req.scenes[1].framingHint,'cutout-bust');
  assert.equal(req.scenes[0].flowSpec.durationSec,4);
  assert.equal(req.scenes[0].flowSpec.characterMention,'@personaje_ciro');
  const reservation = core.reserveFlowVisualAttempt(id,{scene:1,reservation:{reservedAt:'now'}});
  assert.equal(reservation,1);
  fs.writeFileSync(data('direction.md'),'Cambió la puesta en escena, no el diálogo.');
  assert.deepEqual(applyPresenterPlan(id,selected),selected);
  assert.equal(core.prepareFlow(id,{visualFallback:true}).scenes[0].visualAttempt.outcome,'uncertain');
  const alt=structuredClone(selected);
  alt.appearances[1].requestedMode='bust';
  alt.appearances[1].mode='circle';
  assert.equal(applyPresenterPlan(id,alt).inputHash,selected.inputHash,'fallback local no cambia la toma de Flow');
  core.atomic(data('presenter.json'),alt);
  const view=core.status(id).episodeOverview;
  assert.equal(view.presenterAppearances[1].requestedMode,'bust');
  assert.equal(view.presenterAppearances[1].mode,'circle');
  const sceneFile=core.studioFile(ctx.session.sceneWavs[2].fileName);
  fs.writeFileSync(sceneFile,'dañado');
  assert.equal(applyPresenterPlan(id,plan).inputHash,ctx.inputHash);
  assert.equal(core.fileHash(sceneFile),ctx.session.sceneWavs[2].sha256);
});

test('Las reservas iniciales, interiores y finales pueden superar 15 s sin enviar silencios a Flow', () => {
  const pauses = [
    {id:'lead',afterWord:0,startMs:0,endMs:16000},
    {id:'demo',afterWord:6,startMs:19000,endMs:41000},
    {id:'tail',afterWord:120,startMs:98000,endMs:116000},
  ];
  const {id,plan,wave,scriptText}=fixture('pauses',60,pauses);
  Object.assign(plan.appearances[0],{startMs:16000,endMs:18951});
  Object.assign(plan.appearances[1],{firstWordId:'w6',lastWordId:'w11',startMs:41011,endMs:43951});
  plan.appearances[2].endMs=98000;
  const result=applyPresenterPlan(id,plan);
  const ctx=core.context(id);
  const scenes=ctx.blueprint.escenas;
  assert.deepEqual(result.appearances.map(a=>a.scenes),[[2],[4],[6]]);
  assert.deepEqual(scenes.map(s=>s.frame_count_24fps),[16,3,22,3,49,5,18].map(n=>n*24));
  assert.equal(scenes.map(s=>s.copy).filter(Boolean).join(' '),scriptText);
  assert.deepEqual(core.prepareFlow(id,{visualFallback:true,dryRun:true}).scenes.map(s=>s.scene),[2,4,6]);
  const restored=Buffer.concat(ctx.session.sceneWavs.map(s=>fs.readFileSync(core.studioFile(s.fileName)).subarray(44)));
  assert.ok(restored.equals(wave.subarray(44)));
  assert.deepEqual(applyPresenterPlan(id,result),result);
  plan.appearances[0].lastWordId='w6';
  assert.throws(()=>applyPresenterPlan(id,plan),/cruza una pausa/);
  assert.equal(core.context(id).inputHash,ctx.inputHash);
});

test('La actuación y su alternativa conservan las palabras y solo invalidan la toma dirigida', () => {
  const {id,plan,clock}=fixture('acting');
  const first = plan.appearances[0];
  first.direction={acting:'Lean in and ask with curiosity.',alternative:'Challenge the viewer with a raised eyebrow.'};
  first.handoff='Se abre la puerta.';
  const take=applyPresenterPlan(id,plan);
  const req=core.prepareFlow(id,{visualFallback:true});
  const scene=req.scenes[0];
  assert.equal(scene.copy,clock.words.slice(0,6).map(w=>w.text).join(' '));
  assert.equal(scene.direction.spokenSec,2.94);
  assert.ok(scene.promptScaffoldEn.includes(scene.copy));
  assert.ok(scene.promptScaffoldEn.includes(first.direction.acting));
  assert.ok(!scene.promptScaffoldEn.includes(first.handoff));
  assert.doesNotMatch(scene.promptScaffoldEn,/frame 0|zero silent|raised eyebrow/);
  const alt=core.buildFlowPromptScaffoldEn(scene,null,0,5,{retryReason:'alternate_performance'});
  assert.ok(alt.includes(first.direction.alternative) && alt.includes(scene.copy));
  assert.ok(!alt.includes(first.direction.acting));
  const retry=core.buildFlowPromptScaffoldEn(scene,null,0,5,{retryReason:'no_lip_motion'});
  assert.match(retry,/last syllable/);
  first.handoff='Otra transición';
  assert.equal(applyPresenterPlan(id,plan).inputHash,take.inputHash);
  first.direction.acting='Ask with a quieter voice.';
  assert.notEqual(applyPresenterPlan(id,plan).inputHash,take.inputHash);
  const again=core.flowScenes(core.context(id));
  assert.notEqual(again[0].sceneContentHash,scene.sceneContentHash);
  assert.equal(again[1].sceneContentHash,req.scenes[1].sceneContentHash);
});

test('Los planos completos reservan sitio para el gesto y la gráfica local sin alterar miniaturas ni reanudaciones', () => {
  const {id,plan}=fixture('full-action');
  const [hook, inset, closing]=plan.appearances;
  hook.direction={acting:'Sweep one hand toward the open left side.',alternative:'Open both palms with curiosity.'};
  inset.direction={acting:'Raise an eyebrow.'};
  closing.direction={acting:'Bring fingertips together and hold eye contact.'};
  hook.handoff='La onda nace a la izquierda.';
  applyPresenterPlan(id,plan);
  const original=core.flowScenes(core.context(id));
  assert.equal(original[0].framingHint,'waist-up');
  assert.match(original[0].promptScaffoldEn,/One continuous vertical shot\. Keep his face and lips clearly visible\./);
  assert.ok(original[0].promptScaffoldEn.includes('frozen for this episode'));

  plan.fullArt=true;
  const selected=applyPresenterPlan(id,plan);
  assert.equal(selected.fullArt,true);
  const {scenes,background}=core.prepareFlow(id,{visualFallback:true,dryRun:true});
  for(const i of [0,2]){
    const scene=scenes[i], prompt=scene.promptScaffoldEn;
    assert.equal(scene.framingHint,'full-action');
    assert.notEqual(scene.sceneContentHash,original[i].sceneContentHash);
    assert.equal(scene.hookCameraPreset,undefined);
    assert.ok(prompt.includes(plan.appearances[i].direction.acting));
    assert.ok(prompt.includes(original[i].copy));
    assert.match(prompt,/forearms and hands/);
    assert.match(prompt,/first stressed words/);
    assert.match(prompt,/negative space/);
    assert.match(prompt,/#131415/);
    assert.doesNotMatch(prompt,/frozen for this episode|leans forward|frame 0|La onda/);
    const retry=core.buildFlowPromptScaffoldEn(scene,null,scene.scene-1,5,{backdrop:background,retryReason:'alternate_performance'});
    assert.ok(retry.includes(core.resolveFlowVisualBlockEn(scene)));
    assert.ok(retry.includes(scene.direction.alternative||scene.direction.acting));
  }
  assert.equal(scenes[1].sceneContentHash,original[1].sceneContentHash);
  assert.equal(scenes[1].promptScaffoldEn,original[1].promptScaffoldEn);
  assert.equal(applyPresenterPlan(id,selected).inputHash,selected.inputHash);
  inset.mode='circle';
  delete hook.direction;
  applyPresenterPlan(id,plan);
  const [fallback,circle]=core.flowScenes(core.context(id));
  assert.match(fallback.promptScaffoldEn,/forearms and hands/);
  assert.equal(fallback.copy,original[0].copy);
  assert.match(circle.promptScaffoldEn,/small portrait/);
  assert.doesNotMatch(circle.promptScaffoldEn,/forearms and hands/);
});

test('Sin acceso a Chrome no se codifica una pista vacía de tres minutos', () => {
  const {id,plan,data}=fixture('offline',180);
  core.atomic(data('presenter.json'),applyPresenterPlan(id,plan));
  const run=spawnSync(process.execPath,['scripts/fabrica.mjs','flow','run','--project',id,'--visual-fallback','--montage'],{
    encoding:'utf8',timeout:10000,env:{...process.env,STUDIO_CHROME:path.join(root,'no-chrome'),
      FABRICA_FLOW_RUNTIME_DIR:path.join(root,'isolated-runtime')},
  });
  assert.equal(run.status,0,run.stderr);
  const result=JSON.parse(run.stdout);
  assert.equal(result.flowBlocker.code,'FLOW_CHROME_MISSING');
  assert.equal(result.montage.skipped,true);
  assert.equal(result.montage.fileName,null);
  assert.deepEqual(result.montage.missingVideoScenes,[1,3,5]);
  assert.ok(!core.context(id).session.finalVideo);
});

test('Solo el reintento explícito reactiva tomas ausentes con la misma partición y conserva los intentos', () => {
  const {id,plan,data,dir}=fixture('selective-retry');
  const selected=applyPresenterPlan(id,plan);
  core.atomic(data('presenter.json'),selected);
  const request=core.prepareFlow(id,{visualFallback:true});
  const ctx=core.context(id);
  const file=path.join(dir,'02-flow','opening.bin');
  fs.writeFileSync(file,'valid opening fixture');
  ctx.manifest.flow.scenes.push({scene:1,file:core.relative(file),sha256:core.fileHash(file),
    status:'ready',revision:ctx.revision,inputHash:ctx.inputHash});
  core.save(id,ctx.manifest);
  const blocker={code:'FLOW_CHARACTER_NOT_BOUND',reason:'Cambio de interfaz'};
  core.acceptFlowVisualFallback(id,{blocker,scenes:[{scene:3,...blocker},{scene:5,code:'FLOW_TILE_POLICY_REJECTED'}]});
  const requestFile=core.resolveFile(core.context(id).manifest.flow.visualPlan.request);
  const stored=JSON.parse(fs.readFileSync(requestFile,'utf8'));
  const scene=stored.scenes.find(s=>s.scene===3);
  const current=scene.promptScaffoldEn;
  scene.promptScaffoldEn=current.replace(/^(@personaje_ciro) \[Escena (\d+)\/(\d+)\] ([\s\S]*)$/, '$1 $4\n\n[Scene $2 of $3]');
  assert.notEqual(scene.promptScaffoldEn,current);
  core.atomic(requestFile,stored);
  const retryRequest=()=>core.prepareFlow(id,{visualFallback:true,retryPresenter:true,dryRun:true});
  assert.equal(retryRequest().scenes.find(s=>s.scene===3).promptScaffoldEn,current);
  core.atomic(requestFile,{...stored,scenes:stored.scenes.map(s=>s===scene?
    {...s,promptScaffoldEn:s.promptScaffoldEn.replace('@personaje_ciro ', '@personaje_ciro changed ')}:s)});
  assert.throws(retryRequest,/Cambió el diálogo/);
  core.atomic(requestFile,stored);
  const dry=(...options)=>{
    const result=spawnSync(process.execPath,['scripts/fabrica.mjs','flow','run','--project',id,
      '--visual-fallback','--montage','--dry-run',...options],{encoding:'utf8',timeout:10000});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(dry().targetScenes,[]);
  assert.deepEqual(dry('--retry-presenter').targetScenes.map(s=>s.scene),[3]);
  assert.deepEqual(core.context(id).manifest.flow.visualPlan.blocker,blocker,'el inventario no altera el corte anterior');
  const scope={revision:request.revision,inputHash:request.inputHash,storySha256:request.flowStorySha256,
    scene:3,reservation:{reservedAt:'2026-12-13T02:00:00.000Z'}};
  assert.equal(core.reserveFlowVisualAttempt(id,scope),0);
  const retry={...scope,retryPresenter:true};
  assert.equal(core.reserveFlowVisualAttempt(id,{...retry,scene:1}),0,'se conserva la apertura disponible');
  assert.equal(core.reserveFlowVisualAttempt(id,{...retry,scene:5}),0,'un rechazo por política sigue bloqueado');
  assert.equal(core.reserveFlowVisualAttempt(id,retry),1);
  assert.equal(core.reserveFlowVisualAttempt(id,retry),0,'nunca duplica un envío incierto');
  core.noteFlowVisualAttempt(id,{...retry,attempt:1,details:{disposition:'rejected'}});
  core.finishFlowVisualAttempt(id,{...retry,attempt:1,outcome:'settled',code:'FLOW_TILE_REJECTED'});
  assert.equal(core.reserveFlowVisualAttempt(id,retry),2);
  core.finishFlowVisualAttempt(id,{...retry,attempt:2,outcome:'settled',code:'FLOW_TILE_REJECTED'});
  assert.equal(core.reserveFlowVisualAttempt(id,retry),0);
  assert.deepEqual(dry('--retry-presenter').targetScenes,[]);
  assert.equal(core.prepareFlow(id,{visualFallback:true,dryRun:true}).scenes[1].visualAttempt.submissions.length,2);
  selected.appearances.forEach((a,index)=>{a.status=index===0?'ready':'substituted';});
  core.atomic(data('presenter.json'),selected);
  const unmodified=core.fileHash(data('presenter.json'));
  const result=spawnSync(process.execPath,['scripts/fabrica.mjs','flow','run','--project',id,
    '--visual-fallback','--montage','--retry-presenter'],{encoding:'utf8',timeout:10000,env:{
      ...process.env,STUDIO_CHROME:path.join(root,'no-chrome'),FABRICA_FLOW_RUNTIME_DIR:path.join(root,'offline-retry'),
    }});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).montage.skipped,true);
  assert.equal(core.fileHash(data('presenter.json')),unmodified);
  core.atomic(data('presenter.json'),{...selected,partitionSha256:'changed'});
  assert.throws(()=>core.prepareFlow(id,{visualFallback:true,retryPresenter:true}),/plan original/);
  core.atomic(data('presenter.json'),selected);
  core.atomic(path.join(dir,'work/workflow-request.json'),{presenter:true,presenterVersion:1,delivery:'publication'});
  assert.throws(()=>core.prepareFlow(id,{visualFallback:true,retryPresenter:true}),/plan original/);
});

test('Las intervenciones largas se subdividen entre palabras, sin deriva ni duplicados a 180 s', () => {
  const {id,plan,clock,scriptText}=fixture('long',180);
  plan.appearances[1].lastWordId='w155';
  plan.appearances[1].endMs=clock.words[155].endMs;
  const selected=applyPresenterPlan(id,plan);
  const scenes=core.context(id).blueprint.escenas;
  assert.ok(selected.appearances[1].scenes.length>=5);
  assert.equal(scenes.map(s=>s.copy).join(' '),scriptText);
  assert.ok(scenes.filter(s=>s.needsFlow).every(s=>s.frame_count_24fps<=15*24&&s.flow_duracion_seg<=15));
  assert.equal(scenes.reduce((n,s)=>n+s.duracion_ms,0),180000);
  assert.equal(scenes.reduce((n,s)=>n+s.frame_count_24fps,0),180*24);
});

test('Al retirar una miniatura se conserva el cierre disponible y nunca se duplica un clic sin confirmar', () => {
  const {id,plan,dir}=fixture('reorder');
  const initial=applyPresenterPlan(id,plan);
  core.prepareFlow(id,{visualFallback:true});
  assert.equal(core.reserveFlowVisualAttempt(id,{scene:1,reservation:{reservedAt:'now'}}),1);
  const prior=core.context(id);
  const sceneContentHash=prior.blueprint.escenas.at(-1).sceneContentHash;
  const stub=path.join(dir,'02-flow/closing.bin');
  fs.writeFileSync(stub,'take signature for this fixture');
  const file=core.relative(stub);
  prior.manifest.flow.scenes.push({scene:5,sceneContentHash,status:'ready',inputHash:prior.inputHash,
    revision:prior.revision,file,sha256:core.fileHash(stub)});
  core.save(id,prior.manifest);
  plan.appearances.splice(1,1);
  const revised=applyPresenterPlan(id,plan);
  assert.notEqual(revised.inputHash,initial.inputHash);
  assert.deepEqual(revised.appearances.map(a=>a.scenes),[[1],[3]]);
  const {scenes:[opening,closing]}=core.prepareFlow(id,{visualFallback:true});
  assert.equal(closing.status,'ready');
  assert.equal(closing.file,file);
  assert.equal(opening.visualAttempt.outcome,'uncertain');
  assert.equal(core.reserveFlowVisualAttempt(id,{scene:1,reservation:{reservedAt:'later'}}),0);
  fs.writeFileSync(stub,'unexpected replacement');
  assert.equal(core.prepareFlow(id,{visualFallback:true}).scenes.at(-1).status,'stale');
});

test('El reloj corregido rige los cortes y una huella cambiada bloquea la preparación', () => {
  const {id,plan,data,clock}=fixture('corrected');
  const aligned=structuredClone(clock.words);
  aligned[5].endMs-=310;
  aligned[6].startMs-=270;
  const proof={words:aligned,sourceSha256:plan.voiceSha256,clockSha256:core.fileHash(data('voice-clock.json')),verified:true};
  core.atomic(data('alignment.json'),proof);
  const result=applyPresenterPlan(id,plan);
  assert.equal(result.appearances[0].endMs, Math.floor(65*1000/24));
  core.atomic(data('alignment.json'),{...proof,clockSha256:'wrong'});
  assert.throws(()=>core.prepareFlow(id,{visualFallback:true}),/perfil/);
  assert.throws(()=>applyPresenterPlan(id,plan),/alineación/);
});

test('Ciro puede actuar solo en medio y cambiar de posición sin regenerar su toma', () => {
  const {id,plan}=fixture('directed-placement');
  plan.fullArt=true;
  const middle = plan.appearances[1];
  plan.appearances=[middle];
  middle.mode='full';
  middle.path=[{atMs:17011,x:-100,y:200,scale:1.8},{atMs:21000,x:1090,y:115,scale:.2}];
  const selected=applyPresenterPlan(id,plan);
  assert.deepEqual(selected.appearances[0].scenes,[2]);
  assert.deepEqual(selected.appearances[0].path,middle.path);
  assert.deepEqual(core.flowScenes(core.context(id)).map(s=>s.scene),[2]);
  middle.path[0].x=907;
  assert.equal(applyPresenterPlan(id,plan).partitionSha256,selected.partitionSha256);
  for (const [role,mode] of [['hook','circle'],['closing','bust']]) {
    Object.assign(middle,{role, mode});
    const [row]=applyPresenterPlan(id,plan).appearances;
    assert.equal(row.mode,mode);
    assert.equal(row.role,role);
  }
  middle.path[0].scale=0;
  assert.throws(()=>applyPresenterPlan(id,plan),/Intervención/);
});

test('Una sola frase puede compartir el diálogo de apertura y cierre sin otra generación', () => {
  const clock={source:{sha256:'source',durationMs:1451},words:[{id:'w0',text:'¡Hola!',startMs:15,endMs:1330}]};
  const full={mode:'full',firstWordId:'w0',lastWordId:'w0'};
  const plan={version:1,durationMs:1451,voiceSha256:'source',appearances:[
    {...full,id:'a',role:'hook',startMs:0,endMs:701},
    {...full,id:'b',role:'closing',startMs:701,endMs:1451},
  ]};
  const selection=presenterPartition({plan,clock,script:'¡Hola!',normalizeEmotion:()=> 'normal'});
  assert.equal(selection.scenes.length,1);
  assert.equal(selection.scenes[0].flow_duracion_seg,4);
  assert.deepEqual(selection.appearances.map(s=>s.scenes),[[1],[1]]);
});

test('Una solicitud sin Flow o un episodio antiguo no se convierten en producciones selectivas', () => {
  const {id,dir,plan}=fixture('excluded');
  const initial=core.context(id).inputHash;
  for (const request of [{presenter:false},{presenter:true}]) {
    core.atomic(path.join(dir,'work/workflow-request.json'),request);
    assert.throws(()=>applyPresenterPlan(id,plan),/excluye al presentador|dirección selectiva/);
    assert.equal(core.context(id).inputHash,initial);
    assert.deepEqual(core.flowScenes(core.context(id)),[]);
  }
});

test('Un conector más breve que un fotograma conserva su voz y su texto sin crear un hueco', () => {
  const clock={source:{sha256:'source',durationMs:7000},words:[
    {id:'a',text:'Abre',startMs:10,endMs:3992},
    {id:'b',text:'y',startMs:3995,endMs:4005},
    {id:'c',text:'cierra.',startMs:4008,endMs:6900},
  ]};
  const plan={version:1,durationMs:7000,voiceSha256:'source',appearances:[
    {id:'a',mode:'full',role:'hook',firstWordId:'a',lastWordId:'a',startMs:0,endMs:3992},
    {id:'c',mode:'full',role:'closing',firstWordId:'c',lastWordId:'c',startMs:4008,endMs:7000},
  ]};
  const result=presenterPartition({plan,clock,script:'Abre y cierra.',normalizeEmotion:()=> 'normal'});
  assert.deepEqual(result.scenes.map(s=>s.copy),['Abre','y cierra.']);
  assert.deepEqual(result.scenes.map(s=>s.frame_count_24fps),[96,72]);
});

test('El corte compartido entre dos tomas cae en el mismo fotograma a 24 y a 30 fps', () => {
  const clock={source:{sha256:'source',durationMs:7000},words:[
    {id:'a',text:'Abre.',startMs:10,endMs:4160},
    {id:'b',text:'Cierra.',startMs:4160,endMs:6980},
  ]};
  const plan={version:1,durationMs:7000,voiceSha256:'source',appearances:[
    {id:'a',mode:'full',role:'hook',firstWordId:'a',lastWordId:'a',startMs:0,endMs:4160},
    {id:'b',mode:'full',role:'closing',firstWordId:'b',lastWordId:'b',startMs:4160,endMs:7000},
  ]};
  const {appearances}=presenterPartition({plan,clock,script:'Abre. Cierra.',normalizeEmotion:()=> 'normal'});
  for (const fps of [24,30]) {
    const frame=ms=>Math.ceil(ms*fps/1000);
    assert.equal(frame(appearances[0].endMs),frame(appearances[1].startMs));
  }
});

test('La voz reutilizada sin planos y con un bloque de 60 s conserva el origen y admite nuevas apariciones', t=>{
  const {id,ep,plan,scriptText,wave}=fixture('origin');
  const target='later';
  core.atomic(path.join(root,target,'work/workflow-request.json'),{presenter:true,presenterVersion:1,delivery:'creative'});
  core.atomic(path.join(root,target,'00-guion/brief.json'),{presenter:true});
  fs.writeFileSync(path.join(root,target,'00-guion/script-draft.md'),scriptText);
  core.atomic(path.join(studio,'projects.json'),[{id:target,name:target}]);
  const files=['data/voice-clock.json','data/technical.json','data/script.txt','source/master.wav'];
  const hashes=Object.fromEntries(files.map(file=>[file,core.fileHash(path.join(ep,file))]));
  t.mock.method(core.stageAudits,'assertStageAuditGate',()=>({applicable:true}));
  const receipt=reuseProjectVoice(target,id,hashes);
  assert.notEqual(receipt.episodeId,id);
  assert.deepEqual(core.flowScenes(core.context(target)),[]);
  const result=applyPresenterPlan(target,plan);
  assert.deepEqual(result.appearances.map(a=>a.scenes),[[1],[3],[5]]);
  assert.ok(fs.readFileSync(core.studioFile(core.context(target).project.masterWavFileName)).equals(wave));
  for(const file of files)assert.equal(core.fileHash(path.join(ep,file)),hashes[file]);
});
