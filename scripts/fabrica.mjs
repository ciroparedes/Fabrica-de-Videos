#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import {homedir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
const require=createRequire(import.meta.url);
const core=require('../packages/core/projects.cjs');
const visualStyles=require('../packages/core/visual-styles.cjs');
const flow=require('../packages/core/flow/index.cjs');
const flowAccounts=require('../packages/core/flow/accounts.cjs');
const {cfg}=core;

// A desktop session can omit the user's FFmpeg installation after login.
// Preserve the priority of all explicitly configured executables.
const localBin=path.join(homedir(),'.local','bin');
if(process.env.PATH && !process.env.PATH.split(path.delimiter).includes(localBin) &&
    ['ffmpeg','ffprobe'].every(name=>fs.existsSync(path.join(localBin,name)))){
 process.env.PATH+=path.delimiter+localBin;
}

const SINGLE_WORD_GROUPS=new Set(['studio','doctor','status','purge','help','--help','-h']);
const PASSTHROUGH_GROUPS=new Set(['workflow','techniques']);

const S={type:'string'};
const B={type:'boolean'};
const SM={type:'string',multiple:true};

const COMMAND_SCHEMAS={
 'styles:list':{options:{}},
 'styles:show':{options:{id:S}},
 'styles:save':{options:{id:S,episode:S,replace:B,draft:B}},
 'render:preview':{options:{project:S,'range-ms':S,cut:S,frames:S}},

 studio:{options:{}},
 doctor:{options:{}},
 status:{options:{project:S}},
 purge:{options:{'no-archive':B,'reset-registry':B}},
 'projects:list':{options:{}},
 'projects:status':{options:{project:S}},
 'projects:create':{options:{name:S,'text-file':S,'workflow-key':S}},
 'projects:purge':{options:{'no-archive':B,'reset-registry':B}},
 'voice:prepare':{options:{project:S,'text-file':S}},
 'voice:retry':{options:{project:S,'text-file':S,'repair-file':S}},
 'voice:scene':{options:{project:S,scene:S,copy:S,'text-file':S,emotion:S,duration:S}},
 'voice:update-scene':{options:{project:S,scene:S,copy:S,'text-file':S,emotion:S,duration:S}},
 'tiktok:accounts':{options:{}},
 'tiktok:plan':{options:{project:S,account:S}},
 'tiktok:publish':{options:{project:S,account:S,sha256:S,'retry-at':S}},
 'flow:accounts':{options:{}},
 'flow:add-account':{options:{email:S,backup:B}},
 'flow:default-account':{options:{account:S}},
 'flow:backup-account':{options:{account:S,enabled:S}},
 'flow:login':{options:{account:S,email:S,'timeout-sec':S}},
 'flow:account':{options:{account:S,verify:B,headed:B}},
 'flow:partition':{options:{project:S}},
 'flow:support':{options:{project:S,request:S}},
 'flow:prepare':{options:{project:S,'all-flow':B,verbose:B}},
 'flow:status':{options:{project:S,verbose:B}},
 'flow:reset':{options:{project:S}},
 'flow:collect':{options:{project:S,scene:S,headed:B,account:S}},
 'flow:run':{options:{project:S,scene:S,account:S,'all-flow':B,'verify-dialogue':B,'no-verify-dialogue':B,'anti-subtitles':B,montage:B,'allow-missing':B,'visual-fallback':B,'retry-presenter':B,headed:B,'dry-run':B,force:B,verbose:B}},
 'flow:register':{options:{project:S,scene:S,file:S,'remote-url':S,'remote-project':S,attempt:S}},
 'montage:run':{options:{project:S,'allow-missing':B,force:B,verbose:B}},
 'montage:sync':{options:{project:S,scene:S,file:S,all:B,'allow-missing':B,force:B,verbose:B}},
 'assets:search-commons':{options:{query:S,kind:S,limit:S,'min-width':S}},
 'assets:geo':{options:{countries:S,projection:S,fit:S,simplify:S,hubs:S,mode:S,'include-territories':B,stroke:S,fill:S,out:S,'out-ts':S,project:S,episode:S}},
 'assets:fetch-brand':{options:{brand:S,brands:S,out:S,'out-dir':S,variant:S,color:S,'skip-transparency-check':B,strict:B,project:S,episode:S}},
 'assets:fetch-video':{options:{url:S,file:S,out:S,start:S,duration:S,fps:S,fit:S,project:S,episode:S}},
 'assets:capture-web':{options:{url:S,'html-file':S,out:S,quote:SM,claim:S,style:S,width:S,height:S,scale:S,project:S,episode:S}},
 'assets:fetch-image':{options:{url:S,file:S,out:S,cutout:B,target:S,box:S,'sticker-border':S,tone:S,project:S,episode:S}},
 'assets:cutout':{options:{in:S,out:S,mode:S,trim:B,'no-trim':B,pad:S,'to-svg':S,target:S,box:S,'sticker-border':S,tone:S,project:S,episode:S}},
 'assets:cutout-video':{options:{project:S,episode:S,in:S,out:S,'manifest-out':S,'start-sec':S,start:S,'end-sec':S,end:S,ranges:S,'still-at-sec':S,'tail-pad-sec':S,quality:S,'preserve-timeline':B,'no-preserve-timeline':B,ema:S,despill:S,'edge-choke':S,'feather-radius':S,crf:S}},
 'assets:slice-atlas':{options:{in:S,cols:S,rows:S,names:S,'out-dir':S,pad:S,'min-px':S,tolerance:S,'sticker-border':S,tone:S,project:S,episode:S}},
 'audit:prepare':{options:{project:S,stage:S,episode:S}},
 'audit:seal':{options:{project:S,stage:S,verdict:S,episode:S}},
 'audit:status':{options:{project:S,episode:S}},
 'stage:start':{options:{project:S,stage:S,label:S,detail:S,'ttl-sec':S,force:B}},
 'stage:update':{options:{project:S,stage:S,label:S,detail:S,'ttl-sec':S,force:B}},
 'stage:stop':{options:{project:S,stage:S,status:S,detail:S,force:B}},
 'stage:clear':{options:{project:S,stage:S,status:S,detail:S,force:B}},
 'editorial:context':{options:{project:S,minutes:S,pillar:S,topic:S,'input-file':S,sync:B,radar:B,'refresh-radar':B}},
 'editorial:radar':{options:{refresh:B,pillar:S,lang:S,limit:S,'max-age-days':S,'include-duplicates':B}},
 'editorial:inspect-video':{options:{url:S,'video-id':S,refresh:B}},
 'editorial:set-youtube-key':{options:{key:S,'no-verify':B}},
 'editorial:check-duplicate':{options:{title:S,thesis:S,pillar:S,terms:S,examples:S,'exclude-project':S}},
 'editorial:list':{options:{}},
 'editorial:sync-history':{options:{}},
 'editorial:samples':{options:{}},
 'editorial:add-sample':{options:{title:S,file:S,text:S,notes:S,slug:S}},
 'research:status':{options:{project:S}},
 'research:promote':{options:{project:S}},
 'research:save':{options:{project:S,brief:S,research:S,script:S,'allow-overlap':B,'allow-duration-drift':B}},
};

const rawArgv=process.argv.slice(2);
const [group,action,...rest]=rawArgv;
const isSingleWord=!group||SINGLE_WORD_GROUPS.has(group);
const tailArgs=isSingleWord?rawArgv.slice(1):rest;
const opts={};
const multiOpts={};
let parseError=null;

if(group&&!['help','--help','-h'].includes(group)){
 if(PASSTHROUGH_GROUPS.has(group)){
  try{
   const loose=parseArgs({args:tailArgs,options:{project:S},strict:false,allowPositionals:true});
   if(typeof loose.values.project==='string')opts.project=loose.values.project;
  }catch{}
 }else{
  const schemaKey=isSingleWord?group:`${group}:${action||''}`;
  const schema=COMMAND_SCHEMAS[schemaKey];
  if(schema){
    try{
     const parsed=parseArgs({
      args:tailArgs,
      options:schema.options,
      strict:true,
      allowPositionals:Boolean(schema.allowPositionals),
     });
     if(schema.allowPositionals&&schema.maxPositionals!==undefined&&parsed.positionals.length>schema.maxPositionals){
      parseError=Object.assign(
       new Error(`Demasiados argumentos posicionales en "${schemaKey}": ${parsed.positionals.slice(schema.maxPositionals).join(' ')}`),
       {code:'UNKNOWN_CLI_OPTION'},
      );
     }else{
      for(const [k,v] of Object.entries(parsed.values)){
       if(Array.isArray(v)){
        multiOpts[k]=v;
        opts[k]=v.at(-1);
       }else{
        opts[k]=v;
       }
      }
     }
    }catch(err){
     const cliCode=err?.code==='ERR_PARSE_ARGS_UNKNOWN_OPTION'||err?.code==='ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL'
      ?'UNKNOWN_CLI_OPTION'
      :'INVALID_CLI_OPTION';
     parseError=Object.assign(new Error(err?.message||`Opción inválida en "${schemaKey}".`),{code:cliCode});
    }
   }
 }
}
const required=k=>{if(typeof opts[k]!=='string')throw new Error(`Falta --${k}`);return opts[k];};
const output=value=>console.log(JSON.stringify(value,null,2));
const {flowProviderBlocker}=flow;

