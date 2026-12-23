'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'..');
const coreFile=path.join(root,'packages/core/projects.cjs');
const baseCfg=require('../packages/core/config.cjs');
const exampleSource=()=>Buffer.from('audio de prueba');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function load(file,overrides){const module={exports:{}};const req=createRequire(file);vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,exports:module.exports,require:id=>Object.hasOwn(overrides,id)?overrides[id]:req(id),process,Buffer,console,URL,setTimeout,clearTimeout},{filename:file});return module.exports;}
function fixture(t,{external=false}={}){
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fabrica-core-')));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
 const cfg={...baseCfg,root:temp,projectsRoot:path.join(temp,'projects'),studioData:path.join(temp,'projects/studio-data'),episodesRoot:path.join(temp,'projects/episodes'),deliveryDir:path.join(temp,'delivery')};
 const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value,null,2)+'\n');};
 let spawnHook;const spawn=(binary,args,options)=>{const child=new EventEmitter();child.pid=999999999;child.unref=()=>{};child.stdout=new EventEmitter();child.stderr=new EventEmitter();if(spawnHook)setImmediate(()=>spawnHook({binary,args,options,child}));return child;};
 const childProcess={...require('node:child_process'),spawn};
 const core=load(coreFile,{'./config.cjs':cfg,'node:child_process':childProcess});
 const project={id:'fixture_1',name:'Fixture',scriptText:'Texto original',voiceId:'voice-fixture',masterWavFileName:external?'':'tts_voz_ciro_1x_fiel_rev1.wav',jsonFileName:external?'':'blueprint.json'};
 if(!external)project.calibration={status:'ready',fingerprint:sha(JSON.stringify([project.scriptText,project.voiceId]))};
 write(path.join(cfg.studioData,'projects.json'),[project]);
 const blueprint={escenas:[{escena:1,copy:'Texto original',duracion_seg:4,voice_id:'voice-fixture'}]};
 const session={revision:'rev1',masterWavFileName:project.masterWavFileName,sceneRevisions:{1:'audio1'},takesByScene:{1:[{takeId:'take1',audioRevision:'audio1',origVideoFileName:'original.mp4'}]},selectedTakeByScene:{1:'take1'},finalVideo:{fileName:'base.mp4',scenesIncluded:[1]}};
 if(!external){write(path.join(cfg.studioData,project.masterWavFileName),exampleSource());write(path.join(cfg.studioData,'blueprint.json'),blueprint);write(path.join(cfg.studioData,'original.mp4'),'fixture clip bytes, no media approval');write(path.join(cfg.studioData,'base.mp4'),exampleSource());session.finalVideo.fingerprint=core.sessionFingerprint({session,blueprint});write(path.join(cfg.studioData,'session_meta_rev1.json'),session);}
 const episodeId='fixture-episode', directory=path.join(cfg.episodesRoot,episodeId);
 const technical={},editorial={};
 fs.mkdirSync(path.join(directory,'data'),{recursive:true});
 const ctx=core.context(project.id);
 core.save(project.id,{...ctx.manifest,episodeId});
 return{temp,cfg,core,project,blueprint,session,technical,editorial,episodeId,directory,write,setSpawn:fn=>spawnHook=fn,updateProject:()=>write(path.join(cfg.studioData,'projects.json'),[project]),updateSession:()=>write(path.join(cfg.studioData,'session_meta_rev1.json'),session)};
}
function snapshot(dir){const out={};for(const f of fs.readdirSync(dir,{recursive:true})){const file=path.join(dir,f),stat=fs.statSync(file);if(stat.isFile())out[f]=[stat.mtimeMs,sha(fs.readFileSync(file))];}return out;}
test('El visor distingue los dictámenes nativos de las revisiones anteriores y oculta las caducadas',t=>{
 const f=fixture(t),id=f.project.id;
 const source=path.join(f.directory,'data/style.json');
 const report=path.join(f.directory,'output/render.json');
 const render={status:'ready',inputs:'proof',sha256:'candidate'};
 f.write(source,{name:'Tinta'});
 f.core.save(id,{...f.core.context(id).manifest,render});
 const saveReview=note=>f.write(report,{...render,lufs:-15,truePeakDbtp:-2,
   sources:{'data/style.json':f.core.fileHash(source)},reviews:[note]});
 const view=()=>f.core.status(id).episodeOverview;
 saveReview({audio:true,videoNative:false});
 assert.match(view().review,/anterior/);
 assert.equal(view().videoReview,null);
 saveReview({audio:true,videoNative:true,observations:'En fase',videoReads:[
   {start:0,end:8,fps:1.5,frames:12,audio:true,sha256:'private-hash'},
   {start:4,end:4.2,fps:30,frames:6,audio:false}]});
 assert.match(view().review,/Video Understanding · 2 consultas · 1.5 \/ 30 fps/);
 assert.equal(view().videoReview.observations,'En fase');
 assert.equal(view().videoReview.reads[1].fps,30);
 assert.ok(!JSON.stringify(view().videoReview).includes('private-hash'));
 const cut={start:0,end:1,fps:5,frames:5,audio:true,sha256:'private-hash'};
 saveReview({audio:true,videoNative:true,version:3,videoReads:[cut],
   blind:{videoReads:[cut],passages:[{meaning:'Falta stock'}],
    visual:{videoReads:[{...cut,audio:false}],passages:[{action:'Abre la caja',consequence:'Está vacía'}]}},
   storyChecks:[{at:0.4,evidence:'Caja sin piezas',sound:'Resuena el fondo'}]});
 const checked=view().videoReview;
 assert.deepEqual(Array.from(checked.reads,r=>r.stage),['Sin sonido','Con audio','Crítica']);
 assert.equal(checked.story[0].action,'Abre la caja');
 assert.equal(checked.story[0].meaning,'Falta stock');
 assert.ok(!JSON.stringify(checked).includes('private-hash'));
 f.write(source,{name:'Otro'});
 assert.equal(view().videoReview,null);
});
test('a stale lock release cannot remove a replacement operation lock',t=>{
 const f=fixture(t),release=f.core.lock(f.project.id,'first'),file=path.join(f.core.projectDir(f.project.id),'.operation.lock');f.write(file,{pid:process.pid,token:'replacement'});release();assert.equal(fs.existsSync(file),true);
});
test('Flow registration rejects fake media and restores a missing registered copy idempotently',t=>{
 const f=fixture(t);f.core.prepareFlow(f.project.id);const invalid=path.join(f.temp,'fake.mp4');f.write(invalid,'not a video');assert.throws(()=>f.core.registerFlow(f.project.id,{scene:1,file:invalid}));assert.equal(f.core.context(f.project.id).manifest.flow.scenes.length,0);
 const studioRequire=createRequire(path.join(baseCfg.studioRoot,'package.json')),ffmpeg=studioRequire('ffmpeg-static'),clip=path.join(f.temp,'clip.mp4');execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','color=c=blue:s=64x96:r=24:d=0.25','-c:v','libx264','-pix_fmt','yuv420p',clip],{env:{...process.env,DYLD_LIBRARY_PATH:path.dirname(ffmpeg)},stdio:['ignore','pipe','pipe']});
 fs.copyFileSync(clip,path.join(f.cfg.studioData,'original.mp4'));
 const record=f.core.registerFlow(f.project.id,{scene:1,file:clip});assert.equal(record.file,f.core.relative(path.join(f.cfg.studioData,'original.mp4')));const updated=f.core.registerFlow(f.project.id,{scene:1,file:clip,remoteUrl:'https://example.test/flow/result'});assert.equal(updated.file,record.file);assert.equal(f.core.context(f.project.id).manifest.flow.scenes.length,1);assert.equal(record.validation.dialogue,'not_checked');assert.equal(record.remoteUrl,null);fs.unlinkSync(f.core.resolveFile(record.file));f.core.registerFlow(f.project.id,{scene:1,file:clip});assert.equal(f.core.status(f.project.id).flow.status,'ready');
 f.project.scriptText='changed';f.updateProject();assert.throws(()=>f.core.registerFlow(f.project.id,{scene:1,file:clip}),/voz vigente|revisión vigente/);
});
test('prepareFlow emits canonical promptScaffoldEn and bookend sharedScenario flowSpec', t => {
 const f = fixture(t);
 f.blueprint.escenario_primera_y_ultima_escena = {
  modo: 'ingrediente_compartido',
  aplica_a_escenas: [1, 3],
  prompt_imagen_base_en: 'Minimalist obsidian newsroom studio with warm tungsten rim light.',
 };
 f.blueprint.uniones = [
  {entre_escenas: [1, 2], continuidad_en: 'Keep shoulders angled slightly forward as the thought continues.'},
  {entre_escenas: [2, 3], continuidad_en: 'Hold steady eye contact leading into the final verdict.'},
 ];
 f.blueprint.escenas = [
  {escena: 1, copy: 'Primera idea clave del episodio.', duracion_seg: 5, emocion_principal: 'intriga', palabras_enfasis: ['clave'], tiempos_voz_seg: {inicio_voz: 0.08, fin_voz: 4.55}},
  {escena: 2, copy: 'Desarrollo analítico intermedio sin escenario compartido.', duracion_seg: 6, emocion_principal: 'serio', tiempos_voz_seg: {inicio_voz: 0.1, fin_voz: 5.5}},
  {escena: 3, copy: 'Cierre contundente para recordar.', duracion_seg: 4, emocion_principal: 'determinado', tiempos_voz_seg: {inicio_voz: 0.05, fin_voz: 3.6}},
 ];
 f.session.finalVideo.fingerprint = f.core.sessionFingerprint({session: f.session, blueprint: f.blueprint});
 f.write(path.join(f.cfg.studioData, 'blueprint.json'), f.blueprint);
 f.updateSession();

 const defaultBackdrop = f.core.resolveFlowBackdropForStyle();
 assert.equal(defaultBackdrop.styleId, f.core.visualStyles.getDefaultStyleId(f.cfg));
 const lupaBackdrop = f.core.resolveFlowBackdropForStyle('lupa');
 assert.equal(lupaBackdrop.mode, 'dark-lupa-matte');
 assert.equal(lupaBackdrop.colorHex, '#0B0D12');
 assert.ok(lupaBackdrop.promptEn.includes(lupaBackdrop.colorHex));
 const obsidianBackdrop = f.core.resolveFlowBackdropForStyle('obsidian-fable');
 assert.equal(obsidianBackdrop.mode, 'dark-obsidian-matte');
 assert.equal(obsidianBackdrop.colorHex, '#08090C');
 const dadaBackdrop = f.core.resolveFlowBackdropForStyle('dada');
 assert.equal(dadaBackdrop.mode, 'dark-matte-warm');
 assert.equal(dadaBackdrop.colorHex, '#1A1512');
 assert.equal(dadaBackdrop.promptEn, f.core.FLOW_FIXED_BACKDROP_BLOCK_EN);

 const req = f.core.prepareFlow(f.project.id);
 assert.equal(req.scenes.length, 3);
 assert.equal(req.sharedScenario, null);
 assert.equal(req.background.mode, defaultBackdrop.mode);
 assert.equal(req.background.colorHex, defaultBackdrop.colorHex);
 assert.equal(req.scenes[0].flowSpec.usesSharedScenario, false);
 assert.equal(req.scenes[1].flowSpec.usesSharedScenario, false);
 assert.equal(req.scenes[2].flowSpec.usesSharedScenario, false);
 assert.equal(req.scenes[0].flowSpec.backgroundMode, defaultBackdrop.mode);
 assert.equal(req.scenes[0].flowSpec.backgroundColor, defaultBackdrop.colorHex);
 assert.equal(req.scenes[0].flowSpec.model, 'Omni 1.2 Flash');
 assert.equal(req.scenes[0].flowSpec.mode, 'ingredients');

 const p1 = req.scenes[0].promptScaffoldEn;
 assert.ok(p1.startsWith('@personaje_ciro [Escena 01/03] looks directly into the camera and speaks these exact words verbatim in natural Latin American Spanish: "Primera idea clave del episodio."'));
 assert.ok(p1.includes(f.core.FLOW_FIXED_VISUAL_BLOCK_EN));
 assert.ok(p1.includes('medium waist-up shot'));
 assert.ok(p1.includes('upper arms, elbows, forearms, and naturally gesturing hands well inside the center frame'));
 assert.ok(p1.includes('Visual: '));
 assert.ok(p1.includes(defaultBackdrop.promptEn));
 assert.ok(p1.includes(defaultBackdrop.colorHex));
 assert.equal(/\bneon\b/i.test(p1), false, 'Prompt must avoid "neon" keyword that triggers physical ring lights/tubes');
 assert.equal(f.core.sanitizeFlowSetHintText, undefined);
 assert.equal(/warm clear baritone|steady 1\.0x cadence|exact lip-sync|without skipping|without repeating/i.test(p1), false, 'Prompt v2 must strip timbre, negative constraints, and meta-instruction noise');
 assert.ok(p1.includes('After the last word, stays silent looking calmly at the camera.'));
 assert.ok(p1.includes('Exit continuity: Keep shoulders angled slightly forward'));
 assert.ok(p1.includes('Subtle vocal and gesture emphasis on: clave.'));
 assert.ok(p1.includes('Clean voice only in a quiet studio room.'));
 assert.equal(/close-up|neither|No subtitles|if a set ingredient image is attached|Minimalist obsidian/i.test(p1), false);
 assert.equal(p1.split('[Escena ').length, 2);
 assert.ok(p1.indexOf('"Primera idea clave del episodio."') < p1.indexOf('Visual: '), 'Dialogue must appear right after @personaje_ciro, before Visual block');
 assert.equal(/cyan rim lighting/i.test(p1), false, 'Prompt must avoid cyan rim lighting that spills cyan onto skin/arms');

 // Path A v2 positive prompts: internal_omission & stutter_or_repetition use 100% positive phrasing (never word-by-word or negative "without"), quote dialogue cleanly, and expand standalone IA -> i a
 const retryOmit = f.core.buildFlowPromptScaffoldEn(
  {escena: 1, duracion_seg: 9.25, flow_duracion_seg: 11, copy: 'Una IA puede ayudar mucho.'},
  null,
  0,
  3,
  {retryReason: 'internal_omission', omittedWords: ['puede', 'ayudar'], flowDurationSec: 11},
 );
 assert.match(retryOmit, /articulating every word completely/i);
 assert.equal(/word-by-word|without skipping/i.test(retryOmit), false, 'internal_omission retry must be 100% positive and never use word-by-word');
 assert.ok(retryOmit.startsWith('@personaje_ciro [Escena 01/03] looks directly into the camera and speaks every single one of these exact words verbatim in exact order in natural Latin American Spanish: "Una i a puede ayudar mucho."'));
 assert.ok(retryOmit.includes('Articulate clearly: "puede ayudar".'), 'internal_omission retry must surface exact omitted span in positive phrasing');

 // Architecture guard: Spanish stage-direction prose inside palabras_enfasis / Actuación Ciro must NEVER leak into Delivery, while real spoken keywords pass cleanly
 const proseFilteredPrompt = f.core.buildFlowPromptScaffoldEn(
  {
   escena: 1,
   duracion_seg: 14,
   flow_duracion_seg: 15,
   copy: '¿Cuál es la diferencia entre vibe coding y agentic coding? Eso es vibe coding.',
   palabras_enfasis: ['directo', 'claro e incisivo al plantear la pregunta y acotar qué es vibe coding', 'vibe coding', 'agentic coding'],
  },
  null,
  0,
  3,
  {flowDurationSec: 15},
 );
 assert.equal(/directo|incisivo|plantear la pregunta/i.test(proseFilteredPrompt), false, 'Spanish stage-direction prose must never leak into Flow Delivery');
 assert.ok(proseFilteredPrompt.includes('Subtle vocal and gesture emphasis on: vibe coding, agentic coding.'));
 const onlyProsePrompt = f.core.buildFlowPromptScaffoldEn(
  {
   escena: 1,
   duracion_seg: 8,
   copy: '¿Cuál es la diferencia entre vibe coding y agentic coding?',
   palabras_enfasis: ['directo', 'claro e incisivo al plantear la pregunta y acotar qué es vibe coding'],
  },
  null,
  0,
  3,
 );
 assert.equal(/Subtle vocal and gesture emphasis/i.test(onlyProsePrompt), false, 'Omit emphasis clause completely when no items match actual spoken copy');

 const retryStutter = f.core.buildFlowPromptScaffoldEn(
  {escena: 2, duracion_seg: 8.5, flow_duracion_seg: 10, copy: 'Mismo sentido común.'},
  null,
  1,
  3,
  {retryReason: 'stutter_or_repetition', flowDurationSec: 10},
 );
 assert.match(retryStutter, /one smooth continuous pass/i);
 assert.equal(/without repeating/i.test(retryStutter), false, 'stutter retry must use positive phrasing');

 const p2 = req.scenes[1].promptScaffoldEn;
 assert.ok(p2.startsWith('@personaje_ciro [Escena 02/03] '));
 assert.ok(p2.includes('Entry continuity: Keep shoulders angled slightly forward'));
 assert.ok(p2.includes(defaultBackdrop.promptEn));
 assert.ok(!p2.includes('shared empty architectural backdrop'));
});

