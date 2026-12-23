'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const cfg=require('./config.cjs');
const {FLOW_PRESENTER_SPEC}=require('./flow/profile.cjs');
const {canRetryPresenterAttempt}=require('./flow/recovery.cjs');
const fileLock=require('./file-lock.cjs');
const telemetryModule=require('./telemetry.cjs');
const editorial=require('./editorial.cjs');
const visualStyles=require('./visual-styles.cjs');
const radar=require('./radar.cjs');
const stageAudits=require('./stage-audits.cjs');
const sceneTiming=require('../../apps/studio/lib/scene-timing.js');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,child)=>child&&typeof child==='object'&&!Array.isArray(child)?Object.fromEntries(Object.keys(child).sort().map(key=>[key,child[key]])):child);
const FILE_HASH_CACHE=new Map();
function fileHash(file){
 const real=fs.realpathSync(file);
 const st=fs.statSync(real,{bigint:true});
 if(st.size>=65536n){
  const cached=FILE_HASH_CACHE.get(real);
  if(cached&&cached.size===st.size&&cached.mtimeNs===st.mtimeNs&&cached.ctimeNs===st.ctimeNs&&cached.ino===st.ino)return cached.sha256;
  const sha256=hash(fs.readFileSync(real));
  if(FILE_HASH_CACHE.size>=4096)FILE_HASH_CACHE.clear();
  FILE_HASH_CACHE.set(real,{size:st.size,mtimeNs:st.mtimeNs,ctimeNs:st.ctimeNs,ino:st.ino,sha256});
  return sha256;
 }
 return hash(fs.readFileSync(real));
}
function unwrapPlainScriptText(raw){
 if(typeof raw!=='string')return '';
 const trimmed=raw.trim();
 if(!trimmed.startsWith('{'))return trimmed;
 try{
  const parsed=JSON.parse(trimmed);
  if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&Array.isArray(parsed.escenas)&&!Array.isArray(parsed.clips)&&!Array.isArray(parsed.bloques)){
   const joined=parsed.escenas.map(s=>String(s?.copy_original??s?.copy??s?.texto??'').replace(/\s+/g,' ').trim()).filter(Boolean).join(' ');
   if(joined)return joined;
  }
 }catch{}
 return trimmed;
}
const read=(file,fallback=null)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):fallback;
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode});};
function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=`${file}.${crypto.randomUUID()}.pending`;try{fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});fs.renameSync(tmp,file);}finally{fs.rmSync(tmp,{force:true});}}
function projectDir(id){if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id))fail('Identificador inválido.',400);return path.join(cfg.projectsRoot,id);}
const manifestFile=id=>path.join(projectDir(id),'manifest.json');
const relative=file=>path.relative(cfg.root,file).split(path.sep).join('/');
function resolveFile(file){const target=path.resolve(cfg.root,file);if(!target.startsWith(cfg.projectsRoot+path.sep))fail('Archivo fuera de las producciones.',400);if(fs.existsSync(target)&&!fs.realpathSync(target).startsWith(fs.realpathSync(cfg.projectsRoot)+path.sep))fail('Enlace de archivo fuera de las producciones.',400);return target;}
function studioFile(name){if(typeof name!=='string'||path.basename(name)!==name)fail('Nombre de archivo inválido.');return path.join(cfg.studioData,name);}
function list(){return read(path.join(cfg.studioData,'projects.json'),[]).map(p=>({id:p.id,name:p.name}));}
function context(id){
 const project=read(path.join(cfg.studioData,'projects.json'),[]).find(p=>p.id===id);if(!project)fail('Producción no encontrada.',404);
 const stamp=(project.masterWavFileName||'').replace(/^tts_voz_ciro_1x_fiel_/,'').replace(/^tts_voz_ciro_/,'').replace(/\.wav$/,'');
 const blueprint=project.jsonFileName?read(studioFile(project.jsonFileName),{}):{};
 const session=stamp?read(studioFile(`session_meta_${stamp}.json`),{}):{};
 const revision=session.revision||stamp;if(revision&&!/^[a-zA-Z0-9_.:-]{1,160}$/.test(revision)||revision==='.'||revision==='..')fail('Revisión inválida.');
 const inputHash=hash(JSON.stringify({revision,script:project.scriptText||'',voice:project.voiceId||'',blueprint,master:project.masterWavFileName&&fs.existsSync(studioFile(project.masterWavFileName))?fileHash(studioFile(project.masterWavFileName)):null}));
 const manifest=read(manifestFile(id),{schemaVersion:1,id,name:project.name,revision,flow:{scenes:[]},render:{status:'pending'}});
 return {project,blueprint,session,revision,inputHash,manifest};
}
function save(id,manifest){atomic(manifestFile(id),manifest);}
const pidAlive=fileLock.pidAlive;
const telemetry=telemetryModule.createTelemetry({cfg,pidAlive});
function validateAllowedReadPath(file){
 if(typeof file!=='string'||!file.trim())fail('Ruta de archivo inválida.',400);
 const target=path.isAbsolute(file)?path.resolve(file):path.resolve(cfg.root,file);
 const roots=[path.resolve(cfg.projectsRoot),path.resolve(cfg.deliveryDir)].filter(Boolean);
 const matchedRoot=roots.find(r=>target.startsWith(r+path.sep));
 if(!matchedRoot)fail('Archivo fuera de las producciones o entregas.',400);
 if(fs.existsSync(target)){
  const realTarget=fs.realpathSync(target),realRoot=fs.realpathSync(matchedRoot);
  if(!realTarget.startsWith(realRoot+path.sep))fail('Enlace de archivo fuera de las producciones o entregas.',400);
 }
 return target;
}
function lock(id,action,reservation){return lockFile(path.join(projectDir(id),'.operation.lock'),action,reservation);}
function lockFile(file,action,reservation){
 return fileLock.acquireFileLockSync(file,{
  cfg,
  action,
  timeoutMs:1500,
  reservation:reservation||null,
  expectedReservationAction:'render.start',
  reservationMessage:'La reserva de render ya no está vigente.',
  busyMessage:'Hay una operación activa en esta producción.',
 });
}
function voiceStatus(ctx){
 const calibration=ctx.project.calibration;
 if(calibration&&calibration.status!=='ready')return calibration.status||'pending';
 if(calibration?.fingerprint&&calibration.fingerprint!==hash(JSON.stringify([ctx.project.scriptText||'',ctx.project.voiceId||''])))return 'stale';
 return ctx.project.masterWavFileName&&fs.existsSync(studioFile(ctx.project.masterWavFileName))?'ready':ctx.project.masterWavFileName?'stale':'pending';
}
function sessionFingerprint(ctx){return hash(JSON.stringify({revision:ctx.session.revision||ctx.session.masterWavFileName,scenes:(ctx.blueprint.escenas||[]).map(s=>[s.escena,s.copy,s.duracion_seg,s.voice_id,s.needsFlow===false?null:ctx.session.selectedTakeByScene?.[String(s.escena)]])}));}
function montageStatus(ctx){
 const final=ctx.session.finalVideo;if(!final?.fileName)return 'pending';
 if(voiceStatus(ctx)!=='ready'||!fs.existsSync(studioFile(final.fileName)))return 'stale';
 if(final.fingerprint&&final.fingerprint!==sessionFingerprint(ctx))return 'stale';
 const allCount=(ctx.blueprint.escenas||[]).length;
 const flowCount=(ctx.blueprint.escenas||[]).filter(s=>s&&s.needsFlow!==false).length;
 if(final.scenesIncluded&&final.scenesIncluded.length!==allCount&&final.scenesIncluded.length!==flowCount)return 'stale';
 return 'ready';
}
function episodeDirectory(ctx){const id=ctx.manifest.episodeId;if(!id)return null;if(!/^[a-z0-9][a-z0-9-]{0,79}$/.test(id))fail('Identificador de episodio inválido.');return resolveFile(relative(path.join(cfg.episodesRoot,id)));}
const FLOW_FIXED_VISUAL_BLOCK_EN=`Static medium waist-up shot (9:16 vertical, eye-level 2.2m, 35mm, constant sharp focus). Framed waist to 15% headroom above hair, keeping shoulders, upper arms, elbows, forearms, and naturally gesturing hands well inside the center frame with clear side margins. Preserve exact saved face, glasses, hair, and black t-shirt with direct eye contact.`;
const FLOW_HOOK_VISUAL_PRESETS_EN=Object.freeze({
 'lean-in':`Intimate medium close-up chest-up shot (9:16 vertical, eye-level 1.7m, 50mm, constant sharp focus). Already speaking immediately from frame 0 as the presenter subtly leans forward toward the lens with conspiratorial energy, keeping shoulders and expressive hands cleanly inside the frame. Preserve exact saved face, glasses, hair, and black t-shirt with eyes clearly open and steady direct eye contact from frame 0.`,
 'angle-34':`Dynamic three-quarter medium waist-up shot (9:16 vertical, eye-level 2.1m, 35mm, constant sharp focus). Torso angled 20 degrees off-axis with face and eyes already locked straight onto the camera while speaking immediately from frame 0 with confident hand gestures well inside clear side margins. Preserve exact saved face, glasses, hair, and black t-shirt with eyes clearly open and steady direct eye contact from frame 0.`,
 'cutout-bust-ready':`Crisp clean medium chest-up shot (9:16 vertical, eye-level 1.9m, 50mm, constant sharp focus) composed specifically for clean alpha subject segmentation. Already speaking immediately from frame 0 with centered shoulders, generous dark side margins, 15% headroom, lively facial micro-expressions, and compact hand gestures kept close to chest height without crossing out of frame. Preserve exact saved face, glasses, hair, and black t-shirt with eyes clearly open and steady direct eye contact from frame 0.`,
});
function resolveFlowVisualBlockEn(scene={},options={}){
 if(scene.framingHint==='full-action'){
  return 'One continuous vertical shot. Preserve his saved appearance and keep his face and lips clearly visible. '+
   'Frame his torso, forearms and hands with room for movement. Engage his hands, body and gaze from the first stressed words. '+
   'Maintain the intended negative space. Keep the set empty and free of graphic effects.';
 }
 if(scene.direction?.acting)return 'One continuous vertical shot. Keep his face and lips clearly visible.';
 const scNum=Number(scene?.escena??scene?.scene??(Number.isFinite(Number(options?.idx))?Number(options.idx)+1:0));
 if(scNum!==1)return FLOW_FIXED_VISUAL_BLOCK_EN;
 const rawPreset=String(options?.hookCameraPreset??scene?.hookCameraPreset??'').trim().toLowerCase();
 if(rawPreset&&rawPreset!=='default'&&Object.prototype.hasOwnProperty.call(FLOW_HOOK_VISUAL_PRESETS_EN,rawPreset)){
  return FLOW_HOOK_VISUAL_PRESETS_EN[rawPreset];
 }
 return FLOW_FIXED_VISUAL_BLOCK_EN;
}
const FLOW_VOCAL_PROFILE_EN='Neutral Latin American Spanish (Peru), warm clear baritone, crisp articulation including tech brand names, exact lip-sync, steady 1.0x cadence.';
const FLOW_BACKGROUND_COLOR={name:'dark matte warm charcoal-espresso studio',hex:'#1A1512',accentHex:'#8B6220'};
const FLOW_TECH_DARK_BACKGROUND_COLOR={name:'modern electric cyan-indigo',hex:'#0B1224',accentHex:'#00E5FF'};
const FLOW_TECH_DARK_BACKDROP_BLOCK_EN='Dark midnight-indigo (#0B1224) seamless studio backdrop with soft diffused electric cyan (#00E5FF) and subtle violet (#6366F1) ambient gradient glow behind the presenter. Soft neutral frontal key light on his face and arms, with clean subtle neutral rim light on hair and shoulders so his black wardrobe separates cleanly from the backdrop.';
const FLOW_FIXED_BACKDROP_BLOCK_EN='Dark matte charcoal-espresso (#1A1512) seamless studio backdrop with very subtle deep warm amber-bronze (#6B4B1A) vignette falloff behind the shoulders (strictly dark low-key background, NEVER white, cream, or bright backdrop). Soft neutral-warm frontal key light flattering natural skin tone and glasses without harsh glare, plus clean subtle warm rim light on hair and shoulders so the black t-shirt separates cleanly from the dark studio backdrop.';
const FLOW_DEFAULT_STUDIO_BACKDROP_EN=FLOW_FIXED_BACKDROP_BLOCK_EN;
const FLOW_MAX_SAFE_BACKDROP_LUMA=0.22;
function hexRelativeLuma(hex){
 const m=/^#?([0-9a-f]{6})$/i.exec(String(hex||'').trim());
 if(!m)return null;
 const r=parseInt(m[1].slice(0,2),16)/255;
 const g=parseInt(m[1].slice(2,4),16)/255;
 const b=parseInt(m[1].slice(4,6),16)/255;
 return 0.2126*r+0.7152*g+0.0722*b;
}
function isForbiddenLightBackdropPrompt(text){
 const s=String(text||'').toLowerCase();
 return /\b(white|pure white|bright white|light gray|off-white|pastel|bright cream|beige|ivory|blanco|claro)\s+(studio\s+)?(paper\s+)?backdrop\b/.test(s);
}
function extractVisualStyleIdFromStory(storyRaw){
 const m=String(storyRaw||'').match(/^-\s*\*\*Estilo\s+visual:\*\*\s*([a-z0-9_-]+)/im);
 return m?m[1].trim().toLowerCase():visualStyles.getDefaultStyleId(cfg);
}
function resolveFlowBackdropForStyle(visualStyleId, pinnedStyle=null){
 const styleId=String(visualStyleId||visualStyles.getDefaultStyleId(cfg)).trim().toLowerCase();
 if(styleId==='tech-dark'||styleId==='obsidian'||styleId==='cyber'){
  return {
   styleId,
   mode:'dark-matte-tech',
   colorName:FLOW_TECH_DARK_BACKGROUND_COLOR.name,
   colorHex:FLOW_TECH_DARK_BACKGROUND_COLOR.hex,
   accentHex:FLOW_TECH_DARK_BACKGROUND_COLOR.accentHex,
   promptEn:FLOW_TECH_DARK_BACKDROP_BLOCK_EN,
  };
 }
 try{
  const packFile=path.join(visualStyles.getVisualStylesRoot(cfg),styleId,'style.json');
  if(pinnedStyle||fs.existsSync(packFile)){
   const spec=pinnedStyle||JSON.parse(fs.readFileSync(packFile,'utf8'));
   const pb=spec?.presenterBackdrop;
   if(pb&&typeof pb==='object'&&typeof pb.colorHex==='string'&&typeof pb.promptEn==='string'&&pb.promptEn.trim()){
    const luma=hexRelativeLuma(pb.colorHex);
    const maxLuma=typeof pb.maxBackdropLuma==='number'&&Number.isFinite(pb.maxBackdropLuma)?Math.min(FLOW_MAX_SAFE_BACKDROP_LUMA,pb.maxBackdropLuma):FLOW_MAX_SAFE_BACKDROP_LUMA;
    if(luma!==null&&luma<=maxLuma&&!isForbiddenLightBackdropPrompt(pb.promptEn)){
     return {
      styleId,
      mode:String(pb.mode||'dark-matte-warm'),
      colorName:String(pb.colorName||FLOW_BACKGROUND_COLOR.name),
      colorHex:pb.colorHex.trim(),
      accentHex:typeof pb.accentHex==='string'&&pb.accentHex.trim()?pb.accentHex.trim():FLOW_BACKGROUND_COLOR.accentHex,
      promptEn:pb.promptEn.trim(),
     };
    }
   }
  }
 }catch{}
 return {
  styleId,
  mode:'dark-matte-warm',
  colorName:FLOW_BACKGROUND_COLOR.name,
  colorHex:FLOW_BACKGROUND_COLOR.hex,
  accentHex:FLOW_BACKGROUND_COLOR.accentHex,
  promptEn:FLOW_FIXED_BACKDROP_BLOCK_EN,
 };
}
function presenterProfile(episode){
 // A free/reference style can be authored in parallel with Flow. Only the
 // frozen style pack is available at the time of the first request.
 const style=read(path.join(episode,'data/style-pack/style.json'))||{};
 return {settings:FLOW_PRESENTER_SPEC,backdrop:resolveFlowBackdropForStyle(style.id||'free',style)};
}
const FLOW_EMOTION_ACTING_EN={normal:'Warm, natural, confident energy.',susurrando:'Quiet, confidential close-mic hush with subtle restrained hand gestures.',triste:'Somber, reflective tone with measured phrasing and open, steady eye contact.',alegre:'Warm, genuine smiling energy with open hand gestures.',riendo:'Brief natural chuckle at entry and amused, lighthearted smile.',gritando:'Firm, urgent projection with decisive, emphatic hand gestures.'};
function formatFlowSpokenDialogue(rawCopy){
 return String(rawCopy||'')
  .replace(/\\(["'«»“”])/g,'$1')
  .replace(/["«»“”]+/g,'')
  .replace(/\bIA\b/g,'i a')
  .replace(/\s+/g,' ')
  .replace(/\s+([.,;:!?])/g,'$1')
  .trim();
}
function normalizeFlowTokens(text){
 return String(text||'')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g,'')
  .toLowerCase()
  .replace(/[^a-z0-9ñ]+/g,' ')
  .trim()
  .split(/\s+/)
  .filter(Boolean);
}
function containsTokenSubsequence(haystack,needle){
 if(!needle.length||needle.length>haystack.length)return false;
 for(let i=0;i<=haystack.length-needle.length;i++){
  let ok=true;
  for(let j=0;j<needle.length;j++){
   if(haystack[i+j]!==needle[j]){ok=false;break;}
  }
  if(ok)return true;
 }
 return false;
}
function sanitizeFlowEmphasisForCopy(emphasisList,sceneCopy,{maxItems=3}={}){
 if(!Array.isArray(emphasisList)||!emphasisList.length)return [];
 const rawCopy=String(sceneCopy||'').trim();
 const copyTokenSets=rawCopy
  ?[normalizeFlowTokens(rawCopy),normalizeFlowTokens(formatFlowSpokenDialogue(rawCopy))]
  :[];
 const seen=new Set();
 const out=[];
 for(const item of emphasisList){
  const cleaned=String(item||'')
   .replace(/^["'«“]+|["'»”]+$/g,'')
   .replace(/\s+/g,' ')
   .replace(/[.,;:]+$/,'')
   .trim();
  if(!cleaned||cleaned.length>42)continue;
  const toks=normalizeFlowTokens(cleaned);
  if(!toks.length||toks.length>4)continue;
  if(copyTokenSets.length){
   const spokenToks=normalizeFlowTokens(formatFlowSpokenDialogue(cleaned));
   const matched=copyTokenSets.some(
    ct=>containsTokenSubsequence(ct,toks)||(spokenToks.length>0&&containsTokenSubsequence(ct,spokenToks)),
   );
   if(!matched)continue;
  }
  const key=toks.join(' ');
  if(seen.has(key))continue;
  seen.add(key);
  out.push(cleaned);
  if(out.length>=maxItems)break;
 }
 return out;
}
function extractOmittedPhraseForCopy(omittedWords,sceneCopy,{maxWords=6}={}){
 if(!Array.isArray(omittedWords)||!omittedWords.length)return '';
 const spoken=formatFlowSpokenDialogue(sceneCopy);
 if(!spoken)return '';
 const displayWords=spoken.split(/\s+/).filter(Boolean);
 const normWords=displayWords.map(w=>normalizeFlowTokens(w).join(''));
 const omittedNorm=omittedWords
  .flatMap(w=>normalizeFlowTokens(formatFlowSpokenDialogue(String(w||'').toUpperCase()==='IA'?'IA':w)))
  .filter(Boolean);
 if(!omittedNorm.length)return '';
 const omittedSet=new Set(omittedNorm);
 // 1. Prefer exact contiguous subsequence match of omittedNorm inside spoken dialogue
 if(omittedNorm.length<=maxWords&&omittedNorm.length<=normWords.length){
  for(let i=0;i<=normWords.length-omittedNorm.length;i++){
   let ok=true;
   for(let j=0;j<omittedNorm.length;j++){
    if(normWords[i+j]!==omittedNorm[j]){ok=false;break;}
   }
   if(ok){
    return displayWords.slice(i,i+omittedNorm.length).join(' ').replace(/^[¿¡.,;:!?]+|[.,;:!?]+$/g,'').trim();
   }
  }
 }
 // 2. Otherwise pick the longest contiguous run of omitted tokens present in spoken dialogue
 let bestStart=-1,bestLen=0,curStart=-1,curLen=0;
 for(let i=0;i<normWords.length;i++){
  if(normWords[i]&&omittedSet.has(normWords[i])){
   if(curStart<0)curStart=i;
   curLen+=1;
   if(curLen>bestLen){bestStart=curStart;bestLen=curLen;}
  }else{
   curStart=-1;curLen=0;
  }
 }
 if(bestStart>=0&&bestLen>0){
  const sliceLen=Math.min(bestLen,maxWords);
  return displayWords.slice(bestStart,bestStart+sliceLen).join(' ').replace(/^[¿¡.,;:!?]+|[.,;:!?]+$/g,'').trim();
 }
 return '';
}
function resolveSceneFlowDurationSec(ctx,scene,calBlock=null){
 const policy=ctx?.project?.calibration?.calibrationPolicy||ctx?.project?.calibration?.plan?.calibrationPolicy||{};
 const isInt4to15=Boolean(ctx?.blueprint?.storyPartition)||policy.policyVersion==='flow-int-4-15-v7'||policy.packingMode==='continuous-flow-int-4-15'||policy.durationProfileId==='flow_omni_4_15_int_v1';
 const minFloor=isInt4to15?4:3;
 const explicitFlowDur=Number(scene?.flow_duracion_seg??calBlock?.flow_duracion_seg);
 if(Number.isInteger(explicitFlowDur)&&explicitFlowDur>=minFloor&&explicitFlowDur<=15)return explicitFlowDur;
 const raw=Number(scene?.duracion_seg)||10;
 if(isInt4to15){
  const sliderOffset=Number.isFinite(Number(policy.flowSliderOffsetSec))?Number(policy.flowSliderOffsetSec):1;
  return Math.max(4,Math.min(15,Math.ceil(raw-1e-6)+sliderOffset));
 }
 return Math.max(3,Math.min(15,Math.ceil(raw-1e-6)));
}
function resolveSceneUnionNotes(scNum,uniones){
 if(!Array.isArray(uniones)||!uniones.length)return {entry:'',exit:''};
 const matchRef=(val,num)=>{if(Number(val)===num)return true;const m=String(val||'').trim().match(/^c?0*(\d+)$/i);return Boolean(m&&Number(m[1])===num);};
 const incoming=uniones.find(u=>u&&(matchRef(u.hacia,scNum)||(Array.isArray(u.entre_escenas)&&Number(u.entre_escenas[1])===scNum)));
 const outgoing=uniones.find(u=>u&&(matchRef(u.desde,scNum)||(Array.isArray(u.entre_escenas)&&Number(u.entre_escenas[0])===scNum)));
 const formatUnion=(u,dir)=>{
  if(!u)return '';
  const parts=[u.tipo?String(u.tipo).replace(/_/g,' '):'',u.relacion||'',u.continuidad_en||'',u.motivo_del_cambio_emocional||''].map(s=>String(s).trim()).filter(Boolean);
  return parts.length?`${dir} continuity: ${parts.join(' — ')}`:'';
 };
 return {entry:formatUnion(incoming,'Entry'),exit:formatUnion(outgoing,'Exit')};
}
function buildFlowPromptScaffoldEn(scene,blueprint,idx,total,options={}){
 const scNum=Number(scene?.escena??scene?.scene??(Number.isFinite(Number(idx))?Number(idx)+1:1));
 const emotion=String(options?.emotionOverride||scene.emocion_principal||scene.registro_voz||scene.emocion?.tipo||'normal').toLowerCase();
 const acting=FLOW_EMOTION_ACTING_EN[emotion]||FLOW_EMOTION_ACTING_EN.normal;
 const framingHint=String(scene.framingHint||scene.encuadre||'waist-up').toLowerCase();
 const framingExtra={
  'split-half':'Framing adaptation (split-half): Keep extra clean headroom above his hair and wider upper-torso margin for a clean horizontal split.',
  'cutout-bust':'Keep arm gestures close to the chest with clear separation between the silhouette and backdrop for the cutout.',
  'avatar-bottom':'Keep his entire head centered with steady direct eye contact. Use subtle facial expressions readable in a small portrait.',
 }[framingHint]||'';
 const styleBackdrop=options?.backdrop&&typeof options.backdrop==='object'&&typeof options.backdrop.promptEn==='string'
  ?options.backdrop
  :resolveFlowBackdropForStyle(options?.visualStyle||visualStyles.getDefaultStyleId(cfg));
 // Use the style's matte color without its cutout-specific staging in full shots.
 const background=typeof options?.backgroundColor==='string'&&options.backgroundColor.trim()&&!isForbiddenLightBackdropPrompt(`${options.backgroundColor.trim()} backdrop`)
  ?options.backgroundColor.trim():framingHint==='full-action'?styleBackdrop.colorHex:null;
 const customBg=background
  ?`Solid uniform dark matte ${background} seamless studio backdrop (strictly dark low-key, never white or light) behind the presenter with even, soft frontal studio lighting and clean edge separation around his hair, shoulders, and wardrobe.`
  :styleBackdrop.promptEn;
 const unions=resolveSceneUnionNotes(scNum,blueprint?.uniones);
 const detailParts=[acting];
 if(scene.emocion&&typeof scene.emocion==='object'){
  const intensity=scene.emocion.intensidad?`intensity: ${scene.emocion.intensidad}`:'';
  const intention=scene.emocion.intencion?`intention: ${scene.emocion.intencion}`:'';
  const extra=[intensity,intention].filter(Boolean).join(', ');
  if(extra)detailParts.push(`Performance nuance (${extra}).`);
 }
 const rawEmphasis=Array.isArray(options?.emphasisOverride)&&options.emphasisOverride.length
  ?options.emphasisOverride
  :(Array.isArray(scene.palabras_enfasis)?scene.palabras_enfasis:[]);
 const effectiveEmphasis=sanitizeFlowEmphasisForCopy(rawEmphasis,scene.copy);
 const emphasis=effectiveEmphasis.length?`Subtle vocal and gesture emphasis on: ${effectiveEmphasis.join(', ')}.`:'';
 const retryReason=String(options?.retryReason||'').trim();
 const omittedPhrase=retryReason==='internal_omission'
  ?extractOmittedPhraseForCopy(options?.omittedWords,scene.copy)
  :'';
 const omittedArticulation=omittedPhrase?`Articulate clearly: "${omittedPhrase}".`:'';
 const continuityNotes=[unions.entry,emphasis,omittedArticulation,unions.exit].filter(Boolean).join(' ');
 const sceneTag=`[Escena ${String(scNum).padStart(2,'0')}/${String(Math.max(1,Number(total)||1)).padStart(2,'0')}]`;
 const spokenDialogue=scene.direction?.acting?scene.copy:formatFlowSpokenDialogue(scene.copy);
 if(scene.direction?.acting){
  const alternate=retryReason==='alternate_performance'&&scene.direction.alternative;
  const performance=alternate||scene.direction.acting;
  const correction={
   no_lip_motion:'He visibly articulates the entire line on camera, including its last syllable. Keep his mouth in clear view.',
   tail_truncated:'Begin promptly and finish the entire line before reacting.',
   stutter_or_repetition:'Give the line once, without restarting.',
   internal_omission:'Articulate every word clearly, in order.',
  }[retryReason];
  return [
   `${FLOW_PRESENTER_SPEC.characterMention} ${sceneTag} speaks these exact words once in natural Peruvian Spanish: ${spokenDialogue}`,
   performance,correction,
   `Speak on camera for about ${scene.direction.spokenSec} seconds, then react silently. Clean studio voice only. No narration, music or text.`,
   resolveFlowVisualBlockEn(scene),framingExtra,customBg,
  ].filter(Boolean).join('\n\n');
 }
 const quoteDialogue=options?.quoteDialogue!==false&&process.env.FABRICA_FLOW_QUOTE_DIALOGUE!=='0';
 const dialogueText=quoteDialogue?`"${spokenDialogue}"`:spokenDialogue;
 const hookCameraPreset=scNum===1?String(options?.hookCameraPreset??scene.hookCameraPreset??'').trim().toLowerCase():'';
 const hasActiveHookPreset=Boolean(hookCameraPreset&&hookCameraPreset!=='default'&&Object.prototype.hasOwnProperty.call(FLOW_HOOK_VISUAL_PRESETS_EN,hookCameraPreset));
 const leadVerb=retryReason==='tail_truncated'
  ?'looks directly into the camera and speaks these exact words verbatim right away in natural Latin American Spanish:'
  :retryReason==='stutter_or_repetition'
   ?'looks directly into the camera and speaks these exact words verbatim in one smooth continuous pass in natural Latin American Spanish:'
   :retryReason==='internal_omission'
    ?'looks directly into the camera and speaks every single one of these exact words verbatim in exact order in natural Latin American Spanish:'
    :hasActiveHookPreset
     ?'looks directly into the camera and speaks these exact words verbatim right away in natural Latin American Spanish:'
     :'looks directly into the camera and speaks these exact words verbatim in natural Latin American Spanish:';
 const paceNote=retryReason==='tail_truncated'
  ?'Natural conversational pace starting right away so the final sentence finishes cleanly.'
  :retryReason==='stutter_or_repetition'
   ?'One smooth forward delivery from first word to last.'
   :retryReason==='internal_omission'
    ?'Steady, crisp conversational pace articulating every word completely.'
    :hasActiveHookPreset
     ?'Steady, natural conversational pace starting immediately on frame 0 with zero silent lead-in and clear articulation of every word and tech term.'
     :'Steady, natural conversational pace with clear articulation of every word and tech term.';
 const closeAction='After the last word, stays silent looking calmly at the camera.';
 const deliveryLine=[detailParts.join(' '),continuityNotes,paceNote,closeAction,'Clean voice only in a quiet studio room.'].filter(Boolean).join(' ');
 const visualBlock=resolveFlowVisualBlockEn(scene,{idx,hookCameraPreset:hasActiveHookPreset?hookCameraPreset:null});
 const antiSubtitlesExtra=(options?.burnedSubtitles===true||retryReason.includes('burned_subtitles'))
  ?'No captions, no subtitles, no on-screen text, no typography anywhere in frame.'
  :'';
 const visualLine=[visualBlock,framingExtra,customBg,antiSubtitlesExtra].filter(Boolean).join(' ');
 return [
  `${FLOW_PRESENTER_SPEC.characterMention} ${sceneTag} ${leadVerb} ${dialogueText}`,
  `Delivery: ${deliveryLine}`,
  `Visual: ${visualLine}`,
 ].filter(Boolean).join('\n\n');
}
function resolveTakeOrigVideoPath(take){
 if(!take)return null;
 if(typeof take.origVideoRelPath==='string'&&take.origVideoRelPath){
  try{const p=resolveFile(take.origVideoRelPath);if(fs.existsSync(p)&&fs.statSync(p).isFile())return p;}catch{}
 }
 if(typeof take.origVideoFileName==='string'&&take.origVideoFileName){
  try{const p=studioFile(take.origVideoFileName);if(fs.existsSync(p)&&fs.statSync(p).isFile())return p;}catch{}
 }
 return null;
}
const FLOW_QUALITY_REJECTION_CODES=Object.freeze(['FLOW_BURNED_SUBTITLES','FLOW_NO_SPEECH','FLOW_STUTTER_DETECTED','FLOW_DIALOGUE_REJECTED','FLOW_DIALOGUE_UNVERIFIED']);
function hasInvalidFlowClipValidation(validation){
 if(!validation||typeof validation!=='object')return false;
 if(validation.burnedInSubtitles===true||validation.lipMotion?.status==='static')return true;
 return validation.dialogue==='no_speech'||validation.dialogue==='stutter_detected';
}
function flowScenes(ctx){
 const allBpScenes=ctx.blueprint.escenas||[];
 const list=allBpScenes.filter(s=>s&&s.needsFlow!==false);

 const totalBlueprintScenes=allBpScenes.length;
 const dir=episodeDirectory(ctx);
 const profile=ctx.blueprint.storyPartition?.presenterProfile;
 const style=!profile&&dir?read(path.join(dir,'data/style.json'),{}):{};
 const styleBackdrop=profile?.backdrop||resolveFlowBackdropForStyle(style.id||visualStyles.getDefaultStyleId(cfg));
 return list.map((scene,idx)=>{
  const number=Number(scene.escena);const registered=(ctx.manifest.flow?.scenes||[]).filter(s=>s.scene===number&&s.inputHash===ctx.inputHash).at(-1);
  const registeredInvalid=hasInvalidFlowClipValidation(registered?.validation);
  const take=(ctx.session.takesByScene?.[String(number)]||[]).find(t=>t.takeId===ctx.session.selectedTakeByScene?.[String(number)]);
  const expectedRevision=ctx.session.sceneRevisions?.[String(number)]||ctx.session.revision;
  const origTakePath=resolveTakeOrigVideoPath(take);
  const origTakeSha=origTakePath?fileHash(origTakePath):null;
  const fromTake=origTakePath&&(!take.origVideoSha256||origTakeSha===take.origVideoSha256)&&(!expectedRevision||take.audioRevision===expectedRevision)&&(!registeredInvalid||origTakeSha!==registered?.sha256)?{file:relative(origTakePath),sha256:origTakeSha,status:'ready',source:'selected-take'}:null;
  const previous=(ctx.manifest.flow?.scenes||[]).filter(s=>s.scene===number).at(-1);
  const result=registered||fromTake||previous;
  const burned=Boolean(result?.validation?.burnedInSubtitles===true);
  const invalidValidation=hasInvalidFlowClipValidation(result?.validation);
  const available=result?.file&&fs.existsSync(resolveFile(result.file));
  const valid=!invalidValidation&&voiceStatus(ctx)==='ready'&&available&&Boolean(result.sha256)&&fileHash(resolveFile(result.file))===result.sha256&&(!result.inputHash||result.inputHash===ctx.inputHash);
  const explicitMissing=!valid&&registered?.status==='missing_video'&&registered?.inputHash===ctx.inputHash;
  const calScenes=Array.isArray(ctx.project.calibration?.scenes)?ctx.project.calibration.scenes:[];
  const calBlock=ctx.blueprint.storyPartition?null:((calScenes.find(cs=>Number(cs?.calibratedBlock?.bloque??cs?.sceneNumber)===number)||calScenes[number-1])?.calibratedBlock||null);
  const flowDurationSec=resolveSceneFlowDurationSec(ctx,scene,calBlock);
  const flowSpec={...FLOW_PRESENTER_SPEC,durationSec:flowDurationSec,backgroundMode:styleBackdrop.mode||'solid-color',backgroundColor:styleBackdrop.colorHex,visualStyle:styleBackdrop.styleId};
  const tv=scene?.tiempos_voz_seg&&typeof scene.tiempos_voz_seg==='object'?scene.tiempos_voz_seg:null;
  const speechStartSec=Number.isFinite(Number(calBlock?.inicio_voz_seg))
   ?Number(calBlock.inicio_voz_seg)
   :(Number.isFinite(Number(tv?.inicio_voz))?Number(tv.inicio_voz):null);
  const speechEndSec=Number.isFinite(Number(calBlock?.fin_voz_seg))
   ?Number(calBlock.fin_voz_seg)
   :(Number.isFinite(Number(tv?.fin_voz))?Number(tv.fin_voz):null);
  const wordCount=Number.isFinite(Number(calBlock?.palabras_finales))
   ?Number(calBlock.palabras_finales)
   :(Number.isFinite(Number(scene?.palabras_finales))?Number(scene.palabras_finales):String(scene.copy||'').trim().split(/\s+/).filter(Boolean).length);
  const tailGuide=speechEndSec!==null?sceneTiming.buildTailGuidance({endSeconds:speechEndSec,startSeconds:speechStartSec||0,targetSeconds:Number(scene.duracion_seg),wordCount}):null;
  const tailSeconds=Number.isFinite(Number(calBlock?.pausa_final_seg))
   ?Number(calBlock.pausa_final_seg)
   :(Number.isFinite(Number(tv?.pausa_final))?Number(tv.pausa_final):(tailGuide?tailGuide.tailSeconds:null));
  const tailOk=tailSeconds!==null?tailSeconds<=sceneTiming.MAX_TAIL_SECONDS:null;
  const tailStatus=calBlock?.tail_status||scene?.tail_status||(tailGuide?tailGuide.tailStatus:null);
  const suggestedAdjustment=calBlock?.ajuste_sugerido!==undefined
   ?calBlock.ajuste_sugerido
   :(scene?.ajuste_sugerido!==undefined?scene.ajuste_sugerido:(tailGuide?tailGuide.suggestedAdjustment:null));
  const baseEmotion=scene.emocion_principal||scene.registro_voz||'normal';
  const beatIds=Array.isArray(scene.sourceBeatIds)?scene.sourceBeatIds:[];

  const resolvedEmotion=baseEmotion;
  const resolvedEmphasis=scene.palabras_enfasis||[];
  const blueprintUnions=Array.isArray(ctx.blueprint?.uniones)?ctx.blueprint.uniones:[];
  const resolvedHookCameraPreset=number===1&&scene.hookCameraPreset&&Object.prototype.hasOwnProperty.call(FLOW_HOOK_VISUAL_PRESETS_EN,String(scene.hookCameraPreset).trim().toLowerCase())?String(scene.hookCameraPreset).trim().toLowerCase():null;
  return {scene:number,sceneTitle:scene.nombre_escena||null,copy:scene.copy,duration:scene.duracion_seg,flowDurationSec,speechStartSec,speechEndSec,tailSeconds,tailOk,tailStatus,wordCount,suggestedAdjustment,...(scene.direction?{direction:scene.direction}:{}),emotion:resolvedEmotion,palabrasEnfasis:resolvedEmphasis,emocionDetalle:scene.emocion||null,blueprintUnions,...(beatIds.length?{sourceBeatIds:beatIds}:{}),...(scene.storyMode?{storyMode:scene.storyMode}:{}),...(scene.framingHint?{framingHint:scene.framingHint}:{}),...(resolvedHookCameraPreset?{hookCameraPreset:resolvedHookCameraPreset}:{}),...(scene.sceneContentHash?{sceneContentHash:scene.sceneContentHash}:{}),...(scene.integerFitStatus?{integerFitStatus:scene.integerFitStatus}:{}),flowSpec,promptScaffoldEn:buildFlowPromptScaffoldEn(scene,ctx.blueprint,idx,totalBlueprintScenes,{emotionOverride:resolvedEmotion,emphasisOverride:resolvedEmphasis,speechStartSec,speechEndSec,flowDurationSec,visualStyle:styleBackdrop.styleId,backdrop:styleBackdrop,...(burned?{burnedSubtitles:true}:{}),...(resolvedHookCameraPreset?{hookCameraPreset:resolvedHookCameraPreset}:{})}),expectedName:scene.nombre_video||`${ctx.project.name}_${String(number).padStart(2,'0')}.mp4`,status:valid?'ready':explicitMissing?'missing_video':result?'stale':'pending',missingReason:explicitMissing?(registered.reason||null):null,missingCode:explicitMissing?(registered.code||null):null,file:valid?result?.file||null:null,sha256:valid?result?.sha256||null:null,remoteUrl:result?.remoteUrl||null,attempt:result?.attempt||null,validation:result?.validation||null,url:valid?`/api/fabrica/projects/${encodeURIComponent(ctx.project.id)}/file?kind=flow&scene=${number}`:null};
 });
}
function resolveCanonicalEpisodeId(projectId,options={}){
 const validEpId=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9-]{0,79}$/.test(v.trim())?v.trim():null;
 const explicit=validEpId(options?.explicitEpisodeId);
 if(explicit)return explicit;
 if(!projectId)return null;
 const effCfg=options?.cfg?{...cfg,...options.cfg}:cfg;
 const pid=String(projectId);
 const mFile=path.join(effCfg.projectsRoot,pid,'manifest.json');
 const manifest=options?.ctx?.manifest||(fs.existsSync(mFile)?read(mFile,null):null);
 const manifestEpId=validEpId(manifest?.episodeId);
 return manifestEpId;
}
function resolveProjectMediaFile(id,kind,{scene,sha}={}){
 const ctx=context(id);
 let record=null;
 if(kind==='preview'){
  const preview=previewState(ctx,episodeDirectory(ctx),voiceStatus(ctx),editorial.workflowRequest(id,{cfg}));
  if(preview.status==='pending')fail('Sin corte creativo.',404);
  if(preview.status!=='ready'||(sha&&sha!==preview.sha256))fail('El corte cambió. Actualiza el proyecto.',409);
  return {file:resolveFile(preview.file),sha256:preview.sha256,downloadName:editorial.slugifyTopic(ctx.project.name||id)+'.mp4'};
 }else if(kind==='opening'||kind==='animatic'){
  const dir=episodeDirectory(ctx);
  if(!dir)fail('Falta episodio',404);
  if(kind==='animatic'){
   const proof=read(path.join(dir,'data/animatic-approval.json'),{});
   const expected=proof.verdict?.candidates?.Animatic;
   if(sha&&sha!==expected)fail('El animático cambió. Actualiza el proyecto.',409);
   if(!proof.verdict?.pass||![2,3].includes(proof.verdict?.version)||proof.report?.sha256!==expected||
      !/^[a-f0-9]{64}$/.test(expected)|| !/^work\/reviews\/animatic-[a-f0-9]{64}-0-\d+\/candidate\.mp4$/.test(proof.candidate))fail('Falta animático aprobado',404);
   const candidate=validateAllowedReadPath(path.join(dir,proof.candidate));
   if(!fs.existsSync(candidate)||fs.realpathSync(candidate)!==path.join(fs.realpathSync(dir),proof.candidate)||fileHash(candidate)!==expected)fail('Animático caducado',404);
   return {file:candidate,sha256:expected};
  }
  const selected=read(path.join(dir,'work/selection.json'),{});
  const choice=selected.choice,expected=selected.candidates?.[choice];
  if(!selected.pass||!selected.reviewer||!['A','B'].includes(choice)||!/^[a-f0-9]{64}$/.test(expected))fail('Sin apertura seleccionada',404);
  const folder=validateAllowedReadPath(path.join(dir,'work/reviews'));
  for(const name of fs.readdirSync(folder)){
   if(!name.startsWith(choice+'-'))continue;
   const candidate=validateAllowedReadPath(path.join(folder,name,'candidate.mp4'));
   if(fs.existsSync(candidate)&&fs.realpathSync(candidate)===path.join(fs.realpathSync(dir),'work/reviews',name,'candidate.mp4')&&fileHash(candidate)===expected){
    return {file:candidate,sha256:expected};
   }
  }
  fail('Apertura caducada',404);
 }else if(kind==='final'){
  const dir=episodeDirectory(ctx);
  record=publication(ctx,dir,voiceStatus(ctx),editorial.workflowRequest(id,{cfg})).render;
  if(record.status==='ready'&&/^[a-f0-9]{64}$/.test(record.inputs)){
   const report=read(path.join(dir,reportPath(dir)),{});
   if(Number.isSafeInteger(report.frames)){
    const candidate=validateAllowedReadPath(path.join(dir,'work/reviews',`episode-${record.inputs}-0-${report.frames}`,'candidate.mp4'));
    record={...record,file:relative(candidate)};
   }
  }
  if(record.status!=='ready'||!record.url)fail('Sin entrega vigente.',404);
  if(sha&&sha!==record.sha256)fail('La entrega cambió. Actualiza el proyecto.',409);
 }else if(kind==='flow'){
  const sceneNum=Number(scene);
  if(!Number.isInteger(sceneNum)||sceneNum<1)fail('Archivo no encontrado.',404);
  if(voiceStatus(ctx)!=='ready')fail('Archivo no encontrado.',404);
  const bpScene=(ctx.blueprint.escenas||[]).find(s=>Number(s?.escena)===sceneNum);
  if(!bpScene||bpScene.needsFlow===false)fail('Archivo no encontrado.',404);
  const shaQuery=typeof sha==='string'?sha.trim().toLowerCase():'';
  if(shaQuery){
   if(!/^[0-9a-f]{8,64}$/.test(shaQuery))fail('Parámetro sha inválido.',400);
   const flowRows=ctx.manifest.flow?.scenes||[];
   const matchedCurrent=flowRows.filter(s=>s.scene===sceneNum&&s.inputHash===ctx.inputHash&&s.status!=='missing_video'&&s.file&&typeof s.sha256==='string'&&s.sha256.toLowerCase().startsWith(shaQuery)).at(-1);
   const matchedAny=matchedCurrent||flowRows.filter(s=>s.scene===sceneNum&&s.status!=='missing_video'&&s.file&&typeof s.sha256==='string'&&s.sha256.toLowerCase().startsWith(shaQuery)).at(-1);
   if(matchedAny){
    record=matchedAny;
   }else{
    const takes=ctx.session.takesByScene?.[String(sceneNum)]||[];
    for(const t of [...takes].reverse()){
     const p=resolveTakeOrigVideoPath(t);
     if(!p)continue;
     const tSha=(typeof t.origVideoSha256==='string'&&t.origVideoSha256?t.origVideoSha256:fileHash(p)).toLowerCase();
     if(tSha.startsWith(shaQuery)){
      record={file:relative(p),sha256:tSha};
      break;
     }
    }
   }
  }else{
   const registered=(ctx.manifest.flow?.scenes||[]).filter(s=>s.scene===sceneNum&&s.inputHash===ctx.inputHash&&s.status!=='missing_video'&&s.file).at(-1);
   if(registered){
    record=registered;
   }else{
    const take=(ctx.session.takesByScene?.[String(sceneNum)]||[]).find(t=>t.takeId===ctx.session.selectedTakeByScene?.[String(sceneNum)]);
    const expectedRevision=ctx.session.sceneRevisions?.[String(sceneNum)]||ctx.session.revision;
    const origPath=resolveTakeOrigVideoPath(take);
    if(origPath&&(!expectedRevision||take.audioRevision===expectedRevision)){
     record={file:relative(origPath),sha256:take?.origVideoSha256||null};
    }
   }
  }
 }else{
  fail('Archivo no encontrado.',404);
 }
 if(!record?.file)fail('Archivo no encontrado.',404);
 const file=resolveFile(record.file);
 if(!fs.existsSync(file)||!fs.statSync(file).isFile())fail('Archivo no encontrado.',404);
 if(record.sha256&&fileHash(file)!==record.sha256)fail('El archivo cambió; consulta de nuevo el estado.',409);
 return {file,sha256:record.sha256||null,downloadName:kind==='final'?editorial.slugifyTopic(ctx.project.name||id)+'.mp4':null};
}
function resolveProjectSpecialFile(id,kind){
 const ctx=context(id);
 if(kind==='research-md'||kind==='script-md'){
  const fileName=kind==='research-md'?'research.md':'script-draft.md';
  const target=validateAllowedReadPath(path.join(projectDir(id),'00-guion',fileName));
  if(!fs.existsSync(target)||!fs.statSync(target).isFile())fail('Archivo no encontrado.',404);
  return {file:target,contentType:'text/markdown; charset=utf-8',fileName};
 }
 if(!ctx.manifest.episodeId)fail('Archivo no encontrado.',404);
 const directory=episodeDirectory(ctx);
 if(!directory)fail('Archivo no encontrado.',404);
 if(kind==='cover'||kind==='tiktok-md'){
  const request=editorial.workflowRequest(id,{cfg});
  const name=kind==='cover'?'portada-tiktok.png':'descripcion.txt';
  const creative=ctx.manifest.preview?.tiktok?.files?.includes(name)
    &&previewState(ctx,directory,voiceStatus(ctx),request).status==='ready';
  if(!creative&&(ctx.manifest.preview||request?.delivery)&&!publication(ctx,directory,voiceStatus(ctx),request).render.url)
   fail('Sin entrega vigente.',404);
 }
 if(kind==='contact-sheet'){
  const target=validateAllowedReadPath(path.join(directory,'work/stills/audit_contact_sheet.jpg'));
  if(!fs.existsSync(target)||!fs.statSync(target).isFile())fail('Archivo no encontrado.',404);
  return {file:target,contentType:'image/jpeg',fileName:'audit_contact_sheet.jpg'};
 }
 if(kind==='cover'){
  const epCover=validateAllowedReadPath(path.join(directory,'output/portada-tiktok.png'));
  if(fs.existsSync(epCover)&&fs.statSync(epCover).isFile())return {file:epCover,contentType:'image/png',fileName:'portada-tiktok.png'};
  if(ctx.manifest.render?.deliveredCoverFile){
   const delCover=validateAllowedReadPath(ctx.manifest.render.deliveredCoverFile);
   if(fs.existsSync(delCover)&&fs.statSync(delCover).isFile())return {file:delCover,contentType:'image/png',fileName:'portada-tiktok.png'};
  }
  fail('Archivo no encontrado.',404);
 }
 if(kind==='tiktok-md'){
  const txt=validateAllowedReadPath(path.join(directory,'output/descripcion.txt'));
  if(fs.existsSync(txt)&&fs.statSync(txt).isFile())return {file:txt,contentType:'text/plain; charset=utf-8',fileName:'descripcion.txt'};
  const epMd=validateAllowedReadPath(path.join(directory,'output/tiktok.md'));
  if(fs.existsSync(epMd)&&fs.statSync(epMd).isFile())return {file:epMd,contentType:'text/markdown; charset=utf-8',fileName:'tiktok.md'};
  if(ctx.manifest.render?.deliveredMarkdownFile){
   const delMd=validateAllowedReadPath(ctx.manifest.render.deliveredMarkdownFile);
   if(fs.existsSync(delMd)&&fs.statSync(delMd).isFile())return {file:delMd,contentType:'text/markdown; charset=utf-8',fileName:'tiktok.md'};
  }
  fail('Archivo no encontrado.',404);
 }
 fail('Tipo de archivo desconocido.',400);
}

function reportPath(dir){
 return fs.existsSync(path.join(dir,'work/render.json'))?'work/render.json':'output/render.json';
}
function episodeOverview(id,dir,ready,creativeFiles){
 if(!dir)return null;
 const data=name=>read(path.join(dir,name),{})||{};
 const selected=data('work/selection.json'),style=data('data/style.json');
 const animatic=data('data/animatic-approval.json');
 const pack=data('data/style-pack/manifest.json');
 const cut=fs.existsSync(path.join(dir,'data/editorial.json'))?data('data/editorial.json'):
   animatic.verdict?.pass?data('work/animatic/editorial.json'):{};
 const appearances=data('data/presenter.json').appearances;
 const presenterAppearances=Array.isArray(appearances)?appearances.filter(Boolean).map(
  ({id,role,mode,side,startMs,endMs,scenes,status,reason,requestedMode})=>
   ({id,role,mode,side,startMs:cut.presenterCuts?.[id]?.startMs??startMs,endMs:cut.presenterCuts?.[id]?.endMs??endMs,scenes,status,reason,requestedMode})
 ):[];
 const report=ready?data(reportPath(dir)):{};
 const url=kind=>'/api/fabrica/projects/'+encodeURIComponent(id)+'/file?kind='+kind;
 const resource=(kind,...names)=>{
  for(const name of names){
   if(!ready&&!creativeFiles?.includes(name))continue;
   const stat=fs.lstatSync(path.join(dir,'output',name),{throwIfNoEntry:false});
   if(stat?.isFile())return url(kind)+'&v='+stat.mtimeMs;
  }
  return null;
 };
 const coverUrl=resource('cover','portada-tiktok.png'), tiktokMdUrl=resource('tiktok-md','descripcion.txt','tiktok.md');
 const guide=path.join(dir,'data/direction.md');
 const direction=fs.existsSync(guide)?fs.readFileSync(validateAllowedReadPath(guide),'utf8'):'';
 const reviews=Array.isArray(report.reviews)?report.reviews:[];
 const reads=reviews.flatMap(r=>{
   const groups=r.version>=3
     ? [['Sin sonido',r.blind?.visual],['Con audio',r.blind],['Crítica',r]]
     : [[null,r]];
   return groups.flatMap(([stage,source])=>Array.isArray(source?.videoReads)
     ? source.videoReads.map(({video,start,end,fps,frames,audio})=>{
       const label=video==='ReferenciaNarrativa'?'Referencia':video==='VozLimpia'?'Voz original':stage;
       return {start,end,fps,frames,audio,...(label?{stage:label}:{})};
     })
     : []);
 });
 const native=reads.length>0&&reviews.every(r=>r.videoNative&&r.audio);
 const rates=[...new Set(reads.filter(r=>r.frames>0).map(r=>r.fps))].sort((a,b)=>a-b);
 const mode=native
  ?'Video Understanding · '+reads.length+(reads.length===1?' consulta':' consultas')+' · '+rates.join(' / ')+' fps · audio'
  :reviews.every(r=>r.audio)?'Revisión anterior con imágenes y audio':'Revisión anterior con imágenes';
 const review=reviews.length?mode+' · '+report.lufs+' LUFS · '+report.truePeakDbtp+' dBTP':'';
 const videoReview=native?{
  observations:reviews.map(r=>[r.observations,r.comparison].filter(Boolean).join('\n')).join('\n'),
  blind:reviews[0]?.blind?.takeaway||null,
  checks:reviews[0]?.checks||null,
  reads,
  story:reviews.flatMap(r=>r.version===4?[
   ...(r.blind?.visual?.passages||[]).map(p=>({at:p.at,action:p.action,consequence:p.consequence})),
   ...(r.blind?.moments||[]).map(p=>({at:p.at,meaning:p.action,sound:p.sound})),
  ].sort((a,b)=>a.at-b.at):r.version===3&&Array.isArray(r.storyChecks)?r.storyChecks.map((item,i)=>{
   const seen=r.blind?.visual?.passages?.[i],heard=r.blind?.passages?.[i];
   return {at:item.at,idea:report.storyGoals?.[i]?.idea,action:seen?.action,consequence:seen?.consequence,
     meaning:heard?.meaning,evidence:item.evidence,sound:item.sound};
  }):[]),
 }:null;
 return {episodeId:path.basename(dir),direction,review,videoReview,presenterAppearances,
  styleVersion:pack.version||null,
  animaticUrl:animatic.verdict?.pass?url('animatic')+'&sha='+animatic.report?.sha256:null,
  animaticReading:animatic.verdict?.blind?.takeaway||null,
  openingUrl:!animatic.verdict&&selected.pass?url('opening')+'&sha='+selected.candidates?.[selected.choice]:null,
  style:style.name||'Libre',opening:selected.pass?selected.choice:null,
  presenter:data('data/brief.json').presenter??(selected.presenter===true),hasTimeline:fs.existsSync(path.join(dir,'data/editorial.json')),sequences:Array.isArray(cut.sequences)?cut.sequences:[],tracks:cut.tracks?.length||0,
  deliverables:{coverAvailable:!!coverUrl,coverUrl,tiktokMdAvailable:!!tiktokMdUrl,tiktokMdUrl}};
}
function sourcesCurrent(dir,sources){
 if(!sources||typeof sources!=='object'||Array.isArray(sources)||!Object.keys(sources).length)return false;
 const root=fs.realpathSync(dir);
 if(fs.existsSync(path.join(root,'data/presenter.json'))!==Boolean(sources['data/presenter.json']))return false;
 return Object.entries(sources).every(([name,expected])=>{
   if(!/^(?:data|source|scenes|creative|assets)\//.test(name)||name.split('/').includes('..')||name.includes('\0'))return false;
   const file=path.join(root,name);
   return fs.existsSync(file)&&fs.realpathSync(file)===file&&fs.statSync(file).isFile()&&fileHash(file)===expected;
 });
}
function episodeFileSize(dir,name,record){
 const file=path.join(dir,name);
 if(record.file!==relative(file)||typeof record.sha256!=='string'||!/^[a-f0-9]{64}$/.test(record.sha256))return false;
 const st=fs.statSync(file,{throwIfNoEntry:false});
 return st?.isFile()&&fs.realpathSync(file)===path.join(fs.realpathSync(cfg.episodesRoot),path.basename(dir),name)?st.size:0;
}
function previewState(ctx,dir,voice,request){
 const cut=ctx.manifest.preview;
 if(!cut)return {status:'pending'};
 const stale={status:'stale'};
 if(!dir||voice!=='ready'||cut.status!=='ready'||cut.episodeId!==ctx.manifest.episodeId||
    (cut.revisionId??null)!==(request?.revisionId??null)||ctx.manifest.render?.status==='ready'||
    typeof cut.inputs!=='string'||!/^[a-f0-9]{64}$/.test(cut.inputs)||!Number.isSafeInteger(cut.frames)||cut.frames<1)return stale;
 const name=`work/reviews/creative-${cut.inputs}-0-${cut.frames}/candidate.mp4`;
 // The output is a delivery copy. Playback and byte verification use the working movie.
 const bytes=episodeFileSize(dir,name,cut);
 if(!bytes||bytes!==episodeFileSize(dir,'output/final.mp4',{file:cut.finalFile,sha256:cut.sha256})||
    !sourcesCurrent(dir,cut.sources)||fileHash(path.join(dir,name))!==cut.sha256)return stale;
 const reportPath=path.join(dir,path.dirname(name),'report.json');
 if(!fs.existsSync(reportPath)||fs.lstatSync(reportPath).isSymbolicLink())return stale;
 let report;
 try{report=read(reportPath);}catch{return stale;}
 if(report?.cut!=='episode'||report.width!==1080||report.height!==1920||
    ['inputs','sha256','frames'].some(key=>report[key]!==cut[key]))return stale;
 const folder=path.join(projectDir(ctx.project.id),'00-guion');
 const draft=path.join(folder,'script-draft.md'),brief=path.join(folder,'brief.json');
 if(!cut.sources['data/script.txt']||!cut.sources['source/master.wav']||
    !fs.existsSync(brief)||!fs.existsSync(draft)||fs.lstatSync(folder).isSymbolicLink()||
    !fs.lstatSync(draft).isFile()||!fs.lstatSync(brief).isFile()||
    fileHash(brief)!==cut.sources['data/brief.json']||
    fs.readFileSync(draft,'utf8').trim()!==fs.readFileSync(path.join(dir,'data/script.txt'),'utf8').trim())return stale;
 const {file,finalFile,sha256,frames,inputs,episodeId}=cut;
 return {status:'ready',file,finalFile,sha256,frames,inputs,episodeId,label:'Video terminado',
  ...(cut.rehearsal?{rehearsal:cut.rehearsal}:{}),
  url:'/api/fabrica/projects/'+encodeURIComponent(ctx.project.id)+'/file?kind=preview&sha='+sha256};
}
function deliveryCurrent(dir,render){
 if(!dir||!render.inputs)return false;
 const report=read(path.join(dir,reportPath(dir)),{});
 return report.inputs===render.inputs&&report.sha256===render.sha256&&sourcesCurrent(dir,report.sources);
}
function publication(ctx,dir,voice,request){
 const id=ctx.project.id,delivery=request?.delivery||'publication';
 const creative=delivery==='creative';
 const audits=creative&&!fs.existsSync(path.join(projectDir(id),'00-guion/audit-seal.json'))
  ?{}:stageAudits.getProjectStageAudits(id,{episodeId:ctx.manifest.episodeId,cfg});
 const render=creative?{status:'pending'}:{...ctx.manifest.render};
 delete render.url;
 if(render.status==='ready'&&(ctx.manifest.preview||voice!=='ready'||!deliveryCurrent(dir,render)||
   ((request?.delivery||render.file)&&!episodeFileSize(dir,'output/final.mp4',render))||
   (read(path.join(dir,'data/editorial.json'),{})?.version===2&&
    !(audits.research?.current&&audits.research?.status==='pass'&&audits.research.passed))))render.status='stale';
 if(render.status==='ready'&&render.file)render.url='/api/fabrica/projects/'+encodeURIComponent(id)+'/file?kind=final&sha='+render.sha256;
 return {delivery,creative,audits,render};
}
// Workflow metrics are optional and written atomically. Only expose aggregate fields to Studio.
function workflowMetrics(id) {
 const file=path.join(projectDir(id),'work','workflow-metrics.json');
 try {
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat?.isFile()||stat.size>1024*1024||
     fs.realpathSync(file)!==path.join(fs.realpathSync(cfg.projectsRoot),id,'work','workflow-metrics.json'))return null;
  const report=read(file);
  if(!report||typeof report!=='object'||Array.isArray(report))return null;
  const counts=(source,keys)=>Object.fromEntries(keys.flatMap(key=>
   Number.isFinite(source?.[key])&&source[key]>=0?[[key,source[key]]]:[]));
  const identifiers=(source,keys)=>Object.fromEntries(keys.flatMap(key=>
   typeof source?.[key]==='string'&&/^[\w.:-]{1,96}$/.test(source[key])?[[key,source[key]]]:[]));
  const tokens=['inputTokens','cachedInputTokens','uncachedInputTokens','outputTokens','totalTokens'];
  const times=['generation','flow','voice','rehearsal','excerpts','render','draw','overlay','encode','mix','mux','check','packaging'];
  const stageFields=[...tokens,...times.map(key=>key+'Ms'),'wallMs','instructionBytes','interventions','reused',
    'baseReused','pictureReused','mixReused','rehearsalsResumed'];
  const stages=Object.entries(report.stages||{}).slice(0,48)
   .map(([name,stage])=>[name.slice(0,128),counts(stage,stageFields)]).filter(([,v])=>Object.keys(v).length);
  return {
   ...counts(report,['activeMs','sessions','callsWithoutUsage','unfinishedCalls']),
   tokens:counts(report.tokens,tokens), operationsMs:counts(report.operationsMs,times),
   retries:counts(report.retries,['presenter','rehearsal','repair']),
   engine:identifiers(report.engine,['requested','selected','used','compositor']),
   models:Array.isArray(report.models)?report.models.slice(0,16).map(model=>
    identifiers(model,['model','requested','sent','confirmed'])):[],
   stages:Object.fromEntries(stages),
  };
 } catch {return null;}
}
function status(id){
 const ctx=context(id),scenes=flowScenes(ctx),voice=voiceStatus(ctx),montage=montageStatus(ctx);
 const dir=episodeDirectory(ctx),resolvedEpId=ctx.manifest.episodeId||null;
 const request=editorial.workflowRequest(id,{cfg});
 const {delivery,creative,audits,render}=publication(ctx,dir,voice,request);
 const preview=previewState(ctx,dir,voice,request);
 const visualPlan=activeFlowVisualPlan(ctx);
 const flow={scenes,status:voice==='ready'&&scenes.every(s=>s.status==='ready')?'ready':'pending',
  ...(ctx.blueprint.storyPartition?.presenterVersion===1?
   {storyPartition:{presenterVersion:1,storySha256:ctx.blueprint.storyPartition.storySha256}}:{}),
  ...(visualPlan?flowVisualState(ctx,scenes,visualPlan):{})};
 const direction=dir&&['data/editorial.json','data/animatic-approval.json','data/direction.md'].some(name=>fs.existsSync(path.join(dir,name)))?'ready':'pending';
 const telemetrySummary=telemetry.readProjectTelemetry(id,{persist:false});
 const progress=telemetrySummary.workflow?.progress||null;
 const measuredTails=scenes.filter(s=>Number.isFinite(s.tailSeconds));
 const scenesOverMaxTail=measuredTails.filter(s=>s.tailSeconds>sceneTiming.MAX_TAIL_SECONDS).map(s=>s.scene);
 const voiceTiming={
  maxAllowedTailSeconds:sceneTiming.MAX_TAIL_SECONDS,
  maxTailSeconds:measuredTails.length?Number(Math.max(...measuredTails.map(s=>s.tailSeconds)).toFixed(6)):null,
  totalTailSeconds:measuredTails.length?Number(measuredTails.reduce((acc,s)=>acc+s.tailSeconds,0).toFixed(6)):null,
  scenesOverMaxTail,
  allTailsFluid:measuredTails.length>0&&scenesOverMaxTail.length===0,
 };
 const fullResearch=editorial.readProjectResearch(id,{currentScriptText:ctx.project.scriptText||'',cfg});
 const research={
  present:fullResearch.present,
  status:fullResearch.status,
  mode:fullResearch.mode,
  title:fullResearch.title,
  pillar:fullResearch.pillar,
  thesis:fullResearch.thesis,
  angle:fullResearch.angle,
  differentiationNote:fullResearch.differentiationNote||null,
  targetMinutes:fullResearch.targetMinutes,
  estimatedDurationSec:fullResearch.estimatedDurationSec,
  wordCount:fullResearch.wordCount,
  sourcesCount:fullResearch.sourcesCount,
  sources:fullResearch.sources,
  keyTerms:fullResearch.keyTerms,
  examplesUsed:fullResearch.examplesUsed,
  dedupVerdict:fullResearch.dedupVerdict,
  promotedAt:fullResearch.promotedAt,
  registryTopicId:fullResearch.registryTopicId,
  updatedAt:fullResearch.updatedAt||null,
  metrics:fullResearch.metrics,
 };

 const stages=Object.entries({research:research.status,voice,direction,production:dir&&fs.existsSync(path.join(dir,'data/editorial.json'))?'ready':'pending',
  ...(creative?{preview:preview.status}:{review:render.status==='ready'?'ready':'pending',render:render.status||'pending'})
 }).map(([id,status],i)=>({id,status,number:i+1}));
 if(progress?.stage && (progress.active||progress.failed)){
  const current=stages.find(x=>x.id===progress.stage);
  if(current&&current.status!=='ready')current.status=progress.active?'running':'failed';
 }
 return {project:{id,name:ctx.project.name,revision:ctx.revision,episodeId:resolvedEpId},delivery,progress,research,episodeOverview:episodeOverview(id,dir,render.status==="ready",preview.status==="ready"?ctx.manifest.preview.tiktok?.files:null),stageAudits:audits,voiceTiming,flow,preview,render,telemetry:telemetrySummary,workflowMetrics:workflowMetrics(id),stages,montage:{status:montage}};
}
function flowVisualStoryHash(ctx){
 if(ctx.blueprint.storyPartition?.presenterVersion===1)return ctx.blueprint.storyPartition.storySha256;
 const epDir=episodeDirectory(ctx);
 const file=epDir&&path.join(epDir,'data','direction.md');
 return file&&fs.existsSync(file)?fileHash(file):null;
}
function activeFlowVisualPlan(ctx){
 const plan=ctx.manifest.flow?.visualPlan;
 if(!plan||plan.inputHash!==ctx.inputHash||plan.revision!==ctx.revision)return null;
 const storySha256=flowVisualStoryHash(ctx);
 if(storySha256===plan.storySha256)return plan;
 // The post-Montage reconciler advances the Story seal without changing the approved Flow partition.
 const epDir=episodeDirectory(ctx);
 const seal=epDir&&read(path.join(epDir,'data','story-audit-seal.json'));
 return seal?.status==='pass'&&seal.inputHashes?.storySha256===storySha256&&
  seal.postMontageReconciledFromSha256===plan.storySha256?plan:null;
}
function flowVisualSceneKey(scene){
 return scene.sceneContentHash||hash(canonical([scene.scene??scene.escena,scene.copy,scene.duration??scene.duracion_seg]));
}
function isAcceptedFlowAbsence(record){
 return record?.status==='missing_video'&&(record.visualFallback===true||
  ['FLOW_TILE_REJECTED',...FLOW_QUALITY_REJECTION_CODES].includes(record.code));
}
function flowVisualState(ctx,scenes,plan=activeFlowVisualPlan(ctx)){
 const visualFallbackScenes=[];
 const records=new Map((ctx.manifest.flow?.scenes||[]).filter(row=>row.inputHash===ctx.inputHash).map(row=>[row.scene,row]));
 const rows=scenes.map(scene=>{
  const record=records.get(scene.scene);
  const fallback=scene.status==='missing_video'&&isAcceptedFlowAbsence(record);
  // Older rejection rows could coexist with a still-valid manual take.
  if(fallback&&!record.visualFallback&&!FLOW_QUALITY_REJECTION_CODES.includes(record.code)&&hasCurrentSyncedFlowTake(ctx,scene)){
   return {...scene,status:'ready',missingCode:null,missingReason:null};
  }
  const visualFallback=fallback?{scene:scene.scene,code:scene.missingCode,reason:scene.missingReason}:null;
  if(visualFallback)visualFallbackScenes.push(visualFallback);
  const savedAttempt=plan?.attempts?.[flowVisualSceneKey(scene)];
  const previousCount=scene.status==='ready'?Number(scene.attempt)||0:0;
  const visualAttempt=savedAttempt||(previousCount>0?{count:previousCount,outcome:'settled'}:null);
  return {...scene,...(visualFallback?{visualFallback}:{}),...(visualAttempt?{visualAttempt}:{})};
 });
 const flowBlocker=plan?.blocker||null;
 const flowOutcome=rows.every(scene=>scene.status==='ready')?'complete':
  flowBlocker?'unavailable':visualFallbackScenes.length?'partial':'pending';
 const progress={submitted:0,identified:0,downloaded:0,approved:0,covered:visualFallbackScenes.length,recovered:0,candidates:0};
 for(const row of rows){
  const submissions=row.visualAttempt?.submissions||[];
  if(submissions.some(item=>item.observed?.submitted||item.observed?.identified))progress.submitted++;
  if(submissions.some(item=>item.observed?.identified))progress.identified++;
  if(row.status==='ready'||submissions.some(item=>item.observed?.downloaded))progress.downloaded++;
  if(row.status==='ready')progress.approved++;
  if(submissions.some(item=>item.recovered&&item.observed?.validated))progress.recovered++;
  if(submissions.some(item=>item.candidate))progress.candidates++;
 }
 return {scenes:rows,flowOutcome,visualFallbackScenes,progress,...(plan?.diagnostic?{diagnostic:plan.diagnostic}:{}),...(flowBlocker?{flowBlocker}:{})};
}
function buildFlowRequest(id,ctx,scenes){
 const dir=path.join(projectDir(id),'02-flow',ctx.revision);
 const styleBackdrop=ctx.blueprint.storyPartition?.presenterProfile?.backdrop||
  resolveFlowBackdropForStyle(scenes[0]?.flowSpec?.visualStyle||visualStyles.getDefaultStyleId(cfg));
 return {
  projectId:id,name:ctx.project.name,revision:ctx.revision,inputHash:ctx.inputHash,
  downloadDirectory:dir,blueprint:relative(studioFile(ctx.project.jsonFileName)),
  totalBlueprintScenes:(ctx.blueprint.escenas||[]).length||scenes.length,
  ...(ctx.blueprint.storyPartition?{storyPartition:ctx.blueprint.storyPartition}:{}),
  background:{mode:styleBackdrop.mode||'solid-color',styleId:styleBackdrop.styleId,colorName:styleBackdrop.colorName,colorHex:styleBackdrop.colorHex,accentHex:styleBackdrop.accentHex,promptEn:styleBackdrop.promptEn},
  sharedScenario:null,analisisFuente:ctx.blueprint.analisis_fuente||null,
  uniones:ctx.blueprint.uniones||[],scenes,
 };
}
function readFlowVisualRequest(id,ctx,plan,{retryPresenter=false}={}){
 const state=flowVisualState(ctx,flowScenes(ctx),plan);
 if(!plan)return {...buildFlowRequest(id,ctx,state.scenes),...state};
 const request=read(resolveFile(plan.request));
 if(!request||request.inputHash!==ctx.inputHash)fail('Falta la solicitud original de Flow para esta revisión.');
 const currentByScene=new Map(state.scenes.map(scene=>[scene.scene,scene]));
 if(retryPresenter&&(request.projectId!==id||request.revision!==ctx.revision||
    request.storyPartition?.storySha256!==plan.storySha256||request.scenes?.length!==currentByScene.size||
    new Set(request.scenes.map(s=>s.scene)).size!==currentByScene.size)){
  fail('La solicitud de Flow no pertenece al mismo episodio y revisión.',409);
 }
 const scenes=request.scenes.map(original=>{
  const current=currentByScene.get(original.scene);
  if(!current||flowVisualSceneKey(current)!==flowVisualSceneKey(original))fail('La escena vigente no coincide con la solicitud original de Flow.');
  // Older cuts stored the scene tag at the end. Only migrate that exact layout
  // in memory. Existing submissions retain their original recovery digests.
  const promptScaffoldEn=retryPresenter ? original.promptScaffoldEn?.replace(
   /^(@personaje_ciro) ([\s\S]*)\n\n\[Scene (\d+) of (\d+)\]$/, '$1 [Escena $3/$4] $2',
  ) : original.promptScaffoldEn;
  if(retryPresenter&&(current.copy!==original.copy||canonical(current.flowSpec)!==canonical(original.flowSpec)||
     current.promptScaffoldEn!==promptScaffoldEn))fail('Cambió el diálogo o el perfil de la toma de Ciro.',409);
  const {status,missingReason,missingCode,file,sha256,remoteUrl,attempt,validation,url,visualAttempt,visualFallback}=current;
  return {...original,promptScaffoldEn,status,missingReason,missingCode,file,sha256,remoteUrl,attempt,validation,url,visualAttempt,visualFallback};
 });
 return {...request,...state,scenes,flowStorySha256:plan.storySha256};
}
function assertFlowVoiceIntegrity(ctx){
 const epDir=episodeDirectory(ctx);
 const expected=epDir&&read(path.join(epDir,'data','voice-clock.json'))?.source?.sha256;
 if(expected&&expected!==fileHash(studioFile(ctx.project.masterWavFileName))){
  throw Object.assign(new Error('El WAV maestro cambió respecto de la voz sellada. La producción requiere la voz original.'),{code:'FLOW_VOICE_INTEGRITY',statusCode:409});
 }
 const part=ctx.blueprint.storyPartition;
 if(part?.presenterVersion===1){
  const alignment=path.join(epDir,'data/alignment.json');
  const clock=path.join(epDir,'data/voice-clock.json');
  const aligned=fs.existsSync(alignment);
  if(part.timingSha256!==fileHash(aligned?alignment:clock)||
     (aligned&&read(alignment)?.clockSha256!==fileHash(clock))||
     canonical(part.presenterProfile)!==canonical(presenterProfile(epDir))){
   throw Object.assign(new Error('La voz o el perfil de Ciro cambiaron. Vuelve a preparar las intervenciones.'),
    {code:'FLOW_VOICE_INTEGRITY',statusCode:409});
  }
 }
}
function retainPresenterTakes(id,previous,next){
 const flow=previous.manifest.flow;
 const inventory=flow?.scenes||[];
 const valid=new Set(flowScenes(previous).filter(row=>row.status==='ready').map(row=>row.scene));
 const rows=[];
 for(const scene of next.blueprint.escenas.filter(s=>s.needsFlow)){
  const prior=inventory.findLast(row=>row.inputHash===previous.inputHash&&row.sceneContentHash===scene.sceneContentHash);
  if(!prior||prior.status!=='ready'||!valid.has(prior.scene))continue;
  rows.push({...prior,scene:scene.escena,inputHash:next.inputHash});
 }
 if(rows.length)save(id,{...next.manifest,flow:{...flow,scenes:[...inventory,...rows]}});
}
function assertPresenterRetry(id,ctx,plan){
 const request=editorial.workflowRequest(id,{cfg});
 const ep=episodeDirectory(ctx);
 const presenter=ep&&read(path.join(ep,'data','presenter.json'));
 if(!plan||!presenter||request?.delivery!=='creative'||request.presenterVersion!==1||request.presenter!==true||
    ctx.manifest.render?.status==='ready'||ctx.blueprint.storyPartition?.presenterVersion!==1||
    presenter.partitionSha256!==plan.storySha256||presenter.inputHash!==ctx.inputHash){
  fail('La recuperación requiere el plan original de Ciro de una producción creativa vigente.',409);
 }
}
function prepareFlow(id,{visualFallback=false,dryRun=false,retryPresenter=false,allFlow=false,forcePartition=false}={}){
 if(visualFallback&&(dryRun||retryPresenter)){
  const ctx=context(id);
  if(voiceStatus(ctx)!=='ready'||!ctx.blueprint.escenas?.length)fail('La voz vigente no está lista.');
  assertFlowVoiceIntegrity(ctx);
  const plan=activeFlowVisualPlan(ctx);
  if(retryPresenter)assertPresenterRetry(id,ctx,plan);
  const request=readFlowVisualRequest(id,ctx,plan,{retryPresenter});
  if(retryPresenter){
   // The old provider failure belongs to the delivered cut. A user-requested
   // retry checks the live provider and its current cooldowns again.
   delete request.flowBlocker;
  }
  return request;
 }
 const release=lock(id,'flow.prepare');
 let stepHandle=null;
 try{
  let ctx=context(id);
  if(!ctx.blueprint.escenas?.length)fail('Completa la preparación de voz.');
  if(voiceStatus(ctx)!=='ready')fail('La voz vigente no está lista.');
  if(visualFallback||ctx.blueprint.storyPartition?.presenterVersion===1)assertFlowVoiceIntegrity(ctx);
  stepHandle=telemetry.beginProjectStep(id,{stage:'flow',stepKey:'flow.prepare',label:'Preparando solicitud de Google Flow'});
  let plan=visualFallback?activeFlowVisualPlan(ctx):null;
  let request;
  if(plan){
   request=readFlowVisualRequest(id,ctx,plan);
  }else{
   request=buildFlowRequest(id,ctx,flowScenes(ctx));
   if(visualFallback){
    const storySha256=flowVisualStoryHash(ctx);
    const planFile=path.join(request.downloadDirectory,`production-request-${hash(canonical([ctx.inputHash,storySha256]))}.json`);
    atomic(planFile,request);
    // Never lose a pending external click when only a neighbouring intervention changed.
    const prior=ctx.blueprint.storyPartition?.presenterVersion===1?ctx.manifest.flow?.visualPlan?.attempts:null;
    const attempts={};
    for(const scene of request.scenes){
     const key=flowVisualSceneKey(scene);
     if(prior?.[key])attempts[key]=prior[key];
    }
    plan={inputHash:ctx.inputHash,revision:ctx.revision,storySha256,request:relative(planFile),attempts};
    request={...request,...flowVisualState(ctx,request.scenes,plan),flowStorySha256:plan.storySha256};
   }
  }
  const requestFile=path.join(request.downloadDirectory,'request.json');
  atomic(requestFile,request);
  save(id,{...ctx.manifest,revision:ctx.revision,flow:{...ctx.manifest.flow,inputHash:ctx.inputHash,request:relative(requestFile),...(plan?{visualPlan:plan}:{})}});
  telemetry.endProjectStep(stepHandle,{status:'ok',detail:`${request.scenes.length} escenas preparadas`});
  return request;
 }catch(err){
  if(stepHandle)telemetry.endProjectStep(stepHandle,{status:'failed',detail:err.message});
  throw err;
 }finally{release();}
}
function updateFlowVisualAttempt(id,scene,update,{revision,inputHash,storySha256,retryPresenter}={}){
 const release=lock(id,'flow.visual-attempt');
 try{
  const ctx=context(id);
  const plan=activeFlowVisualPlan(ctx);
  if(!plan||(revision&&plan.revision!==revision)||(inputHash&&plan.inputHash!==inputHash)||
   (storySha256!==undefined&&plan.storySha256!==storySha256))fail('La solicitud de producción para Flow ya no está vigente.');
  if(retryPresenter)assertPresenterRetry(id,ctx,plan);
  const spec=ctx.blueprint.escenas?.find(row=>row.needsFlow!==false&&Number(row.escena)===Number(scene));
  if(!spec)fail('La escena no pertenece a la solicitud de producción de Flow.');
  const key=flowVisualSceneKey(spec);
  const record=(ctx.manifest.flow.scenes||[]).findLast(row=>row.scene===Number(scene)&&row.inputHash===ctx.inputHash);
  const previousCount=record?.status==='ready'?Number(record.attempt)||0:0;
  const previous=plan.attempts?.[key]||(previousCount>0?{count:previousCount,outcome:'settled'}:null);
  const result=update(previous,isAcceptedFlowAbsence(record),record?.code);
  if(!result)return 0;
  save(id,{...ctx.manifest,flow:{...ctx.manifest.flow,visualPlan:{...plan,attempts:{...plan.attempts,[key]:result}}}});
  return result.count;
 }finally{release();}
}
function reserveFlowVisualAttempt(id,{scene,reservation,...scope}){
 return updateFlowVisualAttempt(id,scene,(previous,fallback,code)=>{
  const count=previous?.count||0;
  if(scope.retryPresenter){
   if(!fallback||code==='FLOW_TILE_POLICY_REJECTED'||!canRetryPresenterAttempt(previous,reservation?.missingSend))return null;
  }else if(fallback||count>=2||previous?.outcome==='uncertain'||previous?.code)return null;
  // Reserve before the external click. A process crash leaves no evidence that a repeat is safe.
  return {count:count+1,outcome:'uncertain',submissions:[...(previous?.submissions||[]),{
   ...reservation,attempt:count+1,phase:'reserved',observed:{},
  }]};
 },scope);
}
const FLOW_ATTEMPT_PHASES=['reserved','submitted','identified','generating','ready','downloaded','validated'];
function noteFlowVisualAttempt(id,{scene,attempt,phase,at=new Date().toISOString(),details={},...scope}){
 return updateFlowVisualAttempt(id,scene,previous=>{
  const submissions=previous?.submissions||[];
  const current=submissions.find(item=>item.attempt===attempt);
  if(!current||previous.count!==attempt)return null;
  const phaseIndex=FLOW_ATTEMPT_PHASES.indexOf(phase);
  if(phase&&phaseIndex<0)fail('Etapa de intento de Flow inválida.');
  const nextPhase=phaseIndex>FLOW_ATTEMPT_PHASES.indexOf(current.phase)?phase:current.phase;
  const observed=phase?{...current.observed,[phase]:current.observed?.[phase]||at}:current.observed;
  const next={...current,...details,phase:nextPhase,observed};
  return {...previous,submissions:submissions.map(item=>item===current?next:item)};
 },scope);
}
function finishFlowVisualAttempt(id,{scene,attempt,outcome,code,reason,...scope}){
 if(!['settled','uncertain'].includes(outcome))fail('Resultado de intento de Flow inválido.');
 return updateFlowVisualAttempt(id,scene,previous=>{
  if(!previous||(attempt&&previous.count!==attempt))return null;
  const {code:priorCode,reason:priorReason,submissions,...rest}=previous;
  const history=submissions?.map(item=>item.attempt===previous.count
   ?{...item,outcome,...(code?{lastFailure:{code,reason}}:{})}:item);
  return {...rest,outcome,...(history?{submissions:history}:{}),
   ...(code?{code,reason}:outcome==='uncertain'&&priorCode?{code:priorCode,reason:priorReason}:{}),
  };
 },scope);
}
function recordFlowDiagnostic(id,{diagnostic,revision,inputHash,storySha256}){
 const release=lock(id,'flow.diagnostic');
 try{
  const ctx=context(id),plan=activeFlowVisualPlan(ctx);
  if(!plan||plan.revision!==revision||plan.inputHash!==inputHash||plan.storySha256!==storySha256)return;
  save(id,{...ctx.manifest,flow:{...ctx.manifest.flow,visualPlan:{...plan,diagnostic}}});
 }finally{release();}
}
function hasCurrentSyncedFlowTake(ctx,spec){
 const key=String(spec.scene);
 const take=(ctx.session.takesByScene?.[key]||[]).find(candidate=>candidate.takeId===ctx.session.selectedTakeByScene?.[key]);
 const expected=ctx.session.sceneRevisions?.[key]||ctx.session.revision;
 return Boolean(take?.syncedVideoFileName&&(!expected||take.audioRevision===expected)&&
  Math.abs(Number(take.duracionSeg)-Number(spec.duration))<=0.02&&fs.existsSync(studioFile(take.syncedVideoFileName)));
}
function acceptFlowVisualFallback(id,{scenes=[],blocker=null,invalidateScene=null}={}){
 const release=lock(id,'flow.visual-fallback');
 try{
  const ctx=context(id);
  const plan=activeFlowVisualPlan(ctx);
  if(!plan||voiceStatus(ctx)!=='ready')fail('La solicitud de producción para Flow o su voz ya no están vigentes.');
  assertFlowVoiceIntegrity(ctx);
  const inventory=new Map(flowScenes(ctx).map(scene=>[scene.scene,scene]));
  let records=ctx.manifest.flow.scenes||[];
  const recordedAt=new Date().toISOString();
  for(const row of scenes){
   const scene=Number(row.scene);
   const spec=inventory.get(scene);
   if(!spec)fail('La escena sin clip no pertenece a la solicitud de producción de Flow.');
   const invalidated=scene===invalidateScene||FLOW_QUALITY_REJECTION_CODES.includes(spec.missingCode)||hasInvalidFlowClipValidation(spec.validation);
   if(!invalidated&&(spec.status==='ready'||hasCurrentSyncedFlowTake(ctx,spec)))continue;
   const existing=records.find(record=>record.scene===scene&&record.inputHash===ctx.inputHash&&record.visualFallback);
   if(existing)continue;
   const missing={
    scene,inputHash:ctx.inputHash,revision:ctx.revision,...(spec.sceneContentHash?{sceneContentHash:spec.sceneContentHash}:{}),
    file:null,sha256:null,status:'missing_video',visualFallback:true,code:row.code,reason:row.reason,recordedAt,
   };
   records=[...records.filter(record=>record.scene!==scene||record.inputHash!==ctx.inputHash),missing];
  }
  const visualPlan=blocker?{...plan,blocker:{code:blocker.code,reason:blocker.reason}}:plan;
  const manifest={...ctx.manifest,flow:{...ctx.manifest.flow,scenes:records,visualPlan}};
  if(records!==ctx.manifest.flow.scenes||blocker)save(id,manifest);
  const latest={...ctx,manifest};
  return flowVisualState(latest,flowScenes(latest),visualPlan).visualFallbackScenes;
 }finally{release();}
}
function resolveFastFfprobe(){
 return cfg.resolveFastFfprobe();
}
function hasValidIsoContainerMagic(filePath){
  const st=fs.statSync(filePath);
  if(!st.isFile()||st.size<32)return false;
  const fd=fs.openSync(filePath,'r');
  const head=Buffer.alloc(16);
  try{fs.readSync(fd,head,0,16,0);}finally{fs.closeSync(fd);}
  const boxType=head.subarray(4,8).toString('ascii');
  return ['ftyp','moov','wide','mdat','free','skip','pnot'].includes(boxType);
}
function invalidFlowContainer(message){return Object.assign(new Error(message),{code:'FLOW_INVALID_CONTAINER',statusCode:400});}
function probeFlowVideo(file){
 if(!hasValidIsoContainerMagic(file))throw invalidFlowContainer('El archivo no contiene un contenedor MP4/MOV válido.');
 const fd=fs.openSync(file,'r');
 try{
  const size=fs.fstatSync(fd).size;
  const header=Buffer.alloc(16);
  for(let offset=0;offset<size;){
   const bytes=fs.readSync(fd,header,0,header.length,offset);
   const boxSize=bytes>=8?header.readUInt32BE(0):1;
   const length=boxSize===0?size-offset:boxSize===1&&bytes>=16?Number(header.readBigUInt64BE(8)):boxSize;
   if(length<(boxSize===1?16:8)||length>size-offset)throw invalidFlowContainer('El MP4 descargado de Flow tiene una sección incompleta.');
   offset+=length;
  }
 }finally{fs.closeSync(fd);}
 const spec=resolveFastFfprobe();
 let data;
 try{
  data=JSON.parse(execFileSync(spec.binary,['-v','error','-show_streams','-show_format','-of','json',file],{env:spec.env,maxBuffer:4*1024*1024,timeout:spec.timeout,stdio:['ignore','pipe','pipe']}).toString());
 }catch(error){
  // Only classify ffprobe's invalid-media diagnostics as a bad transfer. Disk and tool errors stay fatal.
  if(error.status===1&&/moov atom not found|invalid data found|error reading header|partial file|end of file/i.test(String(error.stderr||''))){
   throw invalidFlowContainer('El MP4 descargado de Flow está incompleto o dañado.');
  }
  throw error;
 }
 const videoStream=data.streams?.find(stream=>stream.codec_type==='video');
 const actualDurationSec=Number(data.format?.duration);
 if(!videoStream||!(actualDurationSec>0))throw invalidFlowContainer('El archivo no contiene un clip de video válido.');
 return {videoStream,actualDurationSec,hasAudioStream:Boolean(data.streams?.some(stream=>stream.codec_type==='audio'))};
}
function registerFlow(id,{
 scene,file,remoteUrl,remoteProject,attempt=1,skipDialogueCheck=false,
 expectedDurationSec:expectedDurationOverride=null,preserveMontage=false,flowScope=null,
}){
 const sceneNumber=Number(scene);
 if(!Number.isInteger(sceneNumber)||sceneNumber<1||!Number.isInteger(Number(attempt))||Number(attempt)<1){
  fail('Escena e intento deben ser enteros positivos.',400);
 }
 if(typeof file!=='string'||!file)fail('Falta un archivo de clip.',400);
 const release=lock(id,'flow.register');
 let stepHandle=null;
 try{
 const ctx=context(id);
 if(voiceStatus(ctx)!=='ready')fail('La voz vigente no está lista.');
 if(ctx.manifest.flow?.inputHash!==ctx.inputHash)fail('Prepara Flow para la revisión vigente antes de registrar.');
 const spec=(ctx.blueprint.escenas||[]).find(s=>Number(s.escena)===sceneNumber);
 if(!spec)fail('Escena desconocida.',400);
 if(spec.needsFlow===false)fail('Esta escena es de desarrollo visual continuo y no requiere clip de Google Flow.',400);
 const source=path.resolve(file);
 const ext=path.extname(source).toLowerCase();
 if(!fs.statSync(source,{throwIfNoEntry:false})?.isFile()||!['.mp4','.mov'].includes(ext))fail('Se requiere un clip MP4/MOV.',400);
 if(flowScope){
  const plan=activeFlowVisualPlan(ctx);
  if(!plan||plan.inputHash!==flowScope.inputHash||plan.revision!==flowScope.revision||plan.storySha256!==flowScope.storySha256){
   fail('La revisión o la historia cambiaron durante la recuperación de Flow.');
  }
 }
 if(flowScope?.retryPresenter){
  assertPresenterRetry(id,ctx,activeFlowVisualPlan(ctx));
  if(!flowVisualState(ctx,flowScenes(ctx)).visualFallbackScenes.some(row=>row.scene===sceneNumber)){
   fail('Esta toma de Ciro ya tiene imagen y no se puede reemplazar por recuperación.',409);
  }
 }
 const candidate=preserveMontage&&!flowScope?.retryPresenter&&(montageStatus(ctx)==='ready'||flowScenes(ctx).some(row=>row.scene===sceneNumber&&row.status==='ready'));
 stepHandle=telemetry.beginProjectStep(id,{stage:'flow',stepKey:'flow.register',label:`Registrando clip Flow (Escena ${Number(scene)})`});
 const {videoStream,actualDurationSec,hasAudioStream}=probeFlowVideo(source);
 const digest=fileHash(source),records=ctx.manifest.flow.scenes||[];
 const previous=records.find(s=>s.scene===Number(scene)&&s.sha256===digest&&s.inputHash===ctx.inputHash);
 const take=(ctx.session.takesByScene?.[String(Number(scene))]||[]).find(t=>t.takeId===ctx.session.selectedTakeByScene?.[String(Number(scene))]);
 const selectedFile=resolveTakeOrigVideoPath(take);
 const reusable=candidate?null:previous&&fs.existsSync(resolveFile(previous.file))&&fileHash(resolveFile(previous.file))===digest?resolveFile(previous.file):selectedFile&&fs.existsSync(selectedFile)&&fileHash(selectedFile)===digest?selectedFile:null;
 const targetHashTag=spec.sceneContentHash?`h${String(spec.sceneContentHash).slice(0,8)}-`:'';
 const target=reusable||path.join(projectDir(id),'02-flow',ctx.revision,candidate?'candidates':'',`scene-${String(Number(scene)).padStart(2,'0')}-${targetHashTag}${digest.slice(0,16)}${ext}`);
 if(!reusable){
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const samePhysicalTarget=fs.existsSync(target)&&fs.realpathSync(source)===fs.realpathSync(target);
  if(!samePhysicalTarget){
   const tmp=`${target}.${crypto.randomUUID()}.pending`;
   try{fs.copyFileSync(source,tmp);if(fileHash(tmp)!==digest)fail('La copia del clip no coincide.');fs.renameSync(tmp,target);}finally{fs.rmSync(tmp,{force:true});}
  }
 }
 const calScenes=Array.isArray(ctx.project.calibration?.scenes)?ctx.project.calibration.scenes:[];
 const calBlock=ctx.blueprint?.storyPartition?null:((calScenes.find(cs=>Number(cs?.calibratedBlock?.bloque??cs?.sceneNumber)===Number(scene))||calScenes[Number(scene)-1])?.calibratedBlock||null);
 const expectedDurationSec=Number(expectedDurationOverride)>0?Number(expectedDurationOverride):resolveSceneFlowDurationSec(ctx,spec,calBlock);
 const durationDeltaSec=expectedDurationSec!==null?Number(Math.abs(actualDurationSec-expectedDurationSec).toFixed(3)):null;
 const parseFps=rate=>{const m=String(rate||'').match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);if(m&&Number(m[2])>0)return Number((Number(m[1])/Number(m[2])).toFixed(3));const n=Number(rate);return Number.isFinite(n)&&n>0?n:null;};
 const mediaMeta={
  durationSec:Number(actualDurationSec.toFixed(3)),
  ...(expectedDurationSec!==null?{expectedDurationSec,durationDeltaSec}:{}),
  width:Number(videoStream.width)||null,
  height:Number(videoStream.height)||null,
  fps:parseFps(videoStream.avg_frame_rate||videoStream.r_frame_rate),
  ...(durationDeltaSec!==null&&durationDeltaSec>1.5?{durationMismatch:true}:{}),
 };
 let dialogueValidation={dialogue:'not_checked'};
 if(hasAudioStream&&!skipDialogueCheck&&process.env.VOZ_CIRO_SKIP_FLOW_DIALOGUE_AUDIT!=='1'){
  try{
   const audit=require(path.join(cfg.studioRoot,'lib/phonetic-align-worker.cjs')).auditFlowClipDialogueSync({videoPath:target,expectedCopy:spec.copy});
   if(audit&&['verified','omissions_detected','stutter_detected','no_speech'].includes(audit.dialogue)){
    dialogueValidation={
     dialogue:audit.dialogue,
     ...(typeof audit.coverageRatio==='number'?{coverageRatio:audit.coverageRatio}:{}),
     ...(audit.omittedWords?.length?{omittedWords:audit.omittedWords}:{}),
     ...(Array.isArray(audit.repeatedSpans)&&audit.repeatedSpans.length?{repeatedSpans:audit.repeatedSpans}:{}),
     ...(audit.gateTier?{gateTier:audit.gateTier}:{}),
     ...(typeof audit.minWordScore==='number'?{minWordScore:audit.minWordScore}:{}),
     ...(typeof audit.minWindow3Score==='number'?{minWindow3Score:audit.minWindow3Score}:{}),
     ...(audit.whisperTranscript?{whisperTranscript:audit.whisperTranscript}:{}),
     tailTruncated:Boolean(audit.tailTruncated),
    };
   }
  }catch{}
 }
 const record={scene:Number(scene),inputHash:ctx.inputHash,revision:ctx.revision,...(spec.sceneContentHash?{sceneContentHash:spec.sceneContentHash}:{}),file:relative(target),sha256:digest,remoteUrl:remoteUrl||previous?.remoteUrl||null,remoteProject:remoteProject||previous?.remoteProject||null,attempt:Number(attempt),status:'ready',validation:{container:'valid',hasAudio:hasAudioStream,...mediaMeta,...dialogueValidation,visual:'not_reviewed'},registeredAt:new Date().toISOString()};
 if(!candidate){
  if(flowScope?.retryPresenter)delete ctx.manifest.flow.visualPlan.blocker;
  ctx.manifest.flow.scenes=[...records.filter(row=>row!==previous&&
   !(flowScope?.retryPresenter&&row.scene===sceneNumber&&row.inputHash===ctx.inputHash&&isAcceptedFlowAbsence(row))),record];
  save(id,ctx.manifest);
 }
 telemetry.endProjectStep(stepHandle,{status:'ok',detail:`Escena ${Number(scene)} (${dialogueValidation.dialogue})`});
 return candidate?{...record,candidate:true}:record;
 }catch(err){if(stepHandle)telemetry.endProjectStep(stepHandle,{status:'failed',detail:err.message});throw err;}finally{release();}}
function updateFlowSceneDialogueValidation(id,{scene,sha256=null,dialogue='not_checked',omittedWords=[],repeatedSpans=[],coverageRatio=null,tailTruncated=false,gateTier=null,minWordScore=null,minWindow3Score=null,whisperTranscript=null,burnedInSubtitles=undefined,ocrSamples=undefined,lipMotion=null}){
 const release=lock(id,'flow.dialogue');
 try{
  const ctx=context(id);
  const records=Array.isArray(ctx.manifest.flow?.scenes)?[...ctx.manifest.flow.scenes]:[];
  let targetIdx=-1;
  for(let i=records.length-1;i>=0;i--){
   const row=records[i];
   if(!row||Number(row.scene)!==Number(scene)||row.inputHash!==ctx.inputHash||row.status!=='ready')continue;
   if(sha256&&row.sha256&&row.sha256!==sha256)continue;
   targetIdx=i;
   break;
  }
  if(targetIdx<0)return null;
  const cleanOmitted=Array.isArray(omittedWords)?omittedWords.filter(Boolean):[];
  const cleanRepeated=Array.isArray(repeatedSpans)?repeatedSpans.filter(Boolean):[];
  const cleanOcrSamples=Array.isArray(ocrSamples)?ocrSamples.filter(Boolean):undefined;
  const nextVal={
   ...(records[targetIdx].validation||{}),
   ...(lipMotion?{lipMotion}:{}),
   dialogue:String(dialogue||'not_checked'),
   ...(typeof coverageRatio==='number'?{coverageRatio}:{}),
   ...(cleanOmitted.length?{omittedWords:cleanOmitted}:{}),
   ...(cleanRepeated.length?{repeatedSpans:cleanRepeated}:{}),
   ...(gateTier?{gateTier:String(gateTier)}:{}),
   ...(typeof minWordScore==='number'?{minWordScore}:{}),
   ...(typeof minWindow3Score==='number'?{minWindow3Score}:{}),
   ...(whisperTranscript?{whisperTranscript:String(whisperTranscript)}:{}),
   tailTruncated:Boolean(tailTruncated),
   ...(burnedInSubtitles!==undefined?{burnedInSubtitles:Boolean(burnedInSubtitles)}:{}),
   ...(cleanOcrSamples&&cleanOcrSamples.length?{ocrSamples:cleanOcrSamples}:{}),
  };
  if(!cleanOmitted.length)delete nextVal.omittedWords;
  if(!cleanRepeated.length)delete nextVal.repeatedSpans;
  if(!whisperTranscript)delete nextVal.whisperTranscript;
  if(burnedInSubtitles===false)delete nextVal.ocrSamples;
  records[targetIdx]={...records[targetIdx],validation:nextVal};
  ctx.manifest.flow.scenes=records;
  save(id,ctx.manifest);
  return records[targetIdx];
 }finally{release();}
}
function resetProjectFlow(id){
 const flowState=require('./flow/state.cjs');
 return flowState.withFlowRuntimeLock(`flow.reset:${id}`,{cfg},()=>resetLockedProjectFlow(id,flowState));
}
function resetLockedProjectFlow(id,flowState){
 const release=lock(id,'flow.reset');
 try{
  const ctx=context(id);
  fs.rmSync(path.join(projectDir(id),'02-flow'),{recursive:true,force:true});
  const stamp=(ctx.project.masterWavFileName||'').replace(/^tts_voz_ciro_1x_fiel_/,'').replace(/^tts_voz_ciro_/,'').replace(/\.wav$/,'');
  const flowFilesToRemove=new Set();
  for(const res of Array.isArray(ctx.project.resources)?ctx.project.resources:[]){
   if(res?.kind==='flow_video'&&typeof res.fileName==='string'&&res.fileName)flowFilesToRemove.add(res.fileName);
  }
  for(const takes of Object.values(ctx.session?.takesByScene||{})){
   for(const t of Array.isArray(takes)?takes:[]){
    if(typeof t?.origVideoFileName==='string'&&t.origVideoFileName)flowFilesToRemove.add(t.origVideoFileName);
    if(typeof t?.syncedVideoFileName==='string'&&t.syncedVideoFileName)flowFilesToRemove.add(t.syncedVideoFileName);
    if(typeof t?.retimingFileName==='string'&&t.retimingFileName)flowFilesToRemove.add(t.retimingFileName);
   }
  }
  if(typeof ctx.session?.finalVideo?.fileName==='string'&&ctx.session.finalVideo.fileName){
   flowFilesToRemove.add(ctx.session.finalVideo.fileName);
  }
  if(stamp&&fs.existsSync(cfg.studioData)){
   for(const name of fs.readdirSync(cfg.studioData)){
    if(name.includes(stamp)&&/^(?:flow_original_|video_flow_sincronizado_|retiming_|video_final_completo_)/.test(name)){
     flowFilesToRemove.add(name);
    }
   }
  }
  for(const fileName of flowFilesToRemove){
   if(/\.wav$/i.test(fileName)||/^blueprint_/i.test(fileName)||/^session_meta_/i.test(fileName))continue;
   try{fs.rmSync(studioFile(fileName),{force:true});}catch{}
  }
  const projectsIndexFile=path.join(cfg.studioData,'projects.json');
  fileLock.withFileLockSync(`${projectsIndexFile}.lock`,{action:'flow.reset.index',coordinationRoot:cfg.studioData},()=>{
   const allProjects=read(projectsIndexFile,[]);
   if(!Array.isArray(allProjects))return;
   let mutatedProjects=false;
   const nextProjects=allProjects.map(p=>{
    if(p?.id!==id||!Array.isArray(p.resources))return p;
    const filtered=p.resources.filter(r=>r?.kind!=='flow_video');
    if(filtered.length===p.resources.length)return p;
    mutatedProjects=true;
    return {...p,resources:filtered};
   });
   if(mutatedProjects)atomic(projectsIndexFile,nextProjects);
  });
  if(stamp){
   const metaPath=studioFile(`session_meta_${stamp}.json`);
   if(fs.existsSync(metaPath)){
    const meta=read(metaPath,{});
    const nextMeta={...meta,takesByScene:{},selectedTakeByScene:{},finalVideo:null};
    delete nextMeta.documents;
    atomic(metaPath,nextMeta);
   }
  }
  try{
   const epDir=episodeDirectory(ctx);
   if(epDir){
    const upPath=path.join(epDir,'data/upstream-context.json');
    if(fs.existsSync(upPath)){
     const up=read(upPath,null);
     if(up&&((Array.isArray(up.mandatoryVisualCoverageWindows)&&up.mandatoryVisualCoverageWindows.length>0)||(Array.isArray(up.naturalPauseWindows)&&up.naturalPauseWindows.length>0))){
      atomic(upPath,{...up,mandatoryVisualCoverageWindows:[],naturalPauseWindows:[]});
     }
    }
   }
  }catch{}
  const cleanManifest={
   schemaVersion:ctx.manifest.schemaVersion||1,
   id,
   name:ctx.project.name,
   revision:ctx.revision,
   ...(ctx.manifest.episodeId?{episodeId:ctx.manifest.episodeId}:{}),
   ...(Array.isArray(ctx.manifest.episodeHistory)&&ctx.manifest.episodeHistory.length?{episodeHistory:ctx.manifest.episodeHistory}:{}),
   ...(ctx.manifest.imported?.mode==='external'?{imported:ctx.manifest.imported}:{}),
   flow:{scenes:[]},
   render:{status:'pending'},
  };
  save(id,cleanManifest);
  telemetry.resetStages(id,['flow','montage']);
  const runtimeCleaned=flowState.cleanFlowRuntimeArtifacts({projectId:id,cfg});
  const st=status(id);
  return {
   ok:true,
   projectId:id,
   episodeId:st.project.episodeId,
   revision:st.project.revision,
   flowStatus:st.flow.status,
   montageStatus:st.stages.find(s=>s.id==='montage')?.status||'pending',
   stages:st.stages,
   telemetryStageTotalsMs:st.telemetry?.stageTotalsMs||null,
   runtimeCleaned,
  };
 }finally{release();}
}
function recordMissingFlowScene(id,{scene,reason='',code='FLOW_SCENE_MISSING',force=false}={}){
 if(!Number.isInteger(Number(scene))||Number(scene)<1)return null;
 const release=lock(id,'flow.record-missing');
 try{
  const ctx=context(id);
  if(voiceStatus(ctx)!=='ready')return null;
  if(ctx.manifest.flow?.inputHash&&ctx.manifest.flow.inputHash!==ctx.inputHash)return null;
  const records=ctx.manifest.flow?.scenes||[];
  const hasReady=!force&&records.some(r=>r.scene===Number(scene)&&r.inputHash===ctx.inputHash&&r.status==='ready'&&!hasInvalidFlowClipValidation(r?.validation)&&r.file&&fs.existsSync(resolveFile(r.file)));
  if(hasReady)return null;
  const record={scene:Number(scene),inputHash:ctx.inputHash,revision:ctx.revision,file:null,sha256:null,status:'missing_video',code:String(code||'FLOW_SCENE_MISSING'),reason:String(reason||'Sin video generado en Flow'),recordedAt:new Date().toISOString()};
  const nextScenes=[...records.filter(r=>!(r.scene===Number(scene)&&r.inputHash===ctx.inputHash)),record];
  save(id,{...ctx.manifest,revision:ctx.revision,flow:{...(ctx.manifest.flow||{}),inputHash:ctx.inputHash,scenes:nextScenes}});
  return record;
 }finally{release();}
}
function parseTrailingErrorJson(raw){
 const text=String(raw||'').trim();
 if(!text)return null;
 const end=text.lastIndexOf('}');
 if(end<0)return null;
 const slice=text.slice(0,end+1);
 try{
  const parsed=parseTrailingJson(slice);
  if(parsed&&typeof parsed==='object'&&parsed.error&&typeof parsed.error==='object')return parsed;
 }catch{}
 for(let idx=slice.lastIndexOf('\n{');idx>=0;idx=slice.lastIndexOf('\n{',idx-1)){
  try{
   const parsed=JSON.parse(slice.slice(idx+1));
   if(parsed&&typeof parsed==='object'&&parsed.error&&typeof parsed.error==='object')return parsed;
  }catch{}
 }
 return null;
}
function runNode(script,args=[],{capture=false,env=null}={}){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,[script,...args],{cwd:cfg.root,env:{...process.env,FABRICA_PROJECTS_ROOT:cfg.projectsRoot,VOZ_CIRO_DATA_DIR:cfg.studioData,...(env&&typeof env==='object'?env:{})},stdio:capture?['ignore','pipe','pipe']:['ignore','inherit','pipe']});let out='',err='',settled=false;const finish=code=>{if(settled)return;settled=true;if(code===0){resolve(out);return;}const error=new Error(`Proceso terminó ${code}: ${err.trim().slice(-2000)}`);error.exitCode=code;if(!capture){const parsed=parseTrailingErrorJson(err);if(parsed?.error&&typeof parsed.error==='object'){error.childPrintedJson=true;if(parsed.error.code!==undefined)error.code=parsed.error.code;if(parsed.error.details!==undefined)error.details=parsed.error.details;}}reject(error);};if(capture&&child.stdout)child.stdout.on('data',b=>out+=b);if(child.stderr)child.stderr.on('data',b=>{const chunk=String(b);if(!capture)process.stderr.write(b);err=(err+chunk).slice(-65536);});child.on('error',e=>{if(!settled){settled=true;reject(e);}});child.on('close',finish);child.on('exit',code=>{if(!child.stderr||child.stderr.readable===undefined)finish(code);});});}
function parseTrailingJson(raw){const trimmed=String(raw||'').trim();try{return JSON.parse(trimmed);}catch(err){const idx=trimmed.lastIndexOf('\n{');if(idx!==-1)return JSON.parse(trimmed.slice(idx+1));const brace=trimmed.indexOf('{');if(brace!==-1)return JSON.parse(trimmed.slice(brace));throw err;}}
function sanitizeDeliveryBaseName(rawName,fallbackId='Video IA'){
 const cleaned=String(rawName||'').replace(/[:/\\|]+/g,' - ').replace(/[<>?"*\x00-\x1f]+/g,'').replace(/(?:\s*-\s*){2,}/g,' - ').replace(/\s+/g,' ').replace(/^[.\s-]+|[.\s-]+$/g,'').slice(0,120).trim();
 return cleaned||String(fallbackId||'Video IA').replace(/[^a-zA-Z0-9_-]+/g,'_')||'Video IA';
}
function saveTikTokPackage(id,sha){
 const ctx=context(id),dir=episodeDirectory(ctx);
 const creative=!!ctx.manifest.preview;
 const {file,sha256}=resolveProjectMediaFile(id,creative?'preview':'final',{sha});
 const coverFile=resolveProjectSpecialFile(id,'cover').file;
 const markdownFile=resolveProjectSpecialFile(id,'tiktok-md').file;
 return archiveFinalToDeliveryDir({projectName:ctx.project.name,projectId:id,episodeDir:dir,
  finalFile:file,expectedSha256:sha256,coverFile,markdownFile,replaceCover:true});
}
function atomicWriteFileBytes(target,bytes){
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const tmp=`${target}.${crypto.randomUUID()}.pending`;
 try{
  fs.writeFileSync(tmp,bytes);
  fs.renameSync(tmp,target);
 }finally{fs.rmSync(tmp,{force:true});}
}
function atomicCopyFile(source,target,expectedSha256=null){
 fs.mkdirSync(path.dirname(target),{recursive:true});
 const tmp=`${target}.${crypto.randomUUID()}.pending`;
 try{
  fs.copyFileSync(source,tmp);
  if(expectedSha256&&fileHash(tmp)!==expectedSha256)fail('La verificación SHA-256 falló al copiar el archivo a Videos IA.');
  fs.renameSync(tmp,target);
 }finally{fs.rmSync(tmp,{force:true});}
}
function archiveFinalToDeliveryDir({projectName,projectId,finalFile,expectedSha256,deliveryDir,coverFile=null,replaceCover=false,coverBackupDir=null,markdownFile=null,markdownText=null,editorial:editorialDoc=null,episodeDir=null,cfg:deliveryCfg=cfg}={}){
 deliveryDir=deliveryDir||deliveryCfg.deliveryDir;
 if(!finalFile||!fs.existsSync(finalFile))fail('No existe el archivo final MP4 para archivar en Videos IA.');
 const actualSha256=fileHash(finalFile);
 if(expectedSha256&&actualSha256!==expectedSha256)fail('El hash SHA-256 del MP4 final no coincide al archivar.');
 fs.mkdirSync(deliveryDir,{recursive:true});
 const base=sanitizeDeliveryBaseName(projectName,projectId);
 let packageDir,mp4Target,reused=false;
 for(const folder of [base,`${base} (${actualSha256.slice(0,8)})`]){
  packageDir=path.join(deliveryDir,folder);
  if(fs.existsSync(packageDir)&&!fs.lstatSync(packageDir).isDirectory())continue;
  const movies=fs.existsSync(packageDir)?fs.readdirSync(packageDir).filter(n=>n.toLowerCase().endsWith('.mp4')):[];
  if(!movies.length){
   mp4Target=path.join(packageDir,'final.mp4');
   break;
  }
  const match=movies.map(n=>path.join(packageDir,n)).find(f=>fs.lstatSync(f).isFile()&&fileHash(f)===actualSha256);
  if(match){
   mp4Target=match;
   reused=true;
   break;
  }
 }
 if(!mp4Target)fail('Hay otra entrega en la carpeta de destino. Se conserva intacta.');
 fs.mkdirSync(packageDir,{recursive:true});
 if(!reused)atomicCopyFile(finalFile,mp4Target,actualSha256);

 const resolvedEditorial=editorialDoc||(episodeDir&&fs.existsSync(path.join(episodeDir,'data/editorial.json'))?read(path.join(episodeDir,'data/editorial.json'),null):null);
 const resolvedTechnical=episodeDir&&fs.existsSync(path.join(episodeDir,'data/technical.json'))?read(path.join(episodeDir,'data/technical.json'),null):null;
 const resolvedEpisode=episodeDir&&fs.existsSync(path.join(episodeDir,'data/episode.json'))?read(path.join(episodeDir,'data/episode.json'),null):null;
 const editorialDurationMs=Number(resolvedEditorial?.timeline?.durationMs||resolvedEditorial?.source?.durationMs||0);
 const technicalDurationMs=Number(resolvedTechnical?.source?.durationMs||0);
 const episodeDurationSec=Number(resolvedEpisode?.source?.duration||(resolvedEpisode?.source?.durationMs?Number(resolvedEpisode.source.durationMs)/1000:0)||resolvedEpisode?.durationSec||0);
 const rawDurationSec=editorialDurationMs>0
  ?editorialDurationMs/1000
  :(technicalDurationMs>0
   ?technicalDurationMs/1000
   :(episodeDurationSec>0?episodeDurationSec:0));
 const durationSec=Number.isFinite(rawDurationSec)&&rawDurationSec>0?Number(rawDurationSec.toFixed(3)):null;
 const candidateCover=[coverFile,episodeDir?path.join(episodeDir,'output/portada-tiktok.png'):null].find(f=>typeof f==='string'&&f&&fs.existsSync(f)&&fs.statSync(f).isFile());
 const coverTarget=path.join(packageDir,'portada-tiktok.png');
 const targetCoverExists=fs.existsSync(coverTarget)&&fs.statSync(coverTarget).isFile();
 let deliveredCoverFile=null;
 let coverStatus='pending';
 let coverReplaced=false;
 let previousCoverBackup=null;

 if(candidateCover&&!targetCoverExists){
  atomicCopyFile(candidateCover,coverTarget);
  deliveredCoverFile=coverTarget;
  coverStatus='delivered';
 }else if(candidateCover&&targetCoverExists){
  const srcHash=fileHash(candidateCover),dstHash=fileHash(coverTarget);
  if(srcHash===dstHash){
   deliveredCoverFile=coverTarget;
   coverStatus='reused';
  }else if(replaceCover){
   if(coverBackupDir){
    const backupTarget=path.join(coverBackupDir,`portada-tiktok-${dstHash.slice(0,12)}.png`);
    if(!fs.existsSync(backupTarget))atomicCopyFile(coverTarget,backupTarget,dstHash);
    previousCoverBackup=backupTarget;
   }
   atomicCopyFile(candidateCover,coverTarget,srcHash);
   deliveredCoverFile=coverTarget;
   coverStatus='replaced';
   coverReplaced=true;
  }else{
   deliveredCoverFile=coverTarget;
   coverStatus='preserved_existing';
  }
 }else if(targetCoverExists){
  deliveredCoverFile=coverTarget;
  coverStatus='preserved_existing';
 }

 const mdTarget=path.join(packageDir,'descripcion.txt');
 const candidateMdFile=[markdownFile,episodeDir?path.join(episodeDir,'output/descripcion.txt'):null,episodeDir?path.join(episodeDir,'output/tiktok.md'):null].find(f=>typeof f==='string'&&f&&fs.existsSync(f));
 if(typeof markdownText==='string'&&markdownText.trim())atomicWriteFileBytes(mdTarget,Buffer.from(markdownText,'utf8'));
 else if(candidateMdFile)atomicCopyFile(candidateMdFile,mdTarget);
 else if(resolvedEditorial?.copy)atomicWriteFileBytes(mdTarget,Buffer.from(resolvedEditorial.copy,'utf8'));

 const sidecarTarget=path.join(deliveryDir,'.fabrica',path.basename(packageDir)+'.json');
 const deliveredAt=new Date().toISOString();
 const resolvedTitle=String(projectName||base).trim();
 const resolvedEpisodeId=(episodeDir?path.basename(episodeDir):null)||resolvedEditorial?.episodeId||null;
 atomic(sidecarTarget,{
  schemaVersion:'fabrica-delivery-1',
  projectId:projectId||null,
  episodeId:resolvedEpisodeId,
  projectName:resolvedTitle,
  title:resolvedTitle,
  slug:editorial.slugifyTopic(resolvedTitle),
  mp4File:path.basename(mp4Target),
  mp4Sha256:actualSha256,
  ...(durationSec!==null?{actualDurationSec:durationSec}:{}),
  deliveredAt,
 });

 try{
  editorial.markTopicDelivered({
   projectId:projectId||null,
   projectName:resolvedTitle,
   durationSec,
   deliveredAt,
   deliveredSha256:actualSha256,
   deliveredDir:packageDir,
  },{cfg:deliveryCfg});
 }catch{}

 return {dir:packageDir,file:mp4Target,coverFile:deliveredCoverFile,coverStatus,coverReplaced,...(previousCoverBackup?{previousCoverBackup}:{}),markdownFile:fs.existsSync(mdTarget)?mdTarget:null,sidecarFile:sidecarTarget,sha256:actualSha256,reused};
}

module.exports={cfg,telemetry,presenterProfile,retainPresenterTakes,editorial,visualStyles,radar,stageAudits,hash,canonical,fileHash,unwrapPlainScriptText,read,atomic,projectDir,manifestFile,relative,resolveFile,validateAllowedReadPath,resolveProjectMediaFile,resolveProjectSpecialFile,studioFile,list,context,save,pidAlive,lock,lockFile,voiceStatus,sessionFingerprint,montageStatus,resolveCanonicalEpisodeId,episodeDirectory,FLOW_FIXED_VISUAL_BLOCK_EN,FLOW_HOOK_VISUAL_PRESETS_EN,resolveFlowVisualBlockEn,FLOW_VOCAL_PROFILE_EN,FLOW_BACKGROUND_COLOR,FLOW_FIXED_BACKDROP_BLOCK_EN,FLOW_DEFAULT_STUDIO_BACKDROP_EN,resolveFlowBackdropForStyle,extractVisualStyleIdFromStory,hexRelativeLuma,formatFlowSpokenDialogue,sanitizeFlowEmphasisForCopy,extractOmittedPhraseForCopy,resolveSceneFlowDurationSec,buildFlowPromptScaffoldEn,flowScenes,status,prepareFlow,resolveFastFfprobe,probeFlowVideo,registerFlow,updateFlowSceneDialogueValidation,resetProjectFlow,recordMissingFlowScene,reserveFlowVisualAttempt,noteFlowVisualAttempt,finishFlowVisualAttempt,recordFlowDiagnostic,acceptFlowVisualFallback,runNode,parseTrailingJson,sanitizeDeliveryBaseName,archiveFinalToDeliveryDir,saveTikTokPackage};