async function runWorkflowCommand(args) {
 const child=spawn('python3',[path.join(cfg.root,'scripts/workflows/run_local.py'),...args],{
  cwd:cfg.root,stdio:'inherit',detached:true,
 });
 const forwardSignal=sig=>{
  try{process.kill(-child.pid,sig);}
  catch{try{child.kill(sig);}catch{}}
 };
 const interrupt=()=>forwardSignal('SIGINT');
 const terminate=()=>forwardSignal('SIGTERM');
 process.once('SIGINT',interrupt);
 process.once('SIGTERM',terminate);
 try {
  return await new Promise((resolve,reject)=>{
   child.once('error',reject);
   child.once('exit',(code,signal)=>resolve(code??(signal==='SIGINT'?130:1)));
  });
 } finally {
  process.off('SIGINT',interrupt);
  process.off('SIGTERM',terminate);
 }
}

function requireFlowCoordinator() {
 if(process.env.FABRICA_WORKFLOW_REUSE_MEDIA==='1'||process.env.FABRICA_WORKFLOW_WORKER==='1'){
  throw Object.assign(new Error('WORKFLOW_FLOW_DISABLED: Las acciones de Google Flow están deshabilitadas para esta ejecución.'),{code:'WORKFLOW_FLOW_DISABLED'});
 }
}
async function withStudioServer(fn){
 const {server}=require('../apps/studio/server.js');
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 try{
  const port=server.address().port;
  // Local synthesis and independent listening can outlast fetch's header timeout.
  const post=(route,body)=>new Promise((resolve,reject)=>{
   const request=http.request({hostname:'127.0.0.1',port,path:route,method:'POST',
    headers:{'Content-Type':'application/json'}},response=>{
    let raw='';
    response.setEncoding('utf8');
    response.on('data',chunk=>{raw+=chunk;});
    response.once('error',reject);
    response.once('end',()=>{
     try{
      const data=JSON.parse(raw);
      if(response.statusCode<200||response.statusCode>=300)throw new Error(data.error?.message||raw);
      resolve(data);
     }catch(error){reject(error);}
    });
   });
   request.once('error',reject);
   request.end(JSON.stringify(body));
  });
  return await fn(post);
 }finally{
  try{require('../apps/studio/lib/phonetic-align-worker.cjs').shutdownPhoneticWorker();}catch{}
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
 }
}
async function studioRequest(route,body){return withStudioServer(post=>post(route,body));}
function compactFlowPrepareOutput(req){
 return {
  ok:true,
  projectId:req.projectId,
  name:req.name,
  revision:req.revision,
  requestFile:core.relative(path.join(req.downloadDirectory,'request.json')),
  scenesCount:req.scenes.length,
  ...(req.totalBlueprintScenes?{totalBlueprintScenes:req.totalBlueprintScenes}:{}),
  ...(req.storyPartition?{storyPartition:req.storyPartition}:{}),
  scenes:req.scenes.map(s=>({
   scene:s.scene,
   duration:s.duration,
   status:s.status,
   emotion:s.emotion,
   ...(Array.isArray(s.sourceBeatIds)&&s.sourceBeatIds.length?{sourceBeatIds:s.sourceBeatIds}:{}),
   ...(s.storyMode?{storyMode:s.storyMode}:{}),
   backgroundColor:s.flowSpec?.backgroundColor||'#0B1224',
  })),
 };
}
function compactFlowStatusOutput(fl){
 return {
  status:fl.status,
  message:fl.message,
  ...(fl.progress?{progress:fl.progress}:{}),
  ...(fl.diagnostic?{diagnostic:fl.diagnostic}:{}),
  ...(fl.flowOutcome?{flowOutcome:fl.flowOutcome,visualFallbackScenes:fl.visualFallbackScenes}:{}),
  ...(fl.flowBlocker?{flowBlocker:fl.flowBlocker}:{}),
  ...(fl.storyPartition?{storyPartition:fl.storyPartition}:{}),
  ...(fl.storyPartitionStale?{storyPartitionStale:true}:{}),
  ...(fl.flowPartitionPreview?{flowPartitionPreview:fl.flowPartitionPreview}:{}),
  scenes:(fl.scenes||[]).map(s=>({
   scene:s.scene,
   duration:s.duration,
   status:s.status,
   attempt:s.attempt??null,
   file:s.file??null,
   ...(s.validation?.dialogue?{dialogue:s.validation.dialogue}:{}),
   ...(typeof s.validation?.coverageRatio==='number'?{coverageRatio:s.validation.coverageRatio}:{}),
   ...(Array.isArray(s.validation?.omittedWords)&&s.validation.omittedWords.length?{omittedCount:s.validation.omittedWords.length,omittedWords:s.validation.omittedWords}:{}),
   ...(s.validation?.tailTruncated?{tailTruncated:true}:{}),
   ...(s.missingCode?{missingCode:s.missingCode,missingReason:s.missingReason}:{}),
   ...(s.visualAttempt?{visualAttempt:{
    count:s.visualAttempt.count,outcome:s.visualAttempt.outcome,
    recovered:Boolean(s.visualAttempt.submissions?.some(item=>item.recovered&&item.observed?.validated)),
    phase:s.visualAttempt.submissions?.at(-1)?.phase??null,
    ...(s.visualAttempt.code?{code:s.visualAttempt.code,reason:s.visualAttempt.reason}:{}),
    ...(s.visualAttempt.submissions?.at(-1)?.candidate?{candidate:s.visualAttempt.submissions.at(-1).candidate}:{}),
   }}:{}),
  })),
 };
}
function getMontageRuntime(){
 const {montageService}=require('../apps/studio/server.js');
 const phoneticWorker=require('../apps/studio/lib/phonetic-align-worker.cjs');
 return {montageService,phoneticWorker};
}
async function runMontagePipeline(projectId,{allowMissing=false,force=false,precomputedByScene=null,verbose=false,preserveEpisode=false}={}){
 const {montageService,phoneticWorker}=getMontageRuntime();
 try{
  const res=await montageService.runMontage(projectId,{
   allowMissingScenes:Boolean(allowMissing),
   force:Boolean(force),
   preserveEpisode,
   precomputedByScene,
  });
  if(verbose)return res;
  const windows=res.finalVideo?.upstreamCoverage?.mandatoryVisualCoverageWindows||[];
  const omissions=windows.filter(w=>!['story_visual_scene','bookend_visual_body','missing_flow_scene'].includes(w.reason))
   .map(({sceneIndex,scene,startMs,endMs,reason})=>({scene:sceneIndex??scene,startMs,endMs,reason}));
  return {
   ok:true,
   projectId,
   autoSyncedScenes:res.autoSyncedScenes,
   scenes:res.scenes,
   ...(omissions.length?{omissions}:{}),
   fileName:res.fileName||null,
   durationSec:res.durationSec??null,
   width:res.width??null,
   height:res.height??null,
   missingVideoScenes:res.missingVideoScenes||[],
   mergeMode:res.mergeMode||'reencode',
   streamCopyUsed:Boolean(res.streamCopyUsed),
   timing:res.timing||null,
   stages:res.stages,
  };
 }finally{
  try{phoneticWorker.shutdownPhoneticWorker();}catch{}
 }
}
const help=`Fábrica · Codex / Astra
  studio | doctor | status [--project ID] | projects list | purge
  workflow run --name NOMBRE [--engine auto|python|remotion|video] [--topic TEMA | --script-file GUION.txt | --reuse-voice EPISODIO [--reuse-presenter]] [--minutes N] [--style ID|free | --style-reference ARCHIVO] [--narrative-reference VIDEO [--reference-range INICIO:FIN|full]] [--delivery creative|publication] [--presenter | --no-presenter] [--flow-account ID] [--ciro-photo FOTO]
  workflow run --test-presenter [--request-id ID] [--flow-account ID]
  workflow resume --project ID [--retry-presenter | --reuse-media | --delivery publication]
  workflow resume --project ID --regenerate-cover [--cover-title TEXTO] [--cover-brief TEXTO]
  workflow revise --project ID --feedback TEXTO [--sha256 HUELLA]
  styles list | show --id ID | save --id ID --episode ID [--replace] [--draft]
  techniques list | show --id ID [--version N] | use --episode ID --id ID [--version N] | collect --episode ID
  render preview --project ID [--range-ms INICIO:FIN] [--cut animatic|episode|experiment] [--frames 0,15,30]
  editorial context | research save | voice prepare | flow run | montage run | assets fetch-image
  tiktok accounts | tiktok plan --project ID [--account @usuario]
  tiktok publish --project ID --account @usuario --sha256 HUELLA [--retry-at FECHA_DEL_INTENTO]
  flow accounts | flow add-account --email CORREO [--backup]
  flow default-account --account ID | flow backup-account --account ID --enabled true|false
  flow account [--account ID] [--verify] [--headed] | flow login [--account ID]
  flow run|collect --project ID [--account ID]
  flow prepare | status | reset --project ID
  flow support --project ID --request work/flow-support/ID.json
  audit status --project ID`;