test('continuous-flow-13-15s blueprint prepares all 13-15s presenter scenes without a story prerequisite', t => {
 const f = fixture(t);
 const epContId = 'flujo-continuo-13-15s-a1b2c3d4';
 const epContDir = path.join(f.cfg.episodesRoot, epContId);
 fs.mkdirSync(path.join(epContDir, 'data'), {recursive: true});

 f.blueprint.escenario_primera_y_ultima_escena = {
  nombre_escenario: 'Estudio Grafito',
  escenas_que_lo_usan: [1, 3],
  descripcion_escenario: 'Estudio neutro oscuro sin personas.',
 };
 f.blueprint.escenas = [
  {escena: 1, needsFlow: true, copy: 'Apertura continua más arranque del primer ejemplo en catorce segundos.', duracion_seg: 14, emocion_principal: 'intriga'},
  {escena: 2, needsFlow: true, copy: 'Desarrollo continuo de quince segundos con Ciro en medallón inferior circular.', duracion_seg: 15, emocion_principal: 'normal'},
  {escena: 3, needsFlow: true, copy: 'Remate del desarrollo y cierre directo a cámara en trece segundos.', duracion_seg: 13, emocion_principal: 'determinado'},
 ];
 f.write(path.join(f.cfg.studioData, 'blueprint.json'), f.blueprint);

 const ctx0 = f.core.context(f.project.id);
 f.core.save(f.project.id, {...ctx0.manifest, episodeId: epContId, imported: null, flow: {scenes: []}, render: {status: 'pending'}});

 const expectedFlowBackdrop = f.core.resolveFlowBackdropForStyle();
 const flowPlan = f.core.prepareFlow(f.project.id);
 assert.deepEqual(Array.from(flowPlan.scenes, s => [s.scene, s.duration, s.flowSpec.usesSharedScenario, s.flowSpec.backgroundColor]), [
  [1, 14, false, expectedFlowBackdrop.colorHex],
  [2, 15, false, expectedFlowBackdrop.colorHex],
  [3, 13, false, expectedFlowBackdrop.colorHex],
 ]);
 assert.ok(flowPlan.scenes.every(s => s.promptScaffoldEn.includes(expectedFlowBackdrop.promptEn)));
 assert.ok(flowPlan.scenes.every(s => !/Biblioteca moderna de nogal oscuro/.test(s.promptScaffoldEn)));

});
test('Flow sanitizes the set hint, registers clips without dialogue checks, and resets only the selected project', t => {
 const f = fixture(t);
 const runtimeRoot = path.join(f.temp, 'flow-runtime');
 fs.mkdirSync(path.join(runtimeRoot, 'downloads'), {recursive: true});
 fs.mkdirSync(path.join(runtimeRoot, 'profile/Default'), {recursive: true});
 fs.writeFileSync(path.join(runtimeRoot, 'profile/Default/Cookies'), 'cookie-db');
 fs.writeFileSync(path.join(runtimeRoot, 'downloads/orphan-dl'), 'orphan');
 fs.writeFileSync(
  path.join(runtimeRoot, 'state.json'),
  JSON.stringify({
   schemaVersion: 'fabrica-flow-state-1',
   account: {expectedEmail: 'demo1@example.com', sessionStatus: 'ready', rightsConfirmedAt: null},
   workspaces: {
    byProduction: {[f.project.id]: 'https://flow.google.com/project/ciro', proj_stale_1: 'https://flow.google.com/project/old'},
    workerProjects: {'proj_stale_1:slot-1': 'https://flow.google.com/project/old'},
    activeSlots: {[`${f.project.id}:scene-1`]: {scene: 1}},
    brollProjectUrl: 'https://flow.google.com/project/broll',
    characterProjectUrl: 'https://flow.google.com/project/ciro',
   },
   pacing: {lastStartedAt: '2026-11-18T18:14:27.550Z'},
  }),
 );

 let phoneticCalls = 0;
 const workerPath = path.join(baseCfg.studioRoot, 'lib/phonetic-align-worker.cjs');
 const coreIsolated = load(coreFile, {
  './config.cjs': {...f.cfg, flowRuntimeRoot: runtimeRoot},
  [workerPath]: {
   auditFlowClipDialogueSync: () => {
    phoneticCalls += 1;
    return {dialogue: 'verified'};
   },
  },
 });

 // 1. Blueprint with legacy "Empty set without people." is sanitized in promptScaffoldEn without altering inputHash
 f.blueprint.escenario_primera_y_ultima_escena = {
  nombre_escenario: 'Modern Editorial Studio',
  escenas_que_lo_usan: [1, 2],
  descripcion_escenario: 'Clean contemporary studio backdrop with warm side light. Empty set without people.',
 };
 f.blueprint.escenas = [
  {escena: 1, needsFlow: true, copy: 'Y encima te responde: "Tienes toda la razón, disculpa por la confusión". Pero aquí viene algo interesante.', duracion_seg: 14},
  {escena: 2, needsFlow: true, copy: 'Segunda escena hablada.', duracion_seg: 14},
 ];
 f.project.calibration.scenes = [
  {sceneNumber: 1, calibratedBlock: {bloque: 1, inicio_voz_seg: 0.04, fin_voz_seg: 13.93, pausa_final_seg: 0.07, palabras_finales: 17}},
  {sceneNumber: 2, calibratedBlock: {bloque: 2, inicio_voz_seg: 0.06, fin_voz_seg: 13.78, pausa_final_seg: 0.22, palabras_finales: 3}},
 ];
 f.updateProject();
 f.write(path.join(f.cfg.studioData, 'blueprint.json'), f.blueprint);
 const beforeBlueprintBytes = fs.readFileSync(path.join(f.cfg.studioData, 'blueprint.json'));
 const inputHashBefore = coreIsolated.context(f.project.id).inputHash;

 const isolatedBackdrop = coreIsolated.resolveFlowBackdropForStyle();
 const prepared = coreIsolated.prepareFlow(f.project.id);
 assert.equal(coreIsolated.context(f.project.id).inputHash, inputHashBefore);
 assert.deepEqual(fs.readFileSync(path.join(f.cfg.studioData, 'blueprint.json')), beforeBlueprintBytes);
 assert.equal(/Empty set without people/i.test(prepared.scenes[0].promptScaffoldEn), false);
 assert.ok(prepared.scenes[0].promptScaffoldEn.includes(isolatedBackdrop.promptEn));
 assert.match(prepared.scenes[0].promptScaffoldEn, /\[Escena 01\/02\]/);
 assert.match(prepared.scenes[1].promptScaffoldEn, /\[Escena 02\/02\]/);
 assert.ok(
  prepared.scenes[0].promptScaffoldEn.startsWith(
   '@personaje_ciro [Escena 01/02] looks directly into the camera and speaks these exact words verbatim in natural Latin American Spanish: "Y encima te responde: Tienes toda la razón, disculpa por la confusión. Pero aquí viene algo interesante."',
  ),
  'Inner double quotes must be stripped, verbatim dialogue wrapped in clean outer quotes, and attached right after @personaje_ciro while preserving blueprint.json bytes',
 );

 // 2. Fast registerFlow with skipDialogueCheck: true uses Remotion ffprobe (~40ms) and skips Python worker
 const studioRequire = createRequire(path.join(baseCfg.studioRoot, 'package.json'));
 const ffmpeg = studioRequire('ffmpeg-static');
 const validMp4 = path.join(f.temp, 'clip-audio.mp4');
 execFileSync(
  ffmpeg,
  ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=navy:s=64x96:r=24:d=0.25', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '0.25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', validMp4],
  {env: {...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpeg)}, stdio: ['ignore', 'pipe', 'pipe']},
 );
 const t0 = performance.now();
 const reg = coreIsolated.registerFlow(f.project.id, {scene: 1, file: validMp4, skipDialogueCheck: true});
 const elapsedMs = performance.now() - t0;
 assert.ok(elapsedMs < 1500, `Expected fast ffprobe registerFlow < 1500ms, got ${elapsedMs.toFixed(1)}ms`);
 assert.equal(phoneticCalls, 0);
 assert.equal(reg.validation.hasAudio, true);
 assert.equal(reg.validation.dialogue, 'not_checked');
 assert.match(reg.file, /02-flow\/rev1\/scene-01-[0-9a-f]{16}\.mp4$/);

 coreIsolated.recordMissingFlowScene(f.project.id, {scene: 2, reason: 'Filtro', code: 'FLOW_TILE_REJECTED'});

 // Seed Stage 1 + Stage 2 episode artifacts + Stage 3 studio-data artifacts + telemetry
 const epDir = f.directory;
 const voiceClockPath = path.join(epDir, 'data/voice-clock.json');
 const storyPath = path.join(epDir, 'data/historia-visual.md');
 const upstreamPath = path.join(epDir, 'data/upstream-context.json');
 f.write(voiceClockPath, {clockKind: 'voice-clock', durationMs: 28000});
 f.write(storyPath, '# Historia\n\n### [0.0s - 28.0s] 1. Apertura\n- **Modo:** presenter-hook\n');
 f.write(upstreamPath, {mandatoryVisualCoverageWindows: [{sceneIndex: 2, startMs: 14000, endMs: 28000}], naturalPauseWindows: [], sceneArcMetadata: [{sceneIndex: 1}]});
 const voiceClockShaBefore = coreIsolated.fileHash(voiceClockPath);
 const storyShaBefore = coreIsolated.fileHash(storyPath);
 const masterWavShaBefore = coreIsolated.fileHash(path.join(f.cfg.studioData, f.project.masterWavFileName));

 f.project.resources = [{id: 'res_flow_1', kind: 'flow_video', fileName: 'flow_original_rev1_s1.mp4'}];
 f.updateProject();
 f.write(path.join(f.cfg.studioData, 'flow_original_rev1_s1.mp4'), 'flow-orig');
 f.write(path.join(f.cfg.studioData, 'video_flow_sincronizado_escena1_rev1.mp4'), 'flow-sync');
 f.write(path.join(f.cfg.studioData, 'video_final_completo_rev1.mp4'), 'flow-merged');

 coreIsolated.telemetry.recordCompletedProjectStep(f.project.id, {stage: 'voice', stepKey: 'voice.prepare', durationMs: 9000});
 coreIsolated.telemetry.recordCompletedProjectStep(f.project.id, {stage: 'story', stepKey: 'story.check', durationMs: 40});
 coreIsolated.telemetry.recordCompletedProjectStep(f.project.id, {stage: 'flow', stepKey: 'flow.run', durationMs: 85000, status: 'failed'});
 coreIsolated.telemetry.recordCompletedProjectStep(f.project.id, {stage: 'montage', stepKey: 'montage.merge', durationMs: 3000});

 // 3. Execute resetProjectFlow and verify complete Stage 3 cleanup while Stage 1, Stage 2, and profile Cookies stay intact
 const resetRes = coreIsolated.resetProjectFlow(f.project.id);
 assert.equal(resetRes.ok, true);
 assert.equal(resetRes.flowStatus, 'pending');
 assert.equal(resetRes.montageStatus, 'pending');
 assert.equal(fs.existsSync(path.join(coreIsolated.projectDir(f.project.id), '02-flow')), false);
 assert.equal(fs.existsSync(path.join(f.cfg.studioData, 'flow_original_rev1_s1.mp4')), false);
 assert.equal(fs.existsSync(path.join(f.cfg.studioData, 'video_flow_sincronizado_escena1_rev1.mp4')), false);
 assert.equal(fs.existsSync(path.join(f.cfg.studioData, 'video_final_completo_rev1.mp4')), false);
 assert.deepEqual(JSON.parse(fs.readFileSync(upstreamPath, 'utf8')).mandatoryVisualCoverageWindows, []);
 assert.equal(fs.readFileSync(path.join(runtimeRoot, 'downloads/orphan-dl'), 'utf8'), 'orphan');
 assert.equal(fs.existsSync(path.join(runtimeRoot, 'profile/Default/Cookies')), true);

 const cleanedFlowState = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'state.json'), 'utf8'));
 assert.equal(cleanedFlowState.workspaces.byProduction[f.project.id], undefined);
 assert.equal(cleanedFlowState.workspaces.byProduction.proj_stale_1, 'https://flow.google.com/project/old');
 assert.equal(cleanedFlowState.workspaces.characterProjectUrl, 'https://flow.google.com/project/ciro');
 assert.equal(cleanedFlowState.workspaces.workerProjects, undefined);
 assert.equal(cleanedFlowState.workspaces.brollProjectUrl, undefined);
 assert.deepEqual(cleanedFlowState.workspaces.activeSlots, {});
 assert.equal(cleanedFlowState.pacing.lastStartedAt, '2026-11-18T18:14:27.550Z');

 assert.equal(resetRes.telemetryStageTotalsMs.voice, 9000);
 assert.equal(resetRes.telemetryStageTotalsMs.story, 40);
 assert.equal(resetRes.telemetryStageTotalsMs.flow, 0);
 assert.equal(resetRes.telemetryStageTotalsMs.montage, 0);
 assert.equal(coreIsolated.fileHash(voiceClockPath), voiceClockShaBefore);
 assert.equal(coreIsolated.fileHash(storyPath), storyShaBefore);
 assert.equal(coreIsolated.fileHash(path.join(f.cfg.studioData, f.project.masterWavFileName)), masterWavShaBefore);
});

test('runNode captures trailing stderr even when capture=false and dead creativeReviewStatus is removed', async t => {
 const realCore = require('../packages/core/projects.cjs');
 assert.equal(typeof realCore.creativeReviewStatus, 'undefined', 'Dead creativeReviewStatus export must be removed');
 const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-runnode-'));
 t.after(() => fs.rmSync(tempDir, {recursive: true, force: true}));
 const failingScript = path.join(tempDir, 'fail-stderr.js');
 fs.writeFileSync(failingScript, 'process.stderr.write("FATAL_ENCODER_BOOM_42\\n"); process.exit(7);\n');
 await assert.rejects(
  () => realCore.runNode(failingScript, [], {capture: false}),
  err => /Proceso terminó 7/.test(err.message) && /FATAL_ENCODER_BOOM_42/.test(err.message),
 );
});

test('/api/projects/delete cleans projects/<id>, unreferenced episodes, stage3 job, Flow runtime slot, and in_production topics while preserving shared episodes & delivered topics', async t => {
 const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-delete-cleanup-'));
 t.after(() => fs.rmSync(tmpRoot, {recursive: true, force: true}));

 const projectsRoot = path.join(tmpRoot, 'projects');
 const studioData = path.join(projectsRoot, 'studio-data');
 const episodesRoot = path.join(projectsRoot, 'episodes');
 const libraryRoot = path.join(tmpRoot, 'library');
 const flowRuntimeDir = path.join(tmpRoot, '.runtime/flow');
 const voiceRoot = path.join(libraryRoot, 'voices');
 fs.mkdirSync(studioData, {recursive: true});
 fs.mkdirSync(episodesRoot, {recursive: true});
 fs.mkdirSync(path.join(libraryRoot, 'editorial'), {recursive: true});
 fs.mkdirSync(voiceRoot, {recursive: true});
 fs.mkdirSync(flowRuntimeDir, {recursive: true});

 const pDelete = 'proj_to_delete_1';
 const pKeep = 'proj_to_keep_2';
 const epOnlyDeleted = 'ep-deleted-only';
 const epShared = 'ep-shared-by-both';
 const jobId = 's3-delete-job-1';
 const pDelHash = crypto.createHash('sha256').update(pDelete).digest('hex').slice(0, 32);

 fs.writeFileSync(
  path.join(studioData, 'projects.json'),
  JSON.stringify([
   {id: pDelete, name: 'Delete Me', scriptText: 'Guion A', resources: []},
   {id: pKeep, name: 'Keep Me', scriptText: 'Guion B', resources: []},
  ], null, 2),
 );
 fs.mkdirSync(path.join(projectsRoot, pDelete, '00-guion'), {recursive: true});
 fs.writeFileSync(path.join(projectsRoot, pDelete, 'manifest.json'), JSON.stringify({
  id: pDelete,
  episodeId: epOnlyDeleted,
  episodeHistory: [{episodeId: epShared}],
 }));
 fs.mkdirSync(path.join(projectsRoot, pKeep), {recursive: true});
 fs.writeFileSync(path.join(projectsRoot, pKeep, 'manifest.json'), JSON.stringify({id: pKeep, episodeId: epShared}));
 fs.mkdirSync(path.join(episodesRoot, epOnlyDeleted), {recursive: true});
 fs.mkdirSync(path.join(episodesRoot, epShared), {recursive: true});
 fs.mkdirSync(path.join(studioData, 'stage3/projects'), {recursive: true});
 fs.mkdirSync(path.join(studioData, 'stage3/jobs', jobId), {recursive: true});
 fs.writeFileSync(path.join(studioData, 'stage3/projects', `${pDelHash}.json`), JSON.stringify({jobId}));
 fs.writeFileSync(path.join(studioData, 'stage3/jobs', jobId, 'job.json'), JSON.stringify({jobId, projectId: pDelete, episodeId: epOnlyDeleted}));

 fs.writeFileSync(path.join(flowRuntimeDir, 'state.json'), JSON.stringify({
  schemaVersion: 'fabrica-flow-state-1',
  account: {expectedEmail: 'test@example.com', sessionStatus: 'ready'},
  workspaces: {
   byProduction: {[pDelete]: 'https://flow.google.com/del', [pKeep]: 'https://flow.google.com/keep'},
   activeSlots: {[`${pDelete}:1`]: 'slot1', [`${pKeep}:1`]: 'slot2'},
  },
  pacing: {},
 }));
 fs.writeFileSync(path.join(libraryRoot, 'editorial/topics-registry.json'), JSON.stringify({
  schemaVersion: 'editorial-topics-registry-1',
  topics: [
   {id: 'topic_del_inprod', slug: 'del-inprod', title: 'Delete Me', status: 'in_production', projectId: pDelete},
   {id: 'topic_del_delivered', slug: 'del-delivered', title: 'Delivered Old', status: 'delivered', projectId: pDelete},
   {id: 'topic_keep_inprod', slug: 'keep-inprod', title: 'Keep Me', status: 'in_production', projectId: pKeep},
  ],
 }, null, 2));

 const out = execFileSync(
  process.execPath,
  [
   '-e',
   `
   const { server } = require(${JSON.stringify(path.join(root, 'apps/studio/server.js'))});
   (async () => {
     await new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res); });
     try {
       const port = server.address().port;
       const r = await fetch('http://127.0.0.1:' + port + '/api/projects/delete', {
         method: 'POST',
         headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify({ projectId: ${JSON.stringify(pDelete)} }),
       });
       const data = await r.json();
       console.log(JSON.stringify({ status: r.status, deletedId: data.deletedId, remainingIds: data.projects.map(p => p.id) }));
     } finally {
       server.closeAllConnections();
       await new Promise(res => server.close(res));
     }
   })();
   `,
  ],
  {
   cwd: root,
   encoding: 'utf8',
   env: {
    ...process.env,
    FABRICA_WORKSPACE_ROOT: tmpRoot,
    FABRICA_PROJECTS_ROOT: projectsRoot,
    VOZ_CIRO_DATA_DIR: studioData,
    FABRICA_LIBRARY_ROOT: libraryRoot,
    VOZ_CIRO_VOICE_DIR: voiceRoot,
    FABRICA_FLOW_RUNTIME_DIR: flowRuntimeDir,
    VOZ_CIRO_DISABLE_DOTENV: '1',
   },
  },
 );
 const parsed = JSON.parse(out.trim().split('\n').at(-1));
 assert.equal(parsed.status, 200);
 assert.equal(parsed.deletedId, pDelete);
 assert.deepEqual(parsed.remainingIds, [pKeep]);

 assert.equal(fs.existsSync(path.join(projectsRoot, pDelete)), false, 'projects/<id>/ must be removed');
 assert.equal(fs.existsSync(path.join(episodesRoot, epOnlyDeleted)), false, 'unreferenced episode must be removed');
 assert.equal(fs.existsSync(path.join(episodesRoot, epShared)), true, 'shared episode referenced by another project must be preserved');
 assert.equal(fs.existsSync(path.join(studioData, 'stage3/projects', `${pDelHash}.json`)), false);
 assert.equal(fs.existsSync(path.join(studioData, 'stage3/jobs', jobId)), false);

 const flowState = JSON.parse(fs.readFileSync(path.join(flowRuntimeDir, 'state.json'), 'utf8'));
 assert.equal(flowState.workspaces.byProduction[pDelete], undefined);
 assert.equal(flowState.workspaces.byProduction[pKeep], 'https://flow.google.com/keep');
 assert.equal(flowState.workspaces.activeSlots[`${pDelete}:1`], undefined);
 assert.equal(flowState.workspaces.activeSlots[`${pKeep}:1`], 'slot2');

 const reg = JSON.parse(fs.readFileSync(path.join(libraryRoot, 'editorial/topics-registry.json'), 'utf8'));
 assert.equal(reg.topics.some(x => x.id === 'topic_del_inprod'), false, 'in_production topic for deleted project must be removed');
 assert.equal(reg.topics.some(x => x.id === 'topic_del_delivered'), true, 'delivered topic must be preserved');
 assert.equal(reg.topics.some(x => x.id === 'topic_keep_inprod'), true, 'other project topic must be preserved');
});