try{
 if(parseError)throw parseError;
 if(group==='voice'&&process.env.FABRICA_WORKFLOW_REUSE_VOICE&&action!=='prepare'){
  throw new Error('La locución reutilizada está sellada.');
 }
 if(group==='flow'&&action!=='status'&&!(action==='account'&&!opts.verify)&&!(action==='run'&&opts['dry-run']))requireFlowCoordinator();
 if(group==='flow'&&opts.account!==undefined&&!opts.account.trim())throw new Error('Indica un ID de cuenta de Flow.');
 if(group==='studio'||(group==='projects'&&action==='create'&&opts['workflow-key'])){
  core.editorial.upgradeDefaultVoice({cfg});
 }
 if(group==='studio'){
  const {server,HOST,acquireStudioServerLock}=require('../apps/studio/server.js');
  const port=Number(process.env.PORT||3456);
  const host=process.env.HOST||HOST||'127.0.0.1';
  const releaseServerLock=typeof acquireStudioServerLock==='function'?acquireStudioServerLock(port,{host}):null;
  const cleanupAndExit=()=>{
   try{releaseServerLock?.();}catch{}
   const closing=require('../packages/core/tiktok.cjs').studio.closeAll().catch(()=>{});
   server.close(()=>closing.then(()=>process.exit(0)));
   setTimeout(()=>process.exit(0),5000).unref();
  };
  process.once('SIGINT',cleanupAndExit);
  process.once('SIGTERM',cleanupAndExit);
  server.once('close',()=>{try{releaseServerLock?.();}catch{}});
  server.once('error',err=>{try{releaseServerLock?.();}catch{} throw err;});
  server.listen(port,host,()=>console.log(`Fábrica de Videos: http://${host}:${port}`));
 }
 else if(group==='workflow'){process.exitCode=await runWorkflowCommand(process.argv.slice(3));}
 else if(group==='status'){
  if(typeof opts.project==='string')output(core.status(opts.project));
  else{const items=core.list();output({ok:true,projectsCount:items.length,projects:items.map(p=>core.status(p.id))});}
 }
 else if(group==='tiktok'){
  const {studio}=require('../packages/core/tiktok.cjs');
  if(action==='accounts')output(studio.status());
  else if(action==='plan')output(studio.describe(required('project'),opts.account));
  else if(action==='publish'){
   if(process.env.FABRICA_WORKFLOW_WORKER==='1')throw new Error('La producción de episodios no puede publicar.');
   const account=required('account'),sha=required('sha256');
   if(!/^@[a-zA-Z0-9_.]{1,24}$/.test(account)||!/^[a-f0-9]{64}$/.test(sha))throw new Error('Comprueba el destino y el video con tiktok plan.');
   output(await studio.post(required('project'),account,sha,opts['retry-at']));
  }else throw new Error('Usa tiktok accounts, plan o publish.');
 }
 else if(group==='doctor'){process.exitCode=await runWorkflowCommand(['doctor','--runner','codex']);}
 else if(group==='techniques'){
   const child=spawn('python3',['-B',path.join(cfg.root,'packages/production/techniques.py'),...rawArgv.slice(1)],{
     stdio:'inherit',env:{...process.env,FABRICA_LIBRARY_ROOT:cfg.libraryRoot,FABRICA_PROJECTS_ROOT:cfg.projectsRoot},
   });
   process.exitCode=await new Promise((resolve,reject)=>child.once('error',reject).once('exit',code=>resolve(code??1)));
 }
 else if(group==='styles'&&['list','show','save'].includes(action)){
   if(action==='list')output(visualStyles.listVisualStyles(cfg));
   else if(action==='show')output(visualStyles.readStylePack(required('id'),cfg));
   else output(visualStyles.saveEpisodeStyle(required('id'),required('episode'),Boolean(opts.replace),cfg,Boolean(opts.draft)));
 }
 else if(group==='render'&&action==='preview'){
   const dir=core.episodeDirectory(core.context(required('project')));
   if(!dir)throw new Error('Falta episodio');
   const child=spawn('python3',['-B',path.join(cfg.root,'packages/production/media.py'),dir,opts.cut||'episode',opts['range-ms']||'',opts.frames||''],{stdio:'inherit'});
   process.exitCode=await new Promise((resolve,reject)=>child.once('error',reject).once('exit',code=>resolve(code??1)));
 }
 else if(group==='purge'||(group==='projects'&&action==='purge')){
  const {purgeWorkspace}=require('../packages/core/purge-workspace.cjs');
  output(await purgeWorkspace({archiveDelivered:!opts['no-archive'],resetRegistry:Boolean(opts['reset-registry'])}));
 }
 else if(group==='projects'&&action==='list')output(core.list());
 else if(group==='projects'&&action==='status')output(core.status(required('project')));
 else if(group==='projects'&&action==='create')output(await studioRequest('/api/projects',{
  name:required('name'),
  scriptText:opts['text-file']?fs.readFileSync(opts['text-file'],'utf8'):'',
  ...(opts['workflow-key']!==undefined?{workflowKey:required('workflow-key')}:{}),
 }));
 else if(group==='voice'&&['prepare','retry'].includes(action)){
  const id=required('project');
  const prepare=async()=>{
   if(opts['repair-file']!==undefined){
    if(!opts['repair-file']||opts['text-file']!==undefined){
     throw new Error('La revisión de voz requiere un diagnóstico y conserva el guion aprobado.');
    }
    const {repairProjectVoice}=require('../apps/studio/server.js');
    try{return await repairProjectVoice(id,opts['repair-file']);}
    finally{require('../apps/studio/lib/phonetic-align-worker.cjs').shutdownPhoneticWorker();}
   }
   if(process.env.FABRICA_WORKFLOW_REUSE_VOICE){
    const {reuseProjectVoice}=require('../apps/studio/server.js');
    return reuseProjectVoice(id,process.env.FABRICA_WORKFLOW_REUSE_VOICE,JSON.parse(process.env.FABRICA_WORKFLOW_VOICE_HASHES));
   }
   core.stageAudits.assertStageAuditGate({projectId:id,stage:'research',purpose:'voice',cfg});
   return studioRequest('/api/smart-blueprint',{
    projectId:id, resume:action==='retry'||process.env.FABRICA_WORKFLOW_RESUME==='1',
    ...(opts['text-file']?{text:fs.readFileSync(opts['text-file'],'utf8')}:{}),
   });
  };
  // Each CLI process loads its own alignment model. Release it before admitting a second
  // calibration on small machines, without serializing authors, renders or critics.
  const constrained=require('node:os').totalmem()<=8*1024**3;
  output(await (constrained ? require('../packages/core/file-lock.cjs').withFileLock(
   path.join(cfg.projectsRoot,'.voice-prepare.lock'),
   {cfg,action:'voice.prepare',timeoutMs:30*60*1000,initialDelayMs:250,maxDelayMs:1000},prepare,
  ) : prepare()));
 }
 else if(group==='voice'&&['scene','update-scene'].includes(action)){
  const id=required('project');
  const sceneNum=Number(required('scene'));
  const copyText=typeof opts.copy==='string'?opts.copy:(opts['text-file']?fs.readFileSync(opts['text-file'],'utf8'):undefined);
  const payload={projectId:id,sceneNumber:sceneNum,...(copyText!==undefined?{copy:copyText}:{}),...(typeof opts.emotion==='string'?{emotion:opts.emotion}:{}),...(opts.duration!==undefined?{durationSec:Number(opts.duration)}:{})};
  const updated=await studioRequest('/api/smart-blueprint/scene-emotion',payload);
  const st=core.status(id);
  output({ok:updated.status==='ready',status:updated.status,projectId:id,sceneNumber:sceneNum,updatedSceneTiming:updated.updatedSceneTiming||null,voiceTiming:st.voiceTiming||null,scenes:st.flow.scenes.map(s=>({scene:s.scene,duration:s.duration,speechEndSec:s.speechEndSec,tailSeconds:s.tailSeconds,tailOk:s.tailOk,copy:s.copy}))});
 }
 else if(group==='flow'&&action==='accounts'){
  const {defaultId,accounts}=flowAccounts.listAccounts();
  output({defaultId,accounts:accounts.map(({id,email,backup,flow:{prepared,sessionStatus,cooldownActive,creditBalance}})=>
   ({id,email,backup,prepared,sessionStatus,cooldownActive,creditBalance}))});
 }
 else if(group==='flow'&&action==='add-account'){
  const accountId=flowAccounts.registerAccount({email:required('email'),backup:Boolean(opts.backup)});
  output({ok:true,accountId});
 }
 else if(group==='flow'&&action==='default-account'){
  const accountId=flowAccounts.updateAccount({id:required('account'),makeDefault:true});
  output({ok:true,accountId});
 }
 else if(group==='flow'&&action==='backup-account'){
  const enabled=required('enabled');
  if(!['true','false'].includes(enabled))throw new Error('--enabled debe ser true o false.');
  const accountId=flowAccounts.updateAccount({id:required('account'),backup:enabled==='true'});
  output({ok:true,accountId});
 }
 else if(group==='flow'&&action==='login')output(await flow.loginFlowAccount({accountId:opts.account,email:opts.email,timeoutSec:opts['timeout-sec']!==undefined?Number(opts['timeout-sec']):300}));
 else if(group==='flow'&&action==='account')output(await flow.inspectFlowAccount({accountId:opts.account,verifyLive:Boolean(opts.verify),headed:Boolean(opts.headed)}));
 else if(group==='flow'&&action==='support'){
  const {runSupport}=require('../packages/core/flow/support.cjs');
  output(await runSupport(required('project'),required('request')));
 }
 else if(group==='flow'&&action==='partition'){
  const id=required('project');
  const dir=core.episodeDirectory(core.context(id));
  if(!dir)throw new Error('Falta el episodio activo.');
  const file=path.join(dir,'data','presenter.json');
  if(fs.realpathSync(file)!==file)throw new Error('Plan de presentador enlazado.');
  const {applyPresenterPlan}=require('../apps/studio/server.js');
  output(applyPresenterPlan(id,core.read(file)));
 }
 else if(group==='flow'&&action==='prepare'){
  const id=required('project');
  const req=core.prepareFlow(id,{allFlow:Boolean(opts['all-flow'])});
  output(opts.verbose?req:compactFlowPrepareOutput(req));
 }
 else if(group==='flow'&&action==='status'){
  const fl=core.status(required('project')).flow;
  output(opts.verbose?fl:compactFlowStatusOutput(fl));
 }
 else if(group==='flow'&&action==='reset')output(core.resetProjectFlow(required('project')));
 else if(group==='flow'&&action==='collect'){
  const id=required('project');
  const scene=opts.scene!==undefined?Number(required('scene')):null;
  const result=await flow.runProjectFlow(id,{accountId:opts.account,scene,visualFallback:true,collectOnly:true,headed:Boolean(opts.headed)}).catch(error=>{
   if(!flowProviderBlocker(error,id))throw error;
   return {ok:false,projectId:id,flowAccount:error.flowAccount,flowBlocker:{code:error.code,reason:error.message},
    completedScenes:error.completedScenes||[],candidateScenes:error.candidateScenes||[],pendingScenes:error.pendingScenes||[]};
  });
  output({...result,flowStatus:compactFlowStatusOutput(core.status(id).flow)});
 }
 else if(group==='flow'&&action==='run'){
  const id=required('project');
  const visualFallback=Boolean(opts['visual-fallback']);
  const retryPresenter=Boolean(opts['retry-presenter']);
  if(retryPresenter&&(!visualFallback||!opts.montage||opts.force)){
   throw new Error('--retry-presenter requiere --visual-fallback --montage y conserva las tomas vigentes.');
  }
  const scene=opts.scene!==undefined?Number(opts.scene):null;
  if(visualFallback&&(!opts.montage||opts['allow-missing'])){
   throw new Error('--visual-fallback requiere --montage y aplica su propia política de clips faltantes.');
  }
  const pipelineEnabled=Boolean(opts.montage)&&!opts['dry-run']&&process.env.VOZ_CIRO_DISABLE_FLOW_MONTAGE_PIPELINE!=='1';
  const precomputedPromises=new Map();
  const committedPrecomputedScenes=new Set();
  const cleanupUncommittedPrecomputed=(prepared)=>{
   if(!prepared)return;
   for(const name of [prepared.outVideoFileName,prepared.outRetimingFileName,prepared.origVideoFileName]){
    if(name){try{fs.rmSync(path.join(cfg.studioData,path.basename(name)),{force:true});}catch{}}
   }
  };
  let pipelineRuntime=null;
  let activePrecompute=0;
  const precomputeQueue=[];
  const pumpPrecompute=()=>{
   while(activePrecompute<2&&precomputeQueue.length>0){
    const job=precomputeQueue.shift();
    activePrecompute+=1;
    Promise.resolve()
     .then(()=>job.run())
     .then(job.resolve,job.reject)
     .finally(()=>{activePrecompute-=1;pumpPrecompute();});
   }
  };
  const enqueuePrecompute=(rec)=>{
   if(!rec?.file||!Number.isFinite(Number(rec.scene)))return;
   const scNum=Number(rec.scene);
   if(!pipelineRuntime)pipelineRuntime=getMontageRuntime();
   const clipAbs=core.resolveFile(rec.file);
   const p=new Promise((resolve,reject)=>{
    precomputeQueue.push({
     run:()=>pipelineRuntime.montageService.prepareSceneSync({
      projectId:id,
      targetScene:scNum,
      videoFilePath:clipAbs,
      videoFileName:path.basename(clipAbs),
      preferLatestTake:true,
     }),
     resolve,
     reject,
    });
    pumpPrecompute();
   });
   // A failed speculative sync is retried by the normal montage path. Handle
   // rejection now, while Flow may still be generating the other takes.
   precomputedPromises.set(scNum,p.catch(()=>null));
  };
  try{
   const flowRes=await flow.runProjectFlow(id,{
    scene,
    accountId:opts.account,
    // Manual runs also reserve before clicking and recover uncertain submissions.
    // Only --visual-fallback authorizes the CLI to replace missing takes below.
    visualFallback:true,
    retryPresenter,
    allFlow:Boolean(opts['all-flow']),
    verifyDialogue:opts['no-verify-dialogue']?false:(opts['verify-dialogue']?true:undefined),
    antiSubtitles:Boolean(opts['anti-subtitles']),
    headed:Boolean(opts.headed),
    dryRun:Boolean(opts['dry-run']),
    keepWorkerWarm:Boolean(opts.montage)&&!opts['dry-run'],
    ...(pipelineEnabled?{
     onPhaseCStart:()=>{
      if(!pipelineRuntime)pipelineRuntime=getMontageRuntime();
      pipelineRuntime.phoneticWorker.warmupPhoneticWorkerAsync().catch(()=>{});
     },
     onSceneRegistered:enqueuePrecompute,
    }:{}),
   }).catch(error=>{
    if(!visualFallback||opts['dry-run']||!flowProviderBlocker(error,id))throw error;
    return {
     ok:false,projectId:id,flowAccount:error.flowAccount,flowBlocker:{code:error.code,reason:error.message},
     completedScenes:error.completedScenes||[],pendingScenes:error.pendingScenes||[],
     ...(error.timing?{timing:error.timing}:{}),
    };
   });
   if(opts.montage&&!opts['dry-run']){
    const precomputedByScene=new Map();
    if(precomputedPromises.size>0){
     const entries=[...precomputedPromises.entries()];
     const settled=await Promise.allSettled(entries.map(([,p])=>p));
     for(let i=0;i<entries.length;i++){
      if(settled[i].status==='fulfilled'&&settled[i].value){
       precomputedByScene.set(entries[i][0],settled[i].value);
      }
     }
    }
    let productionResult=null;
    let emptyTrack=null;
    if(visualFallback){
     const request=core.prepareFlow(id,{visualFallback:true,dryRun:true});
     const blocker=flowRes.flowBlocker||(retryPresenter?null:request.flowBlocker);
     const repairScene=opts['anti-subtitles']&&scene!==null?scene:null;
     const replacement=flowRes.completedScenes?.some(row=>row.scene===repairScene);
     const pending=flowRes.pendingScenes||[];
     const terminal=pending.filter(row=>row.fallbackEligible===true);
     const unresolved=pending.filter(row=>row.fallbackEligible!==true);
     if(unresolved.length){
      throw Object.assign(new Error('Flow devolvió errores sin resolución visual autorizada.'),{pendingScenes:unresolved});
     }
     const prior=(request.visualFallbackScenes||[]).filter(row=>scene===null||row.scene===scene);
     const candidates=new Map([...prior,...terminal].map(row=>[row.scene,row]));
     if(blocker){
      for(const spec of request.scenes){
       if(scene!==null&&spec.scene!==scene)continue;
       if(spec.status!=='ready'||(spec.scene===repairScene&&!replacement)){
        if(!candidates.has(spec.scene))candidates.set(spec.scene,{scene:spec.scene,...blocker});
       }
      }
     }
     const fallbackInput=[...candidates.values()];
     const visualFallbackScenes=fallbackInput.length||blocker
      ?core.acceptFlowVisualFallback(id,{scenes:fallbackInput,blocker,invalidateScene:replacement?null:repairScene})
      :request.visualFallbackScenes;
     productionResult={
      ok:true,
      flowOutcome:blocker&&visualFallbackScenes.length?'unavailable':visualFallbackScenes.length?'partial':'complete',
      visualFallbackScenes,
      ...(blocker?{flowBlocker:blocker}:{}),
     };
     if(request.storyPartition?.presenterVersion===1 && scene===null && !opts.verbose &&
        request.scenes.every(s=>visualFallbackScenes.some(f=>f.scene===s.scene))){
      // The director already covers the entire picture. Do not encode a black master.
      emptyTrack={ok:true,skipped:true,fileName:null,scenes:[],missingVideoScenes:request.scenes.map(s=>s.scene)};
     }else if(retryPresenter&&!flowRes.completedScenes?.length){
      // A previous process may have saved a late take just before exiting.
      // Only merge again if a previously missing appearance now has all its clips.
      const episode=core.episodeDirectory(core.context(id));
      const plan=core.read(path.join(episode,'data','presenter.json'));
      const ready=new Set(request.scenes.filter(s=>s.status==='ready').map(s=>s.scene));
      if(!plan.appearances.some(a=>a.status==='substituted'&&a.scenes?.length&&a.scenes.every(n=>ready.has(n)))){
       emptyTrack={ok:true,skipped:true,fileName:null,scenes:[],missingVideoScenes:visualFallbackScenes.map(s=>s.scene)};
      }
     }
    }
    if(productionResult||flowRes.ok||opts['allow-missing']){
     const montageRes=emptyTrack||await runMontagePipeline(id,{
      allowMissing:Boolean(opts['allow-missing']),
      force:Boolean(opts.force),
      preserveEpisode:retryPresenter,
      precomputedByScene:precomputedByScene.size>0?precomputedByScene:null,
      verbose:Boolean(opts.verbose),
     });
     for(const row of montageRes.autoSyncedScenes||[])committedPrecomputedScenes.add(Number(row.scene));
     output({...flowRes,...productionResult,montage:montageRes,
      ...(productionResult?{flowStatus:compactFlowStatusOutput(core.status(id).flow)}:{}),
     });
    }else{
     process.exitCode=1;
     output({...flowRes,montage:{ok:false,skipped:true,reason:'Quedan escenas pendientes en Flow; reintenta flow run o pasa --allow-missing.'}});
    }
   }else{
    output(flowRes);
   }
  }finally{
   if(precomputedPromises.size>0){
    const entries=[...precomputedPromises.entries()];
    const settled=await Promise.allSettled(entries.map(([,p])=>p)).catch(()=>[]);
    for(let i=0;i<entries.length;i++){
     if(!committedPrecomputedScenes.has(entries[i][0])&&settled[i]?.status==='fulfilled'&&settled[i].value){
      cleanupUncommittedPrecomputed(settled[i].value);
     }
    }
   }
   if(pipelineRuntime){
    try{pipelineRuntime.phoneticWorker.shutdownPhoneticWorker();}catch{}
   }
  }
 }
 else if(group==='flow'&&action==='register')output(core.registerFlow(required('project'),{scene:required('scene'),file:required('file'),remoteUrl:opts['remote-url'],remoteProject:opts['remote-project'],attempt:opts.attempt||1}));
 else if(group==='montage'&&action==='run')output(await runMontagePipeline(required('project'),{allowMissing:Boolean(opts['allow-missing']),force:Boolean(opts.force),verbose:Boolean(opts.verbose)}));
 else if(group==='montage'&&action==='sync'){
  const id=required('project');
  const {montageService,phoneticWorker}=getMontageRuntime();
  const release=core.lock(id,'montage.sync');
  try{
   if(opts.all){
    const plan=montageService.inspectMontagePlan(id);
    const readyCount=plan.pendingSyncScenes.length+plan.syncedScenes.length;
    if(readyCount===0&&!opts['allow-missing']&&plan.visualBodyScenes.length===0){
     throw new Error('No hay clips de Flow listos registrados en 02-flow/ para sincronizar.');
    }
    const syncOut=await montageService.syncPendingScenes(id,{
     plan,
     force:Boolean(opts.force),
    });
    const scenes=syncOut.results.map(r=>({
     scene:r.escena,
     takeId:r.take?.takeId||null,
     fluidezPct:r.take?.fluidezPct??null,
     errorResidualMs:r.take?.errorResidualMs??null,
     omisionesCount:r.take?.omisionesCount??0,
     mandatoryVisualWindowsCount:r.take?.mandatoryVisualWindowsCount??0,
     syncedVideoFileName:r.syncedVideoFileName,
    }));
    const missingFlowScenes=[...plan.missingFlowScenes,...plan.missingVideoScenes].map(s=>s.scene);
    output(opts.verbose?{ok:true,projectId:id,syncedCount:scenes.length,skippedUpToDateCount:opts.force?0:plan.syncedScenes.length,scenes,missingFlowScenes,timing:syncOut.timing,ciroCacheHits:syncOut.ciroCacheHits}:{ok:true,projectId:id,syncedCount:scenes.length,skippedUpToDateCount:opts.force?0:plan.syncedScenes.length,scenes,missingFlowScenes,timing:syncOut.timing});
   }else{
    const scene=Number(required('scene'));
    const flowRelFile=opts.file?null:core.status(id).flow.scenes.find(s=>s.scene===scene)?.file;
    if(!opts.file&&!flowRelFile){
     throw new Error(`No hay clip de Flow registrado para la escena ${scene}. Indica --file <clip.mp4> o ejecuta flow run primero.`);
    }
    const clip=opts.file?path.resolve(opts.file):core.resolveFile(flowRelFile);
    if(!fs.existsSync(clip)||!fs.statSync(clip).isFile()){
     throw new Error(`El clip de video no existe en disco: ${clip}`);
    }
    const inWorkspace=[path.resolve(cfg.projectsRoot),path.resolve(cfg.studioData)].some(r=>clip.startsWith(r+path.sep));
    const singleRes=await montageService.syncSingleScene({
     projectId:id,
     targetScene:scene,
     videoFileName:path.basename(clip),
     ...(inWorkspace?{videoFilePath:clip}:{videoBuffer:fs.readFileSync(clip)}),
    });
    output(opts.verbose?singleRes:{ok:true,projectId:id,scene:singleRes.escena,takeId:singleRes.take?.takeId||null,fluidezPct:singleRes.take?.fluidezPct??null,errorResidualMs:singleRes.take?.errorResidualMs??null,omisionesCount:singleRes.take?.omisionesCount??0,mandatoryVisualWindowsCount:singleRes.take?.mandatoryVisualWindowsCount??0,syncedVideoFileName:singleRes.syncedVideoFileName});
   }
  }finally{
   release();
   try{phoneticWorker.shutdownPhoneticWorker();}catch{}
  }
 }
 else if(group==='assets'){
  const resolveAssetProjectId=()=>{
   if(typeof opts.project==='string'&&core.telemetry.isValidProjectId(opts.project))return opts.project;
   if(typeof opts.episode==='string')return core.telemetry.findProjectIdByEpisodeId(opts.episode);
   if(typeof opts.out==='string'){const p=core.telemetry.resolveProjectIdFromOutPath(opts.out);if(p)return p;}
   if(typeof opts['out-dir']==='string'){const p=core.telemetry.resolveProjectIdFromOutPath(opts['out-dir']);if(p)return p;}
   if(typeof opts['out-ts']==='string'){const p=core.telemetry.resolveProjectIdFromOutPath(opts['out-ts']);if(p)return p;}
   return null;
  };
  const assetProjId=action==='search-commons'?null:resolveAssetProjectId();
  const assetStep=assetProjId?core.telemetry.beginProjectStep(assetProjId,{stage:'assets',stepKey:`assets.${action}`,label:`Preparando activo (${action})`,detail:typeof opts.out==='string'?path.basename(opts.out):''}):null;
  try{
  if(action==='search-commons'){
   const {searchCommonsMedia}=await import('../packages/postproduccion/scripts/commons-search.mjs');
   output(await searchCommonsMedia({query:required('query'),kind:typeof opts.kind==='string'?opts.kind:'video',limit:opts.limit?Number(opts.limit):8,minWidth:opts['min-width']?Number(opts['min-width']):720}));
  }
  else if(action==='geo'){
   const {buildGeoCartography}=await import('../packages/postproduccion/scripts/geo-cartography.mjs');
   const outFile=typeof opts.out==='string'?path.resolve(opts.out):null;
   const outTsFile=typeof opts['out-ts']==='string'?path.resolve(opts['out-ts']):null;
   if(!outFile&&!outTsFile)throw new Error('Indica --out <archivo.svg> y/o --out-ts <archivo.ts>.');
   const built=await buildGeoCartography({
    countries:required('countries'),
    projection:typeof opts.projection==='string'?opts.projection:'equirect-cos',
    fit:typeof opts.fit==='string'?opts.fit:'760x540',
    simplifyPx:opts.simplify!==undefined?Number(opts.simplify):1.1,
    hubs:typeof opts.hubs==='string'?opts.hubs:'',
    mode:typeof opts.mode==='string'?opts.mode:'auto',
    includeTerritories:Boolean(opts['include-territories']),
    stroke:typeof opts.stroke==='string'?opts.stroke:'#E6EAF2',
    fill:typeof opts.fill==='string'?opts.fill:'rgba(230,234,242,0.08)',
    outFile,
    outTsFile,
   });
   output(built);
  }
  else if(action==='fetch-brand'){
   const {fetchBrandSvg,fetchBrandsBatch}=await import('../packages/postproduccion/scripts/fetch-brand.mjs');
   if(typeof opts.brands==='string'){
    const outDir=path.resolve(required('out-dir'));
    const batch=await fetchBrandsBatch({
     brands:opts.brands,
     outDir,
     variant:typeof opts.variant==='string'?opts.variant:'auto',
     color:typeof opts.color==='string'?opts.color:null,
     verifyTransparency:!opts['skip-transparency-check'],
     strict:Boolean(opts.strict),
    });
    output({...batch,outDir:core.relative(outDir)});
   }else{
    const outFile=path.resolve(required('out'));
    const fetched=await fetchBrandSvg({
     brand:required('brand'),
     variant:typeof opts.variant==='string'?opts.variant:'auto',
     color:typeof opts.color==='string'?opts.color:null,
     outFile,
     verifyTransparency:!opts['skip-transparency-check'],
    });
    output(fetched);
   }
  }
  else if(action==='fetch-video'){
   const outFile=path.resolve(required('out'));
   const {fetchPublicVideo}=await import('../packages/postproduccion/scripts/fetch-video.mjs');
   const fetched=await fetchPublicVideo({
    url:typeof opts.url==='string'?opts.url:undefined,
    file:typeof opts.file==='string'?opts.file:undefined,
    outFile,
    startSec:opts.start!==undefined?Number(opts.start):0,
    durationSec:opts.duration!==undefined?Number(opts.duration):10,
    fps:opts.fps!==undefined?Number(opts.fps):24,
    fit:typeof opts.fit==='string'?opts.fit:'hd',
   });
   output(fetched);
  }
  else if(action==='capture-web'){
   if((typeof opts.url==='string')===(typeof opts['html-file']==='string'))throw new Error('Indica exactamente --url o --html-file.');
   const outFile=path.resolve(required('out')),captureArgs=['--out',outFile];
   if(typeof opts.url==='string')captureArgs.push('--url',opts.url);
   if(typeof opts['html-file']==='string')captureArgs.push('--html-file',path.resolve(opts['html-file']));
   for(const q of multiOpts.quote??[])captureArgs.push('--quote',q);
   if(typeof opts.claim==='string')captureArgs.push('--claim',opts.claim);
   if(typeof opts.style==='string')captureArgs.push('--style',opts.style);
   if(typeof opts.width==='string')captureArgs.push('--width',opts.width);
   if(typeof opts.height==='string')captureArgs.push('--height',opts.height);
   if(typeof opts.scale==='string')captureArgs.push('--scale',opts.scale);
   const captured=JSON.parse(await core.runNode(path.join(cfg.engineRoot,'scripts/capture-web.mjs'),captureArgs,{capture:true}));
   output(captured);
  }
  else if(action==='fetch-image'){
   const outFile=path.resolve(required('out'));
   const target=typeof opts.target==='string'?opts.target:'largest';
   const {fetchPublicImage}=await import('../packages/postproduccion/scripts/fetch-image.mjs');
   const fetched=await fetchPublicImage({url:typeof opts.url==='string'?opts.url:undefined,file:typeof opts.file==='string'?opts.file:undefined,outFile,target});
   let result=fetched;
   if(opts.cutout){
    const {cutoutPersonAsset,parseBoxOption}=await import('../packages/postproduccion/scripts/person-cutout.mjs');
    const stickerBorderPx=opts['sticker-border']!==undefined?Number(opts['sticker-border']):0;
    const toneGrade=typeof opts.tone==='string'?opts.tone:null;
    const box=parseBoxOption(typeof opts.box==='string'?opts.box:undefined);
    const cut=await cutoutPersonAsset(outFile,outFile,{target,box,stickerBorderPx,toneGrade});
    result={...fetched,...cut,file:outFile};
   }
   output(result);
  }
  else if(action==='cutout'){
   const inFile=path.resolve(required('in')),outFile=path.resolve(required('out'));
   fs.mkdirSync(path.dirname(outFile),{recursive:true});
   const {smartCutoutAsset,parseBoxOption}=await import('../packages/postproduccion/scripts/person-cutout.mjs');
   const mode=typeof opts.mode==='string'?opts.mode:'auto';
   const target=typeof opts.target==='string'?opts.target:'largest';
   const paddingPx=opts.pad!==undefined?Number(opts.pad):(mode==='illustration'?16:4);
   const trim=opts['no-trim']?false:true;
   const toSvgFile=typeof opts['to-svg']==='string'?path.resolve(opts['to-svg']):null;
   const stickerBorderPx=opts['sticker-border']!==undefined?Number(opts['sticker-border']):0;
   const toneGrade=typeof opts.tone==='string'?opts.tone:null;
   const box=parseBoxOption(typeof opts.box==='string'?opts.box:undefined);
   const cutout=await smartCutoutAsset(inFile,outFile,{mode,target,box,paddingPx,stickerBorderPx,toneGrade,trim,toSvgFile});
   output({file:outFile,...cutout});
  }
  else if(action==='cutout-video'){
   const {runCutoutStill,runCutoutVideo,parseCutoutRangesOption,SAFE_CUTOUT_TAIL_PAD_SEC}=await import('../packages/postproduccion/scripts/cutout-video.mjs');
   let epDir=null;
   let inFile=typeof opts.in==='string'?path.resolve(opts.in):null;
   if(typeof opts.episode==='string'){
    epDir=path.join(cfg.episodesRoot,opts.episode);
    if(!inFile)inFile=path.join(epDir,'source/raw.mp4');
   }else if(typeof opts.project==='string'){
    const pCtx=core.context(opts.project);
    const epId=core.resolveCanonicalEpisodeId(opts.project,{ctx:pCtx,cfg})||pCtx.manifest?.episodeId||null;
    if(epId)epDir=path.join(cfg.episodesRoot,epId);
    if(!inFile){
     const epRaw=epDir?path.join(epDir,'source/raw.mp4'):null;
     const montageVideo=pCtx.session?.finalVideo?.fileName?core.studioFile(pCtx.session.finalVideo.fileName):null;
     inFile=epRaw&&fs.existsSync(epRaw)?epRaw:montageVideo;
    }
   }
   if(!inFile)throw new Error('Indica --project <id>, --episode <id> o --in <archivo.mp4>.');
   const rawOut=required('out');
   const resolveUnderEpisode=Boolean(epDir&&!path.isAbsolute(rawOut)&&!rawOut.startsWith('projects/')&&!rawOut.startsWith('./')&&!rawOut.startsWith('../'));
   const outFile=resolveUnderEpisode?path.resolve(epDir,rawOut):path.resolve(rawOut);
   if(resolveUnderEpisode&&!outFile.startsWith(path.resolve(epDir)+path.sep)){
    throw new Error(`cutout-video: --out (${rawOut}) no puede salir del directorio del episodio.`);
   }
   const rawManifestOut=typeof opts['manifest-out']==='string'&&opts['manifest-out'].trim()?opts['manifest-out'].trim():null;
   const resolveManifestUnderEp=Boolean(rawManifestOut&&epDir&&!path.isAbsolute(rawManifestOut)&&!rawManifestOut.startsWith('projects/')&&!rawManifestOut.startsWith('./')&&!rawManifestOut.startsWith('../'));
   const manifestOutFile=rawManifestOut?(resolveManifestUnderEp?path.resolve(epDir,rawManifestOut):path.resolve(rawManifestOut)):null;
   if(resolveManifestUnderEp&&manifestOutFile&&!manifestOutFile.startsWith(path.resolve(epDir)+path.sep)){
    throw new Error(`cutout-video: --manifest-out (${rawManifestOut}) no puede salir del directorio del episodio.`);
   }
   const hasStill=opts['still-at-sec']!==undefined;
   const hasRanges=opts.ranges!==undefined;
   const hasSingleRange=opts['start-sec']!==undefined||opts.start!==undefined||opts['end-sec']!==undefined||opts.end!==undefined;
   if(hasStill&&(hasRanges||hasSingleRange)){
    throw new Error('cutout-video: --still-at-sec no puede combinarse con --ranges, --start-sec ni --end-sec.');
   }
   if(hasRanges&&hasSingleRange){
    throw new Error('cutout-video: --ranges no puede combinarse con --start-sec ni --end-sec.');
   }
   if(hasRanges&&(typeof opts.ranges!=='string'||opts.ranges.trim()==='')){
    throw new Error('cutout-video: --ranges requiere una lista CSV "inicio-fin,..." ej. "0-3.2,16.1-18.8".');
   }
   if(hasStill&&(typeof opts['still-at-sec']!=='string'||opts['still-at-sec'].trim()==='')){
    throw new Error('cutout-video: --still-at-sec requiere un tiempo numérico en segundos.');
   }
   const preserveTimelineOpt=opts['no-preserve-timeline']?false:(opts['preserve-timeline']?true:undefined);
   const quality=typeof opts.quality==='string'?opts.quality:'balanced';
   const result=hasStill
    ?await runCutoutStill({
      inputPath:inFile,
      outputPath:outFile,
      stillAtSec:opts['still-at-sec'],
      quality,
      ...(opts.despill!==undefined?{despill:Number(opts.despill)}:{}),
      ...(opts['edge-choke']!==undefined?{edgeChoke:Number(opts['edge-choke'])}:{}),
      ...(opts['feather-radius']!==undefined?{featherRadius:Number(opts['feather-radius'])}:{}),
     })
    :await runCutoutVideo({
      inputPath:inFile,
      outputPath:outFile,
      ...(manifestOutFile?{manifestOut:manifestOutFile}:{}),
      ...(hasRanges
       ?{ranges:parseCutoutRangesOption(opts.ranges)}
       :{
         startSec:opts['start-sec']!==undefined?Number(opts['start-sec']):(opts.start!==undefined?Number(opts.start):0),
         endSec:opts['end-sec']!==undefined?Number(opts['end-sec']):(opts.end!==undefined?Number(opts.end):undefined),
        }),
      tailPadSec:opts['tail-pad-sec']!==undefined?Number(opts['tail-pad-sec']):SAFE_CUTOUT_TAIL_PAD_SEC,
      ...(epDir?{upstreamContextPath:path.join(epDir,'data/upstream-context.json')}:{}),
      ...(preserveTimelineOpt!==undefined?{preserveTimeline:preserveTimelineOpt}:{}),
      quality,
      ...(opts.ema!==undefined?{ema:Number(opts.ema)}:{}),
      ...(opts.despill!==undefined?{despill:Number(opts.despill)}:{}),
      ...(opts['edge-choke']!==undefined?{edgeChoke:Number(opts['edge-choke'])}:{}),
      ...(opts['feather-radius']!==undefined?{featherRadius:Number(opts['feather-radius'])}:{}),
      ...(opts.crf!==undefined?{crf:Number(opts.crf)}:{}),
     });
   if(!result.ok&&result.supported!==false){
    throw new Error(`cutout-video falló (${result.reason??'unknown'}): ${result.stderr??''}`.trim());
   }
   const relOut=epDir&&outFile.startsWith(path.resolve(epDir)+path.sep)?path.relative(epDir,outFile).replaceAll(path.sep,'/'):null;
   output({...result,...(relOut?{relativeOutPath:relOut}:{})});
  }
  else if(action==='slice-atlas'){
   const {slicePropAtlas}=await import('../packages/postproduccion/scripts/slice-atlas.mjs');
   const sliced=await slicePropAtlas({
    inputFile:required('in'),
    cols:Number(required('cols')),
    rows:Number(required('rows')),
    names:required('names'),
    outDir:required('out-dir'),
    paddingPx:opts.pad!==undefined?Number(opts.pad):8,
    minPropPx:opts['min-px']!==undefined?Number(opts['min-px']):undefined,
    tolerance:opts.tolerance!==undefined?Number(opts.tolerance):null,
    stickerBorderPx:opts['sticker-border']!==undefined?Number(opts['sticker-border']):0,
    toneGrade:typeof opts.tone==='string'?opts.tone:null,
   });
   output(sliced);
  }
  else throw new Error(`Acción assets desconocida: ${action}`);
  if(assetStep)core.telemetry.endProjectStep(assetStep,{status:'ok'});
  }catch(assetErr){if(assetStep)core.telemetry.endProjectStep(assetStep,{status:'failed',detail:assetErr.message});throw assetErr;}
 }
 else if(group==='audit'){
  const projectId=required('project');
  if(action==='prepare'){
   output(await core.stageAudits.prepareStageAuditPacket({
    projectId,
    stage:required('stage'),
    episodeId:typeof opts.episode==='string'?opts.episode:null,
    cfg,
   }));
  }else if(action==='seal'){
   const stageName=required('stage');
   const release=core.lock(projectId,'audit.seal');
   try{
    output(core.stageAudits.sealStageAuditVerdict({
     projectId,
     stage:stageName,
     verdictFile:typeof opts.verdict==='string'?opts.verdict:null,
     episodeId:typeof opts.episode==='string'?opts.episode:null,
     cfg,
    }));
   }finally{release();}
  }else if(action==='status'){
   output({
    ok:true,
    projectId,
    stageAudits:core.stageAudits.getProjectStageAudits(projectId,{
     episodeId:typeof opts.episode==='string'?opts.episode:null,
     cfg,
    }),
   });

  }else throw new Error('Auditoría desconocida');
 }
 else if(group==='stage'){
  const id=required('project');
  if(!core.telemetry.isValidProjectId(id))throw new Error(`Proyecto inválido para telemetría en vivo: ${id}`);
  if(action==='start'||action==='update'){
   const stage=required('stage');
   if(!core.telemetry.STAGES.includes(stage))throw new Error(`Etapa inválida: "${stage}". Usa: ${core.telemetry.STAGES.join(', ')}.`);
   const tel=core.telemetry.setStageActivity(id,{
    stage,
    label:typeof opts.label==='string'?opts.label:undefined,
    detail:typeof opts.detail==='string'?opts.detail:undefined,
    ttlSec:opts['ttl-sec']!==undefined?Number(opts['ttl-sec']):undefined,
    force:Boolean(opts.force),
   });
   output({ok:true,projectId:id,action,stage,activeOp:tel?.activeOp||null,activeOps:tel?.activeOps||{}});
  }else if(action==='stop'||action==='clear'){
   const tel=core.telemetry.clearStageActivity(id,{
    stage:typeof opts.stage==='string'?opts.stage:null,
    status:typeof opts.status==='string'?opts.status:'ok',
    detail:typeof opts.detail==='string'?opts.detail:undefined,
    force:Boolean(opts.force),
   });
   output({ok:true,projectId:id,action:'stop',activeOp:tel?.activeOp||null,activeOps:tel?.activeOps||{}});
  }else{
   throw new Error(`Acción stage desconocida: ${action||'(vacía)'}. Usa start, update o stop.`);
  }
 }
 else if(group==='editorial'){
  if(action==='context'){
   const literalInputText=typeof opts['input-file']==='string'
    ?fs.readFileSync(path.resolve(opts['input-file']),'utf8')
    :null;
   const detailPreview=typeof opts.topic==='string'
    ?opts.topic.slice(0,90)
    :(literalInputText?literalInputText.split(/\r?\n/)[0].slice(0,90):'');
   if(typeof opts.project==='string'&&core.telemetry.isValidProjectId(opts.project)){
    core.telemetry.setStageActivity(opts.project,{
     stage:'research',
     label:'Investigando tema, fuentes y redactando guion (Etapa 0)',
     detail:detailPreview,
    });
   }
   const ctxOut=core.editorial.buildEditorialContext({
    projectId:typeof opts.project==='string'?opts.project:null,
    minutes:opts.minutes!==undefined?Number(opts.minutes):null,
    pillar:typeof opts.pillar==='string'?opts.pillar:null,
    topic:typeof opts.topic==='string'?opts.topic:null,
    inputText:literalInputText,
    fromRadar:Boolean(opts.radar||opts['refresh-radar']),
    sync:Boolean(opts.sync),
   },{cfg});
   if(opts.radar||opts['refresh-radar']){
    const radarRes=await core.radar.runEditorialRadar({
     refresh:Boolean(opts['refresh-radar']),
     pillar:typeof opts.pillar==='string'?opts.pillar:null,
     limit:18,
    },{cfg});
    ctxOut.radar={
     generatedAt:radarRes.generatedAt,
     fromCache:radarRes.fromCache,
     mode:radarRes.mode,
     stats:radarRes.stats,
     opportunities:radarRes.opportunities.map(it=>({
      title:it.title,
      pillar:it.pillar,
      lang:it.lang,
      sourceKind:it.sourceKind,
      channelName:it.channelName,
      url:it.url,
      views:it.views??null,
      outlierRatio:it.outlierRatio??null,
      velocityRatio:it.velocityRatio??null,
      points:it.points??null,
      stars:it.stars??null,
      spanishGap:it.spanishSaturation?.verdict||null,
      finalScore:it.finalScore,
     })),
    };
   }else{
    const cachedDigest=core.radar.readCompactRadarDigest({pillar:typeof opts.pillar==='string'?opts.pillar:null,limit:15},{cfg});
    if(cachedDigest)ctxOut.radar=cachedDigest;
   }
   output(ctxOut);
  }else if(action==='radar'){
   output(await core.radar.runEditorialRadar({
    refresh:Boolean(opts.refresh),
    pillar:typeof opts.pillar==='string'?opts.pillar:null,
    lang:typeof opts.lang==='string'?opts.lang:null,
    limit:opts.limit!==undefined?Number(opts.limit):25,
    maxAgeDays:opts['max-age-days']!==undefined?Number(opts['max-age-days']):null,
    includeDuplicates:Boolean(opts['include-duplicates']),
   },{cfg}));
  }else if(action==='inspect-video'){
   output(await core.radar.inspectYouTubeVideo({
    url:typeof opts.url==='string'?opts.url:null,
    videoId:typeof opts['video-id']==='string'?opts['video-id']:null,
    refresh:Boolean(opts.refresh),
   },{cfg}));
  }else if(action==='set-youtube-key'){
   output(await core.radar.saveYouTubeApiKeyToDotEnv(required('key'),{
    verify:!opts['no-verify'],
   },{cfg}));
  }else if(action==='check-duplicate'){
   output(core.editorial.checkTopicDuplication({
    title:required('title'),
    thesis:typeof opts.thesis==='string'?opts.thesis:'',
    pillar:typeof opts.pillar==='string'?opts.pillar:'',
    keyTerms:typeof opts.terms==='string'?opts.terms:'',
    examplesUsed:typeof opts.examples==='string'?opts.examples:'',
    excludeProjectId:typeof opts['exclude-project']==='string'?opts['exclude-project']:null,
   },{cfg}));
  }else if(action==='list'){
   const registry=core.editorial.readRegistry({cfg});
   const rotation=core.editorial.suggestNextPillar({cfg});
   output({ok:true,totalTopics:registry.topics.length,updatedAt:registry.updatedAt,recommendedPillar:rotation.recommendedPillar?.id||null,pillarBalance:rotation.rankedPillars.map(p=>({id:p.id,name:p.name,totalVideos:p.totalVideos,cooldownActive:p.cooldownActive,priorityScore:p.priorityScore})),topics:registry.topics});
  }else if(action==='sync-history'){
   output(core.editorial.syncRegistryFromWorkspaceAndDelivery({cfg}));
  }else if(action==='samples'){
   const samples=core.editorial.readVoiceSamples({cfg});
   output({ok:true,dir:core.editorial.resolveEnv({cfg}).voiceSamplesDir,count:samples.length,samples:samples.map(s=>({id:s.id,fileName:s.fileName,file:s.file,bytes:s.bytes}))});
  }else if(action==='add-sample'){
   const text=typeof opts.file==='string'?fs.readFileSync(path.resolve(opts.file),'utf8'):required('text');
   output(core.editorial.addVoiceSample({title:required('title'),text,notes:typeof opts.notes==='string'?opts.notes:'',slug:typeof opts.slug==='string'?opts.slug:null},{cfg}));
  }else{
   throw new Error(`Acción editorial desconocida: ${action||'(vacía)'}. Usa context, radar, inspect-video, set-youtube-key, check-duplicate, list, sync-history, samples o add-sample.`);
  }
 }
 else if(group==='research'){
  if(!['status','promote','save'].includes(action)){
   throw new Error(`Acción research desconocida: ${action||'(vacía)'}. Usa save, status o promote.`);
  }
  const id=required('project');
  if(action==='status'){
   const ctx=core.context(id);
   output({ok:true,projectId:id,projectName:ctx.project.name,research:core.editorial.readProjectResearch(id,{currentScriptText:ctx.project.scriptText||'',cfg})});
  }else if(action==='promote'){
   output(core.editorial.promoteProjectResearchToVoice(id,{cfg}));
  }else if(action==='save'){
   const briefPath=path.resolve(required('brief'));
   const researchPath=opts.research ? path.resolve(required('research')) : null;
   const scriptPath=path.resolve(required('script'));
   const brief=JSON.parse(fs.readFileSync(briefPath,'utf8'));
   const researchMarkdown=researchPath ? fs.readFileSync(researchPath,'utf8') : '';
   const scriptText=fs.readFileSync(scriptPath,'utf8');
   output(core.editorial.saveProjectResearch(id,{
    brief,
    researchMarkdown,
    scriptText,
    allowOverlap:Boolean(opts['allow-overlap']),
    allowDurationDrift:Boolean(opts['allow-duration-drift']),
   },{cfg}));
  }
 }
 else if(!group||['help','--help','-h'].includes(group))console.log(help);
 else throw new Error(`Comando desconocido.\n${help}`);
}catch(error){
 if(error?.childPrintedJson===true){
  process.exitCode=1;
 }else{
  console.error(JSON.stringify({error:{
   message:error.message,
   ...(error.flowAccount?{flowAccount:error.flowAccount}:{}),
   ...(error.code?{code:error.code}:{}),
   ...(error.pendingScenes?{pendingScenes:error.pendingScenes}:{}),
   ...(error.details&&(error.code==='REPAIR_INVALID'||error.code==='STORY_REPAIR_INVALID'||Array.isArray(error.details.errors)||Array.isArray(error.details.diagnostics))?{details:error.details}:{}),
  }},null,2));
  process.exitCode=1;
 }
}