test('purgeWorkspace isolated via FABRICA_WORKSPACE_ROOT prunes stale .runtime caches + obsolete vision binaries while keeping active vision binaries', async t => {
 const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-purge-ws-'));
 t.after(() => fs.rmSync(tmpWs, {recursive: true, force: true}));

 const projectsRoot = path.join(tmpWs, 'projects');
 const studioData = path.join(projectsRoot, 'studio-data');
 const libraryRoot = path.join(tmpWs, 'library');
 const voiceRoot = path.join(libraryRoot, 'voices');
 fs.mkdirSync(studioData, {recursive: true});
 fs.mkdirSync(path.join(libraryRoot, 'fonts'), {recursive: true});
 fs.mkdirSync(path.join(libraryRoot, 'editorial'), {recursive: true});
 fs.mkdirSync(voiceRoot, {recursive: true});
 fs.writeFileSync(path.join(libraryRoot, 'fonts/manifest.json'), JSON.stringify({fonts: []}));
 fs.writeFileSync(path.join(studioData, 'projects.json'), '[]');

 for (const rel of ['.runtime/clock-probe-cache', '.runtime/voice-energy-cache', '.runtime/webpack-cache']) {
  fs.mkdirSync(path.join(tmpWs, rel), {recursive: true});
  fs.writeFileSync(path.join(tmpWs, rel, 'stale.bin'), Buffer.alloc(128, 1));
 }
 const {activeVisionBinaryNames} = require('../packages/core/purge-workspace.cjs');
 const activeNames = [...activeVisionBinaryNames(baseCfg.studioRoot)];
 assert.ok(activeNames.length >= 2);
 const visionDir = path.join(tmpWs, '.runtime/vision');
 fs.mkdirSync(visionDir, {recursive: true});
 for (const name of activeNames) {
  fs.writeFileSync(path.join(visionDir, name), Buffer.alloc(64, 2));
 }
 fs.writeFileSync(path.join(visionDir, 'vision-person-matte-000000000000'), Buffer.alloc(64, 3));
 fs.writeFileSync(path.join(visionDir, 'vision-shots-111111111111'), Buffer.alloc(64, 4));

 fs.writeFileSync(path.join(libraryRoot, 'editorial/topics-registry.json'), JSON.stringify({
  schemaVersion: 'editorial-topics-registry-1',
  topics: [
   {id: 'topic_orphan', slug: 'orphan', title: 'Orphan', status: 'in_production', projectId: 'proj_gone'},
   {id: 'topic_deliv', slug: 'deliv', title: 'Delivered', status: 'delivered', projectId: null},
  ],
 }, null, 2));

 const out = execFileSync(
  process.execPath,
  [path.join(root, 'scripts/fabrica.mjs'), 'purge', '--no-archive'],
  {
   cwd: root,
   encoding: 'utf8',
   env: {
    ...process.env,
    FABRICA_WORKSPACE_ROOT: tmpWs,
    FABRICA_PROJECTS_ROOT: projectsRoot,
    VOZ_CIRO_DATA_DIR: studioData,
    FABRICA_LIBRARY_ROOT: libraryRoot,
    VOZ_CIRO_VOICE_DIR: voiceRoot,
    VOZ_CIRO_DISABLE_DOTENV: '1',
   },
  },
 );
 const res = JSON.parse(out);
 assert.equal(res.status, 'purged');
 assert.equal(res.systemIntegrity, 'verified');
 assert.equal(fs.existsSync(path.join(tmpWs, '.runtime/clock-probe-cache')), false);
 assert.equal(fs.existsSync(path.join(tmpWs, '.runtime/voice-energy-cache')), false);
 assert.equal(fs.existsSync(path.join(tmpWs, '.runtime/webpack-cache')), false);
 for (const name of activeNames) {
  assert.equal(fs.existsSync(path.join(visionDir, name)), true, `Active binary ${name} must be preserved`);
 }
 assert.equal(fs.existsSync(path.join(visionDir, 'vision-person-matte-000000000000')), false);
 assert.equal(fs.existsSync(path.join(visionDir, 'vision-shots-111111111111')), false);
 assert.equal(res.prunedVisionBinaries.length, 2);

 const regAfter = JSON.parse(fs.readFileSync(path.join(libraryRoot, 'editorial/topics-registry.json'), 'utf8'));
 assert.equal(regAfter.topics.some(x => x.id === 'topic_orphan'), false, 'orphan in_production topic must be pruned');
 assert.equal(regAfter.topics.some(x => x.id === 'topic_deliv'), true, 'delivered topic must be preserved');
});

test('Flow hook camera presets apply strictly to Scene 1 with zero silent lead-in while leaving Scene 2+ and default prompts untouched', t => {
 const f = fixture(t);
 // 1. Without preset or with "default": Scene 1 keeps FLOW_FIXED_VISUAL_BLOCK_EN verbatim
 const pDefault = f.core.buildFlowPromptScaffoldEn(
  {escena: 1, duracion_seg: 5, copy: 'Esto cambia todo.'},
  null,
  0,
  4,
 );
 assert.ok(pDefault.includes(f.core.FLOW_FIXED_VISUAL_BLOCK_EN));
 assert.equal(pDefault.includes('zero silent lead-in'), false);

 // 2. Scene 1 with each dynamic preset applies exact preset, right away zero-dead-time lead, and dark matte backdrop
 for (const preset of ['lean-in', 'angle-34', 'cutout-bust-ready']) {
  const prompt = f.core.buildFlowPromptScaffoldEn(
   {escena: 1, duracion_seg: 5, copy: 'La IA ya escribe su propio código.', hookCameraPreset: preset},
   null,
   0,
   4,
  );
  assert.ok(prompt.includes(f.core.FLOW_HOOK_VISUAL_PRESETS_EN[preset]), `Expected preset ${preset} visual block`);
  assert.equal(prompt.includes(f.core.FLOW_FIXED_VISUAL_BLOCK_EN), false, `Scene 1 with ${preset} should not duplicate default waist-up block`);
  assert.ok(prompt.includes('speaks these exact words verbatim right away'), `Scene 1 with ${preset} must enforce immediate frame-0 speech`);
  assert.ok(prompt.includes('zero silent lead-in'), `Scene 1 with ${preset} must forbid silent pre-roll`);
  const hookBackdrop = f.core.resolveFlowBackdropForStyle();
  assert.ok(prompt.includes(hookBackdrop.colorHex), 'Hook presets must preserve dark matte studio backdrop');
  assert.equal(f.core.resolveFlowVisualBlockEn({scene: 1, hookCameraPreset: preset}), f.core.FLOW_HOOK_VISUAL_PRESETS_EN[preset]);
 }

 // 3. Scene 2+ NEVER applies hook camera presets even if erroneously attached
 const pScene2 = f.core.buildFlowPromptScaffoldEn(
  {escena: 2, duracion_seg: 8, copy: 'Segunda escena normal.', hookCameraPreset: 'lean-in'},
  null,
  1,
  4,
  {hookCameraPreset: 'lean-in'},
 );
 assert.ok(pScene2.includes(f.core.FLOW_FIXED_VISUAL_BLOCK_EN), 'Scene 2 must always keep FLOW_FIXED_VISUAL_BLOCK_EN');
 assert.equal(pScene2.includes(f.core.FLOW_HOOK_VISUAL_PRESETS_EN['lean-in']), false);
 assert.equal(f.core.resolveFlowVisualBlockEn({scene: 2, hookCameraPreset: 'lean-in'}), f.core.FLOW_FIXED_VISUAL_BLOCK_EN);
});
