'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function makeWords(count, seedPhrase = 'Cuando diseñas una arquitectura con RAG y context window en producción revisas latencia y resultados reales.') {
  const tokens = seedPhrase.split(/\s+/).filter(Boolean);
  const out = [];
  while (out.length < count) {
    out.push(tokens[out.length % tokens.length]);
  }
  return out.join(' ');
}

function createIsolatedEnv(t) {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-editorial-test-'));
  const projectsRoot = path.join(tmpRoot, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const libraryRoot = path.join(tmpRoot, 'library');
  const deliveryDir = path.join(tmpRoot, 'videos-ia');
  const voiceRoot = path.join(libraryRoot, 'voices');
  fs.mkdirSync(studioData, { recursive: true });
  fs.mkdirSync(path.join(libraryRoot, 'fonts'), { recursive: true });
  fs.mkdirSync(voiceRoot, { recursive: true });
  fs.mkdirSync(deliveryDir, { recursive: true });
  fs.writeFileSync(path.join(libraryRoot, 'fonts', 'manifest.json'), JSON.stringify({ fonts: [] }), 'utf8');
  fs.writeFileSync(path.join(studioData, 'projects.json'), JSON.stringify([], null, 2), 'utf8');

  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const cfg = {
    root: REPO_ROOT,
    projectsRoot,
    studioData,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    exportsRoot: path.join(projectsRoot, 'exports'),
    engineRoot: path.join(REPO_ROOT, 'packages', 'postproduccion'),
    libraryRoot,
    voiceRoot,
    deliveryDir,
  };

  return { tmpRoot, projectsRoot, studioData, libraryRoot, deliveryDir, cfg };
}

const story = {
  singlePromise: 'Cómo saber qué pedido podemos cumplir hoy',
  presenter: false,
  evidence: [],
};

test('a brief seals the promise, presenter and evidence without binding stage directions', () => {
  const {validateStory} = require('../packages/core/editorial.cjs');
  const script = 'Quedan cinco cajas.';
  assert.deepEqual(validateStory(story, script), story);
  assert.deepEqual(validateStory({...story, narrativeSpine: {protagonist: 'Inés'}}, script), story);
  for (const [field, value] of [['singlePromise', ' '], ['presenter', 'yes'], ['evidence', null]]) {
    assert.throws(() => validateStory({...story, [field]: value}, script), new RegExp(field));
  }
});

function setupDraft(t, manual = false) {
  const editorial = require('../packages/core/editorial.cjs');
  const audits = require('../packages/core/stage-audits.cjs');
  const {cfg, studioData, projectsRoot} = createIsolatedEnv(t);
  const projectId = 'proj_evidence';
  const dir = path.join(projectsRoot, projectId, '00-guion');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(studioData, 'projects.json'), JSON.stringify([{id: projectId, scriptText: ''}]));
  const line = 'El cliente pidió 20 mil unidades.';
  const body = (' Revisa el correo del cliente y confirma el stock antes de responder.').repeat(13);
  const scriptText = manual ? line + '\r\n  "¿Cuándo?"\r\n' : line + body;
  if (manual) fs.writeFileSync(path.join(dir, 'manual-script.txt'), scriptText);
  const source = {url: 'https://example.org/pedido', date: '2026-01-01', fragment: 'Pedido de veinte mil unidades'};
  const claim = {id: 'pedido', kind: 'fact', claim: line, scriptQuote: line, source};
  const brief = {
    mode: 'directed', title: 'La fecha que prometiste al cliente', pillar: 'ia-vida-trabajo',
    thesis: 'Verifica el pedido antes de responder.', targetMinutes: 1, ...story, evidence: [claim],
  };
  const args = {projectId, cfg, stage: 'research'};
  const save = (text = scriptText, specification = brief) => editorial.saveProjectResearch(projectId, {
    brief: specification, researchMarkdown: 'Fuente del pedido ' + source.url, scriptText: text,
  }, {cfg});
  const prepare = (more = {}) => audits.prepareStageAuditPacket({...args, ...more});
  const seal = verdict => audits.sealStageAuditVerdict({...args, verdict});
  return {editorial, audits, args, dir, scriptText, brief, save, prepare, seal, claim, source};
}

function withBasis(scriptText, brief = story) {
  const passages = scriptText.trim().split(/(?<=\.)\s+/);
  const sha256 = createHash('sha256').update(scriptText.trim()).update('\0').update(brief.singlePromise.trim()).digest('hex');
  return {...brief, narrativeBasis: {opening: passages[0], payoff: passages.at(-1), sha256}};
}

function writeProfile(work, {narrative = true, naturalDuration, audiovisual, narrativeVersion} = {}) {
  fs.writeFileSync(path.join(work, 'direction-profile.json'), JSON.stringify({
    profile:'estudio', framing:'contexto-1', narrative, naturalDuration, audiovisual, narrativeVersion,
  }));
}

function pinEditorialCopies(work, voice) {
  const pin = path.join(work, 'direction-profile.json');
  const settings = JSON.parse(fs.readFileSync(pin, 'utf8'));
  const snapshot = (name, text) => {
    fs.writeFileSync(path.join(work, name), text);
    return createHash('sha256').update(text).digest('hex');
  };
  const hashes = {
    narrativeGuideSha256: snapshot('narrative.md', 'Guía del día en que se escribió el guion.\n'),
    voiceProfileSha256: snapshot('voice-profile.md', voice),
  };
  fs.writeFileSync(pin, JSON.stringify({...settings, ...hashes}));
  return hashes;
}

function narrativeProject(t, {
  delivery = 'creative', manual = false, narrative = true,
  naturalDuration, audiovisual, standalone = false,
} = {}) {
  const draft = setupDraft(t, manual);
  const {cfg, projectId} = draft.args;
  const work = path.join(cfg.projectsRoot, projectId, 'work');
  const topic = 'Cómo calcular el inventario disponible';
  if (!standalone) {
    fs.mkdirSync(work);
    const mode = manual ? 'manual_script' : 'topic';
    fs.writeFileSync(path.join(work, 'workflow-request.json'), JSON.stringify({delivery, mode, topic, minutes:2}));
    if (manual) fs.writeFileSync(path.join(work, 'direction-profile.json'), JSON.stringify({profile:'estudio'}));
    else writeProfile(work, {narrative, naturalDuration, audiovisual});
  }
  const legacy = ['style-profile.md', 'voice-samples/prueba.md', 'calibration/prueba.md'].map(name => {
    const file = path.join(cfg.libraryRoot, 'editorial', name);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file, 'Referencia sintética anterior de inventario.');
    return file;
  });
  const context = draft.editorial.buildEditorialContext({projectId, topic, minutes:2}, {cfg});
  return {...draft, context, legacy, topic, prompt:fs.readFileSync(context.creatorBrief0File, 'utf8')};
}

test('la guía es fija y el perfil no permite elegir otro archivo ni desactivarla', t => {
  for (const narrative of ['alternativa', 'narrative.md', '../otra', [true], 1, false, null]) {
    assert.throws(() => narrativeProject(t, {narrative}), {statusCode:409, message:/Perfil de dirección inválido/});
  }
  const {args, dir, editorial} = narrativeProject(t);
  fs.writeFileSync(path.join(dir, '../work/direction-profile.json'), JSON.stringify({profile:'estudio'}));
  assert.throws(() => editorial.narrativeProfile(args.projectId, {cfg:args.cfg}), {statusCode:409, message:/Falta la guía narrativa/});
});

test('perder el perfil de autoría impide escribir, guardar, revisar y pasar a voz con otra guía', async t => {
  const {args, dir, editorial, prepare, save, scriptText, audits} = narrativeProject(t);
  const work = path.join(dir, '../work');
  save(scriptText, withBasis(scriptText));
  fs.unlinkSync(path.join(work, 'direction-profile.json'));
  const error = {statusCode:409, message:/Falta la guía narrativa/};
  for (const mode of ['topic', 'radar', 'input_file', 'video_id']) {
    fs.writeFileSync(path.join(work, 'workflow-request.json'), JSON.stringify({delivery:'creative', mode, minutes:2}));
    assert.throws(() => editorial.buildEditorialContext({projectId:args.projectId}, {cfg:args.cfg}), error);
    assert.throws(() => save(scriptText, story), error);
    await assert.rejects(prepare(), error);
    assert.throws(() => audits.assertStageAuditGate({...args, purpose:'voice'}), error);
  }
});

test('el estado inicial, guion literal, prueba de presentador y voz reutilizada admiten una solicitud sin perfil', t => {
  const {args, dir, editorial} = setupDraft(t);
  const work = path.join(dir, '../work');
  fs.mkdirSync(work);
  for (const request of [{}, {mode:'manual_script'}, {mode:'topic', testPresenter:true}, {mode:'topic', reuseVoice:'original'}]) {
    fs.writeFileSync(path.join(work, 'workflow-request.json'), JSON.stringify({delivery:'creative', ...request}));
    assert.equal(editorial.narrativeProfile(args.projectId, {cfg:args.cfg}), null);
  }
});

test('si falta la guía o está vacía, escritura y revisión se detienen sin volver al perfil de la biblioteca', async t => {
  const {args, editorial, prepare, save, scriptText} = narrativeProject(t, {audiovisual:true, naturalDuration:true});
  const opts = {cfg:args.cfg};
  const file = path.join(REPO_ROOT, 'packages/production/narrative-legacy.md');
  assert.deepEqual(editorial.narrativeProfile(args.projectId, opts), {file, naturalDuration:true, audiovisual:true});
  save(scriptText, withBasis(scriptText));
  const error = {statusCode:409, message:/guía narrativa/};
  for (const [method, value] of [['lstatSync', undefined], ['readFileSync', '  \n']]) {
    const original = fs[method];
    const mock = t.mock.method(fs, method, (target, ...params) => target === file ? value : original(target, ...params));
    assert.throws(() => editorial.buildEditorialContext({projectId:args.projectId}, opts), error);
    await assert.rejects(prepare(), error);
    mock.mock.restore();
  }
});

test('la escritura vincula citas, guion y promesa antes de guardar sin exigir dos frases', t => {
  const {save, args, audits, editorial} = narrativeProject(t);
  const line = 'Puedes ofrecer tres cajas.';
  const script = '  Hay cinco cajas. Dos tienen dueño. ' + line + '\n';
  const brief = withBasis(script, {...story, singlePromise:'  ' + story.singlePromise + '\n'});
  const basis = brief.narrativeBasis;
  assert.throws(() => save(script, story), {code:'CREATIVE_METADATA_INVALID', message:/narrativeBasis/});
  for (const invalid of [null, {}, {...basis, opening:' '}, {...basis, opening:line},
    {...basis, payoff:''}, {...basis, payoff:'Puedes ofrecer cinco cajas.'}, {...basis, sha256:'0'.repeat(64)}]) {
    assert.throws(() => save(script, {...brief, narrativeBasis:invalid}), /narrativeBasis/);
  }
  const saved = save(script, brief).research;
  assert.deepEqual(saved.brief.narrativeBasis, basis);
  assert.equal(saved.thesis, story.singlePromise);
  assert.throws(() => save(script.replace('Dos', 'Tres'), saved.brief), /narrativeBasis.sha256/);
  assert.throws(() => save(script, {...saved.brief, singlePromise:'Qué cajas llegaron'}), /narrativeBasis.sha256/);
  assert.deepEqual(editorial.readProjectResearch(args.projectId, {cfg:args.cfg}).brief, saved.brief);
  assert.equal(audits.assertStageAuditGate({...args, purpose:'voice'}).status, 'draft');
  const single = save(line, withBasis(line)).research.brief;
  assert.equal(single.narrativeBasis.opening, line);
  assert.equal(single.narrativeBasis.payoff, line);
});

test('Studio permite editar el borrador sin convalidar la nueva locución', async t => {
  const {save, args, editorial, audits, prepare} = narrativeProject(t);
  const script = 'Hoy quedan tres cajas.';
  save(script, withBasis(script));
  const scriptText = script + ' Mañana llegarán dos.';
  const edited = editorial.updateProjectResearchDraft(args.projectId, {scriptText}, {cfg:args.cfg});
  assert.equal(edited.research.scriptDraft.trim(), scriptText);
  assert.throws(() => audits.assertStageAuditGate({...args, purpose:'voice'}), {code:'CREATIVE_DRAFT_CHANGED'});
  await assert.rejects(prepare(), /narrativeBasis.sha256/);
  save(scriptText, withBasis(scriptText));
  assert.equal(audits.assertStageAuditGate({...args, purpose:'voice'}).status, 'draft');
});

test('la revisión rechaza un guion generado si se elimina la base narrativa', async t => {
  const {dir, save, prepare, scriptText, brief} = narrativeProject(t, {delivery:'publication'});
  const script = scriptText + ' ' + makeWords(180, 'Cuenta las cajas que quedan y separa las que ya se vendieron.');
  const saved = save(script, withBasis(script, brief)).research.brief;
  delete saved.narrativeBasis;
  fs.writeFileSync(path.join(dir, 'brief.json'), JSON.stringify(saved));
  await assert.rejects(prepare(), /narrativeBasis/);
});

test('las reservas se anclan al guion literal y cuentan una sola vez al guardar y al leer', t => {
  const script = 'Abre la caja. Mira la caja.';
  const moment = {id:'voz', sound:'dialogue', purpose:'Escuchar el resultado', after:'Abre la caja.', durationMs:1800,
    source:{file:'assets/toma.mp4',url:'https://example.org/clip',sha256:'e'.repeat(64),durationMs:4000,startMs:1000,endMs:2800},
    subtitles:[{startMs:0,endMs:1800,text:'Listo.'}]};
  const storyBeats = [moment, {id:'ini',sound:'sfx',purpose:'Apertura',after:'START',durationMs:1200},
    {id:'fin',sound:'silence',purpose:'Cierre',after:'END',durationMs:1000}];
  const brief = withBasis(script, {...story, title:'Prueba', storyBeats});
  const {save,editorial,args} = narrativeProject(t, {audiovisual:true});
  const before = save(script,withBasis(script)).research.estimatedDurationSec;
  const saved = save(script,brief).research;
  assert.deepEqual(saved.brief.storyBeats.map(b=>b.afterWord),[0,3,6]);
  assert.equal(saved.scriptDraft.trim(),script);
  const read = editorial.readProjectResearch(args.projectId,{cfg:args.cfg});
  assert.deepEqual(read.brief.storyBeats, saved.brief.storyBeats);
  assert.equal(read.estimatedDurationSec, saved.estimatedDurationSec);
  assert.ok(Math.abs(read.estimatedDurationSec-before-4)<0.001);
  for (const changes of [{after:'la caja.'},{after:'nada'},{subtitles:[]},{durationMs:1200},
    {subtitles:[{startMs:1,endMs:2100,text:'Fuera.'}]},{source:{...moment.source, file:'assets/../a.mp4'}}])
    assert.throws(()=>save(script,{...brief,storyBeats:[{...moment,...changes}]}));
  assert.throws(()=>save(script,{...brief,storyBeats:[moment,{...moment,id:'dos'}]}));
  const standard = narrativeProject(t);
  assert.equal(standard.save(script,brief).research.brief.storyBeats,undefined);
});

test('explicación v2 ancla la conexión y la demostración sin crear huecos en la voz', t => {
  const {save, dir, editorial, args} = narrativeProject(t, {audiovisual:true});
  const work = path.join(dir, '../work');
  writeProfile(work, {audiovisual:true, narrativeVersion:2});
  pinEditorialCopies(work, 'Perfil de prueba.');
  const script = '¿Quedan cajas? Llegaron seis. Separamos dos. Quedan cuatro.';
  const mark = (id, after) => ({id, purpose:'Ver el cambio en las cajas', after, sound:'voice', durationMs:0});
  const bridge = mark('bridge', '¿Quedan cajas?');
  const cause = mark('cause', 'Llegaron seis.');
  const effect = mark('effect', 'Quedan cuatro.');
  const plan = {...withBasis(script), narrativeMode:'explanation',
    openingVisual:'Las cajas entran al almacén mientras se oye la pregunta.', storyBeats:[effect, cause, bridge]};
  const invalid = {code:'CREATIVE_METADATA_INVALID'};
  for (const patch of [
    {narrativeMode:undefined}, {narrativeMode:'otro'}, {openingVisual:'  '}, {storyBeats:undefined},
    ...[bridge, cause, effect].map(beat => ({storyBeats:plan.storyBeats.filter(row => row !== beat)})),
    {storyBeats:[bridge, cause, {...effect, after:cause.after}]},
    {storyBeats:[bridge, {...cause, after:'END'}, effect]},
    {storyBeats:[{...bridge, after:'START'}, cause, effect]},
    {storyBeats:[bridge, {...cause, after:'No está.'}, effect]},
    {storyBeats:[bridge, {...cause, sound:'silence', durationMs:250}, effect]},
  ]) assert.throws(() => save(script, {...plan, ...patch}), invalid);
  const saved = save(script, plan).research;
  assert.equal(saved.brief.narrativeMode, 'explanation');
  assert.equal(saved.brief.openingVisual, plan.openingVisual);
  assert.deepEqual(saved.brief.storyBeats.map(b => [b.id, b.afterWord]), [['bridge',2],['cause',4],['effect',8]]);
  const overlap = save(script, {...plan, storyBeats:[bridge, {...cause, after:'START'}, effect]}).research;
  assert.deepEqual(overlap.brief.storyBeats.map(b => b.afterWord), [0, 2, 8]);
  const pin = path.join(work, 'direction-profile.json');
  const snapshot = JSON.parse(fs.readFileSync(pin));
  delete snapshot.narrativeVersion;
  fs.writeFileSync(pin, JSON.stringify(snapshot));
  assert.throws(() => editorial.narrativeProfile(args.projectId, {cfg:args.cfg}), /no coincide con el borrador/);
});

test('otras intenciones en v2 conservan la libertad de crear sin marcas de explicación', t => {
  const {save, dir, scriptText} = narrativeProject(t, {audiovisual:true});
  const work = path.join(dir, '../work');
  writeProfile(work, {audiovisual:true, narrativeVersion:2});
  pinEditorialCopies(work, 'Perfil de prueba.');
  const saved = save(scriptText, {...withBasis(scriptText), narrativeMode:'other'}).research.brief;
  assert.equal(saved.narrativeMode, 'other');
  assert.equal(saved.storyBeats, undefined);
  assert.equal(saved.openingVisual, undefined);
});

test('la duración libre no convierte la reserva de dos minutos en una meta editorial', t => {
  const {editorial, args, context, prompt, topic} = narrativeProject(t, {naturalDuration:true});
  assert.ok(prompt.includes(topic));
  assert.equal(context.durationBudget, null);
  assert.deepEqual(context.voiceSamples, []);
  assert.deepEqual(context.calibrationPairs, []);
  assert.doesNotMatch(prompt, /Duración orientativa|360 palabras|Referencias de voz|Referencia sintética|voice-samples|calibration/);
  const scriptText = 'Hay cinco cajas. Dos tienen dueño. Puedes ofrecer tres.';
  editorial.saveProjectResearch(args.projectId, {brief:withBasis(scriptText), scriptText}, {cfg:args.cfg});
  const research = editorial.readProjectResearch(args.projectId, {cfg:args.cfg});
  assert.equal(research.targetMinutes, null);
  assert.ok(research.estimatedDurationSec > 0);
});

test('dos minutos explícitos se conservan en un encargo creativo con perfil narrativo', t => {
  const {prompt, context, save, scriptText, brief} = narrativeProject(t);
  assert.match(prompt, /Duración orientativa .*2 min/);
  assert.equal(context.durationBudget.targetMinutes, 2);
  assert.equal(save(scriptText, withBasis(scriptText, brief)).research.targetMinutes, 2);
});

test('los proyectos anteriores sin copias conservan la guía y el contrato de publicación', async t => {
  const {prompt, context, dir, save, prepare, audits, args, seal, source, brief} = narrativeProject(t, {delivery:'publication'});
  assert.match(prompt, /Duración orientativa .*2 min/);
  assert.doesNotMatch(prompt, /Referencias de voz|Referencia sintética|voice-samples|calibration/);
  const script = 'El cliente pidió 20 mil unidades. ' + makeWords(345, 'Cuenta las cajas que quedan y separa las que ya se vendieron.');
  const result = save(script, withBasis(script, brief));
  assert.equal(result.research.targetMinutes, 2);
  const thesis = brief.singlePromise;
  assert.equal(result.research.brief.thesis, thesis);
  assert.equal(result.registryTopic.thesis, thesis);
  assert.equal(context.styleProfileFile, path.join(REPO_ROOT, 'packages/production/narrative-legacy.md'));
  assert.equal(context.styleProfile, fs.readFileSync(context.styleProfileFile, 'utf8'));
  assert.ok(!prompt.includes(context.styleProfile.trim()));
  const packet = await prepare();
  assert.deepEqual(packet.filesToRead, [path.join(dir, 'script-draft.md'), context.styleProfileFile]);
  const stored = JSON.parse(fs.readFileSync(packet.packetFile, 'utf8'));
  assert.equal(stored.blindProtocol, true);
  assert.deepEqual(stored.requiredChecks, ['comprehension', 'progression', 'resolution', 'oralVoice']);
  assert.deepEqual(stored.rubric, audits.STAGE_SPECS.research.rubric);
  const text = stored.rubric.join('\n');
  assert.match(text, /^progression\..*ejemplo, sujeto o perspectiva.*quién hace qué/m);
  assert.match(text, /^resolution\..*final es abierto.*desenlace.*expectativa.*apertura/m);
  assert.match(text, /^progression\..*consecuencia.*objetivo.*interés.*dónde y por qué/m);
  assert.match(text, /^resolution\..*curiosidad inicial.*efecto buscado.*se sostiene con lo contado/m);
  seal(approveClaim(packet, source));
  assert.equal(audits.verifyStageAuditSeal(args).passed, true);
});

test('la actualización solo alcanza al perfil predeterminado anterior, una vez y sin seguir enlaces', t => {
  const {cfg, tmpRoot} = createIsolatedEnv(t);
  const editorial = require('../packages/core/editorial.cjs');
  const opts = {cfg};
  const {styleFile} = editorial.resolveEnv(opts);
  assert.equal(editorial.upgradeDefaultVoice(opts), false);
  assert.equal(fs.existsSync(styleFile), false);
  fs.mkdirSync(path.dirname(styleFile), {recursive:true});
  const previous = '# Voz de Ciro\n\nPor defecto habla de tú a tú en español peruano natural, con las observaciones y el humor de Ciro.\n';
  const outside = path.join(tmpRoot, 'outside.md');
  fs.writeFileSync(outside, previous);
  fs.symlinkSync(outside, styleFile);
  assert.equal(editorial.upgradeDefaultVoice(opts), false);
  assert.ok(fs.lstatSync(styleFile).isSymbolicLink());
  fs.unlinkSync(styleFile);
  fs.writeFileSync(styleFile, previous);
  assert.equal(editorial.upgradeDefaultVoice(opts), true);
  editorial.ensureEditorialFiles(opts);
  const defaults = path.join(REPO_ROOT, 'packages/production/voice.md');
  assert.equal(fs.existsSync(styleFile), false);
  assert.equal(editorial.readStyleProfile(opts), fs.readFileSync(defaults, 'utf8'));
  assert.equal(editorial.buildEditorialContext({}, opts).styleProfileFile, defaults);
  assert.equal(fs.existsSync(styleFile), false);
  assert.equal(editorial.upgradeDefaultVoice(opts), false);
  const custom = previous + 'Para estas historias prefiere un registro formal.';
  editorial.saveStyleProfile(custom, opts);
  assert.equal(editorial.upgradeDefaultVoice(opts), false);
  assert.equal(editorial.readStyleProfile(opts), custom + '\n');
  assert.equal(editorial.buildEditorialContext({}, opts).styleProfileFile, styleFile);
});

test('Studio cambia la voz de nuevos encargos y la promoción conserva la que recibió el autor', async t => {
  const {args, editorial, dir, save, audits, prepare, seal, source, brief, scriptText} = narrativeProject(t);
  const {cfg, projectId} = args;
  const work = path.join(dir, '../work');
  const opts = {cfg};
  const voice = 'En este episodio conversa con calma y da tiempo para pensar.\n';
  editorial.saveStyleProfile(voice, opts);
  const hashes = pinEditorialCopies(work, editorial.readStyleProfile(opts));
  const script = scriptText + ' ' + makeWords(215, 'Cuenta las cajas disponibles y separa las vendidas.');
  save(script, withBasis(script, brief));
  const laterVoice = 'En los próximos episodios utiliza un registro más informal.\n';
  editorial.saveStyleProfile(laterVoice, opts);
  pinEditorialCopies(work, laterVoice);
  assert.throws(() => audits.assertStageAuditGate({...args, purpose:'voice'}), /borrador guardado/);
  pinEditorialCopies(work, voice);
  const ctx = editorial.buildEditorialContext({projectId, topic:'Inventario'}, opts);
  assert.equal(ctx.styleProfile, voice);
  assert.equal(ctx.styleProfileFile, path.join(work, 'voice-profile.md'));
  assert.equal(ctx.narrativeGuideFile, path.join(work, 'narrative.md'));
  assert.deepEqual(ctx.voiceSamples, []);
  assert.deepEqual(ctx.calibrationPairs, []);
  assert.doesNotMatch(fs.readFileSync(ctx.creatorBrief0File, 'utf8'), /con calma|informal|Guía del día|Referencia sintética/);
  fs.writeFileSync(path.join(work, 'workflow-request.json'), JSON.stringify({delivery:'publication', mode:'topic', minutes:2}));
  save(script, withBasis(script, brief));
  pinEditorialCopies(work, laterVoice);
  await assert.rejects(prepare(), /borrador guardado/);
  pinEditorialCopies(work, voice);
  const packet = await prepare();
  assert.deepEqual(packet.filesToRead, [path.join(dir, 'script-draft.md'), ctx.narrativeGuideFile, ctx.styleProfileFile]);
  const {seal:approved} = seal(approveClaim(packet, source));
  for (const [key, value] of Object.entries(hashes)) assert.equal(approved.inputHashes[key], value);
  assert.equal(editorial.readStyleProfile(opts), laterVoice);
  assert.equal(audits.verifyStageAuditSeal(args).passed, true);
  const replaced = pinEditorialCopies(work, laterVoice);
  assert.throws(() => audits.verifyStageAuditSeal(args), /borrador guardado/);
  const metaFile = path.join(dir, 'meta.json');
  fs.writeFileSync(metaFile, JSON.stringify({...JSON.parse(fs.readFileSync(metaFile, 'utf8')), ...replaced}));
  assert.equal(audits.verifyStageAuditSeal(args).status, 'stale');
});

test('una copia alterada, ausente, enlazada o sin huellas no admite volver a la biblioteca', async t => {
  const {args, editorial, dir, save, scriptText, audits, prepare, legacy} = narrativeProject(t);
  const work = path.join(dir, '../work');
  const voice = fs.readFileSync(legacy[0], 'utf8');
  const hashes = pinEditorialCopies(work, voice);
  const context = () => editorial.buildEditorialContext({projectId:args.projectId}, {cfg:args.cfg});
  const pin = path.join(work, 'direction-profile.json');
  const ready = fs.readFileSync(pin, 'utf8');
  fs.writeFileSync(pin, JSON.stringify({...JSON.parse(ready), pendingAuthorship: {}}));
  assert.throws(context, /terminar de fijar el perfil/);
  fs.writeFileSync(pin, ready);
  save(scriptText, withBasis(scriptText));
  const invalid = {statusCode:409, message:/narrative\.md|voice-profile\.md|borrador guardado/};
  for (const name of ['voice-profile.md', 'narrative.md']) {
    const file = path.join(work, name);
    fs.appendFileSync(file, 'Cambio');
    assert.throws(context, invalid);
    assert.throws(() => save(scriptText, withBasis(scriptText)), invalid);
    assert.throws(() => audits.assertStageAuditGate({...args, purpose:'voice'}), invalid);
    await assert.rejects(prepare(), invalid);
    fs.unlinkSync(file);
    assert.throws(context, invalid);
    fs.symlinkSync(legacy[0], file);
    assert.throws(context, invalid);
    fs.unlinkSync(file);
    pinEditorialCopies(work, voice);
  }
  for (const partial of [{}, {voiceProfileSha256:hashes.voiceProfileSha256}, {narrativeGuideSha256:hashes.narrativeGuideSha256}]) {
    fs.writeFileSync(path.join(work, 'direction-profile.json'), JSON.stringify({narrative:true, ...partial}));
    assert.throws(context, invalid);
  }
  fs.unlinkSync(path.join(dir, 'meta.json'));
  pinEditorialCopies(work, '  \n');
  assert.throws(context, /está vacía/);
});

test('sin personalización, la CLI y la revisión usan la misma voz de fábrica sin copiarla a Studio', async t => {
  const {editorial, args, dir, save, prepare} = setupDraft(t);
  const opts = {cfg:args.cfg};
  const ctx = editorial.buildEditorialContext({projectId:args.projectId}, opts);
  const file = path.join(REPO_ROOT, 'packages/production/voice.md');
  assert.equal(ctx.styleProfileFile, file);
  assert.equal(ctx.styleProfile, fs.readFileSync(file, 'utf8'));
  save();
  assert.deepEqual((await prepare()).filesToRead, [path.join(dir, 'script-draft.md'), file]);
  assert.equal(fs.existsSync(editorial.resolveEnv(opts).styleFile), false);
});

test('la CLI fuera del flujo conserva su perfil, sus muestras y sus calibraciones', async t => {
  const {prompt, legacy, dir, save, prepare, audits} = narrativeProject(t, {standalone:true});
  assert.match(prompt, /Referencias de voz/);
  assert.match(prompt, /Referencia sintética/);
  assert.match(prompt, /Duración orientativa .*2 min/);
  for (const file of legacy.slice(1)) assert.ok(prompt.includes(file));
  save();
  const packet = await prepare();
  assert.deepEqual(packet.filesToRead, [path.join(dir, 'script-draft.md'), ...legacy]);
  assert.deepEqual(JSON.parse(fs.readFileSync(packet.packetFile, 'utf8')).rubric, audits.STAGE_SPECS.research.rubric);
});

test('la revisión de un guion literal se limita al respaldo factual', async t => {
  const {dir, save, prepare, scriptText, editorial, legacy, args, audits} = narrativeProject(t, {delivery:'publication', manual:true});
  fs.writeFileSync(legacy[0], '');
  const ctx = editorial.buildEditorialContext({projectId:args.projectId}, {cfg:args.cfg});
  assert.equal(ctx.styleProfileFile, null);
  assert.deepEqual(ctx.voiceSamples, []);
  assert.deepEqual(ctx.calibrationPairs, []);
  save();
  const packet = await prepare();
  assert.deepEqual(packet.filesToRead, [path.join(dir, 'script-draft.md')]);
  assert.deepEqual(packet.requiredChecks, ['factualCoverage']);
  const {blindProtocol, rubric} = JSON.parse(fs.readFileSync(packet.packetFile, 'utf8'));
  assert.equal(blindProtocol, false);
  assert.deepEqual(rubric, audits.STAGE_SPECS.research.rubric);
  assert.equal(fs.readFileSync(packet.filesToRead[0], 'utf8'), scriptText);
});

for (const delivery of ['creative', 'publication']) {
  test(`openingVisual se conserva solo en guiones generados con guía narrativa y es opcional (${delivery})`, t => {
    const openingVisual = 'La caja marcada en rojo ya está reservada.';
    const brief = {...story, title:'Inventario de prueba'};
    const script = 'Esa ya tiene dueño. ' + makeWords(345, 'Cuenta las cajas que quedan y separa las que ya se vendieron.');
    for (const manual of [false, true]) {
      const {args, dir, editorial, save, scriptText} = narrativeProject(t, {delivery, manual});
      const text = manual ? scriptText : script;
      const check = (input, expected) => {
        const saved = save(text, manual ? input : withBasis(text, input)).research;
        const stored = JSON.parse(fs.readFileSync(path.join(dir, 'brief.json'), 'utf8'));
        const read = editorial.readProjectResearch(args.projectId, {cfg:args.cfg});
        for (const result of [saved.brief, stored, read.brief]) {
          assert.equal(result.singlePromise, story.singlePromise);
          assert.equal(result.schemaVersion, 'editorial-brief-3');
          if (expected) assert.equal(result.openingVisual, openingVisual);
          else assert.equal(Object.hasOwn(result, 'openingVisual'), false);
        }
        assert.equal(read.scriptDraft, manual ? text : text + '\n');
      };
      check({...brief, openingVisual}, !manual);
      if (!manual) check(brief, false);
    }
  });
}

test('creative facts normalize once, keep source integrity and require review at publication', async t => {
  const {editorial, audits, args, dir, scriptText, claim, source, prepare, seal} = setupDraft(t);
  const work = path.join(dir, '..', 'work');
  fs.mkdirSync(work);
  writeProfile(work);
  const request = delivery => fs.writeFileSync(path.join(work, 'workflow-request.json'),
    JSON.stringify({delivery, mode:'topic', minutes:1, presenter:true}));
  const save = (brief, researchMarkdown) => editorial.saveProjectResearch(args.projectId,
    {brief:withBasis(scriptText, brief), scriptText, researchMarkdown}, {cfg:args.cfg}).research;
  const fact = {scriptQuote:claim.scriptQuote, source:{url:source.url, fragment:source.fragment}};
  const input = {title:'El pedido', singlePromise:story.singlePromise, evidence:[fact], presenter:false};
  request('creative');
  for (const singlePromise of ['El último tren de Lima', 'Descubrir cómo se conserva una semilla']) {
    assert.equal(save({singlePromise}).title, singlePromise);
  }
  const draft = save(input);
  assert.equal(draft.brief.presenter, true);
  assert.equal(draft.brief.targetMinutes, 1);
  assert.equal(draft.thesis, input.singlePromise);
  assert.equal(draft.sourcesCount, 1);
  assert.equal(draft.brief.pillar, undefined);
  assert.equal(fs.existsSync(path.join(dir, 'research.md')), false);
  const [row] = draft.brief.evidence;
  assert.deepEqual([row.kind, row.id, row.claim, row.source.fragment], ['fact', 'f1', fact.scriptQuote, source.fragment]);
  assert.match(row.source.date, /^\d{4}-\d\d-\d\d$/);
  assert.throws(() => save({...input, evidence:[{...fact, scriptQuote:'cita inventada'}]}), /atribución|cita literal/);
  assert.throws(() => save({...input, evidence:[{scriptQuote:claim.scriptQuote}]}), /HTTPS/);
  request('publication');
  assert.throws(() => save(draft.brief), /research.md/);
  const published = save(draft.brief, 'Fuente ' + source.url);
  assert.equal(published.brief.pillar, null);
  assert.equal(published.scriptDraft, draft.scriptDraft);
  assert.deepEqual(published.brief.evidence, draft.brief.evidence);
  assert.throws(() => audits.assertStageAuditGate({...args, purpose:'voice'}), {code:'STAGE_AUDIT_REQUIRED'});
  const packet = await prepare();
  seal(approveClaim(packet, row.source, false, row.id));
  assert.equal(audits.assertStageAuditGate({...args, purpose:'voice'}).passed, true);
});

function approval(packet, manual = false) {
  return {
    authorId: 'author-session', reviewerId: manual ? 'facts' : 'reader', status: 'pass',
    summary: 'El giro de la caja se entiende tras leer la carta.',
    ...(manual ? {} : {blindReviewerId: 'listener', blindTakeaway: 'Confirma el stock antes de contestar al cliente.'}),
    checks: Object.fromEntries(packet.requiredChecks.map(k => [k, true])),
    reviewedItems: packet.expectedItems, failedItems: [],
    factReview: {reviewerId: 'facts', complete: true, issues: [], decisions: [], sources: [],
      evidenceSha256: packet.evidenceSha256, scriptDraftSha256: packet.inputHashes.scriptDraftSha256},
  };
}

function approveClaim(packet, source, manual = false, id = 'pedido') {
  const accepted = approval(packet, manual);
  accepted.factReview.decisions.push({id, verdict: 'supported', reason: 'Coincide con lo solicitado.'});
  accepted.factReview.sources.push({id, url: source.url, excerpt: source.fragment,
    sha256: createHash('sha256').update(source.fragment).digest('hex'), checkedAt: new Date().toISOString()});
  return accepted;
}

test('facts need citations, exact script passages and valid dates, hypotheses stay separate', (t) => {
  const {editorial, claim, source, scriptText} = setupDraft(t);
  for (const patch of [{source: null}, {scriptQuote: 'Nadie compró'}, {kind: 'other'}, {source: {...source, fragment: ''}},
    {source: {...source, date: '2026-02-30'}}, {source: {...source, url: 'file:///script.txt'}}]) {
    assert.throws(() => editorial.validateStory({...story, evidence: [{...claim, ...patch}]}, scriptText));
  }
  assert.throws(() => editorial.validateStory({...story, evidence: [claim, claim]}, scriptText), /duplicado/);
  const imagery = {...claim, kind: 'metaphor', claim: 'Una caja representa el stock.', source: null, scriptQuote: ''};
  assert.equal(editorial.validateStory({...story, evidence: [imagery]}, scriptText).evidence[0].source, null);
});

test('the seal rejects omitted facts, unrelated quotes, self-review, rewritten verdicts and stale inputs', async t => {
  const {args, audits, editorial, source, save, dir, prepare, seal} = setupDraft(t);
  save();
  assert.throws(() => editorial.promoteProjectResearchToVoice(args.projectId, {cfg: args.cfg}), {code: 'STAGE_AUDIT_REQUIRED'});
  const packet = await prepare();
  assert.equal(packet.maxAttempts, 3);
  assert.equal(packet.filesToRead.some(f => f.endsWith('research.md')), false);
  const ok = approveClaim(packet, source);
  assert.throws(() => seal(approval(packet)), {code: 'FACTS_INCOMPLETE'});
  for (const key of ['evidenceSha256', 'scriptDraftSha256']) {
    const wrongHash = structuredClone(ok);
    wrongHash.factReview[key] = 'a'.repeat(64);
    assert.throws(() => seal(wrongHash), {code: 'FACTS_INCOMPLETE'});
  }
  const missing = structuredClone(ok);
  missing.factReview.sources[0].excerpt = 'Otro pedido.';
  assert.throws(() => seal(missing), {code: 'FACTS_INCOMPLETE'});
  assert.throws(() => seal({...ok, correctedScript: 'Yo corrijo.'}), {code: 'SELF_APPROVAL_FORBIDDEN'});
  assert.throws(() => seal({...ok, authorId: 'reader'}), {code: 'SELF_APPROVAL_FORBIDDEN'});
  assert.throws(() => seal({...ok, reviewerId: 'facts'}), {code: 'SELF_APPROVAL_FORBIDDEN'});
  for (const id of [undefined, ok.authorId, ok.reviewerId, ok.factReview.reviewerId]) {
    assert.throws(() => seal({...ok, blindReviewerId: id}), {code: 'SELF_APPROVAL_FORBIDDEN'});
  }
  fs.appendFileSync(path.join(dir, 'research.md'), 'Datos nuevos.');
  assert.throws(() => seal(ok), {code: 'AUDIT_INPUTS_STALE'});
  await prepare();
  assert.equal(seal(ok).promoted, true);
  assert.equal(audits.verifyStageAuditSeal(args).passed, true);
  editorial.saveStyleProfile('La voz de Ciro en Perú emplea pausas para reforzar el relato.', {cfg: args.cfg});
  assert.equal(audits.verifyStageAuditSeal(args).passed, true);
  fs.appendFileSync(path.join(dir, 'script-draft.md'), ' Texto adicional.');
  assert.equal(audits.verifyStageAuditSeal(args).status, 'stale');
});

test('two author revisions require fresh independent reviews, the third rejection stays rejected', async t => {
  const {prepare, save, seal, scriptText, source, audits, args} = setupDraft(t);
  for (let i = 1; i <= 3; i++) {
    save(scriptText + ' Revisión ' + i + '.');
    const packet = await prepare();
    assert.equal(packet.attempt, i);
    const verdict = approveClaim(packet, source);
    if (i > 1) assert.throws(() => seal(verdict), {code: 'SELF_APPROVAL_FORBIDDEN'});
    const rejected = seal({...verdict, status: 'fail', failedItems: [{item: 'ending', defect: 'No cierra el pedido.'}]});
    assert.equal(rejected.passed, false);
    assert.equal(rejected.seal.escalationRequired, i === 3);
  }
  assert.equal(audits.verifyStageAuditSeal(args).passed, false);
  assert.equal((await prepare()).escalationRequired, true);
  const exhausted = await prepare();
  assert.equal(exhausted.attempt, 4);
  assert.throws(() => seal(approveClaim(exhausted, source)), {code: 'AUDIT_ATTEMPTS_EXHAUSTED'});
  save(scriptText + ' Revisión 1.');
  assert.equal((await prepare()).escalationRequired, true);
  save(scriptText + ' Revisión corregida.');
  assert.equal(audits.getProjectStageAudits(args.projectId, args).research.escalationRequired, false);
  assert.equal((await prepare()).attempt, 1);
});

test('el mismo guion manual agotado solo admite un ciclo nuevo con evidencia corregida', async t => {
  const {args, audits, dir, save, prepare, source, seal} = setupDraft(t, true);
  save();
  for (let i = 1; i <= 3; i++) {
    const packet = await prepare();
    seal({...approveClaim(packet, source, true), status: 'fail', failedItems: [{item: 'pedido', defect: 'Falta respaldo.'}]});
  }
  const file = path.join(dir, 'brief.json');
  const brief = JSON.parse(fs.readFileSync(file));
  brief.updatedAt = '2026-01-01';
  brief.evidence[0].id = 'renombrado';
  brief.evidence[0].source.date = '2025-12-30';
  brief.evidence[0].source.fragment += '  ';
  fs.writeFileSync(file, JSON.stringify(brief));
  fs.appendFileSync(path.join(dir, 'research.md'), 'Notas de trabajo.');
  const stale = audits.verifyStageAuditSeal(args);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.escalationRequired, true);
  assert.equal(stale.failedItems[0].item, 'pedido');
  assert.equal((await prepare()).escalationRequired, true);
  brief.evidence[0].source.fragment = 'El pedido de veinte mil unidades consta en el correo del cliente.';
  fs.writeFileSync(file, JSON.stringify(brief));
  assert.equal(audits.verifyStageAuditSeal(args).escalationRequired, false);
  const next = await prepare();
  assert.equal(next.attempt, 1);
  seal({...approveClaim(next, source, true), status: 'fail', failedItems: [{item: 'pedido', defect: 'Sigue sin respaldo.'}]});
  assert.equal(fs.readdirSync(path.join(dir, 'audit-attempts')).length, 4);
  save();
  assert.equal((await prepare()).escalationRequired, true);
});

test('manual text is byte-identical, free of length and voice scoring, and still needs factual clearance', async t => {
  const {dir, save, scriptText, source, prepare, seal, args, editorial} = setupDraft(t, true);
  assert.throws(() => save(scriptText.trim()), /literalmente/);
  assert.deepEqual(save().research.sources, [source.url]);
  assert.equal(fs.readFileSync(path.join(dir, 'script-draft.md'), 'utf8'), scriptText);
  assert.throws(() => editorial.updateProjectResearchDraft(args.projectId, {scriptText: 'Otro texto'}, {cfg: args.cfg}), /protegido/);
  const packet = await prepare();
  assert.deepEqual(packet.requiredChecks, ['factualCoverage']);
  assert.throws(() => seal(approval(packet, true)), {code: 'FACTS_INCOMPLETE'});
  assert.equal(seal(approveClaim(packet, source, true)).passed, true);
});

test('editorial memory initializes cleanly, syncs history from workspace/delivery, and balances 5 pillars', (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const { studioData, deliveryDir, cfg } = createIsolatedEnv(t);

  // Seed one active project and one archived video folder in deliveryDir
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: 'proj_legacy_1',
        name: 'Tu IA inventó un trámite',
        scriptText: 'Tu IA inventó un trámite cuando tres bots responden por una pizza.',
        createdAt: '2026-11-23T08:00:00.000Z',
        updatedAt: '2026-11-23T09:00:00.000Z',
      },
    ], null, 2),
  );
  const archivedDir = path.join(deliveryDir, 'Video Archivado Antiguo');
  fs.mkdirSync(archivedDir, { recursive: true });
  fs.writeFileSync(path.join(archivedDir, 'Video Archivado Antiguo.mp4'), Buffer.alloc(64));

  const synced = editorial.syncRegistryFromWorkspaceAndDelivery({ cfg });
  assert.equal(synced.ok, true);
  assert.equal(synced.added, 2);
  assert.equal(synced.totalTopics, 2);

  const rotation = editorial.suggestNextPillar({ cfg });
  assert.equal(rotation.rankedPillars.length, 5);
  assert.notEqual(rotation.recommendedPillar.id, 'ia-vida-trabajo');

  const ctx = editorial.buildEditorialContext({ minutes: 3 }, { cfg });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.format, '9:16-vertical');
  assert.equal(ctx.modeSuggestion, 'autonomous');
  assert.equal(ctx.durationBudget.targetMinutes, 3);
  assert.equal(ctx.durationBudget.targetWords, 540);
  assert.equal(ctx.existingTopicsCount, 2);
  assert.match(ctx.styleProfile, /Voz de Ciro/i);
  assert.match(ctx.styleProfile, /Perú|peruano/i);
  assert.equal(ctx.styleProfile, fs.readFileSync(path.join(REPO_ROOT, 'packages/production/voice.md'), 'utf8'));
  assert.doesNotMatch(ctx.styleProfile, /Midudev/i);
  assert.ok(Array.isArray(ctx.voiceSamples));
  assert.equal(ctx.voiceSamplesCount, 0);

  const sample = editorial.addVoiceSample(
    {
      title: 'Prueba de voz propia',
      text: 'Si tú le pides a la IA que te genere algo sin revisar la estructura ni las casuísticas, ahí sí puede salir caro en producción.',
      notes: 'Muestra de prueba unitaria',
    },
    { cfg },
  );
  assert.equal(sample.ok, true);
  assert.equal(sample.fileName, '001-prueba-de-voz-propia.md');
  const ctxAfterSample = editorial.buildEditorialContext({ minutes: 1.5 }, { cfg });
  assert.equal(ctxAfterSample.voiceSamplesCount, 1);
  assert.equal(ctxAfterSample.voiceSamples[0].fileName, '001-prueba-de-voz-propia.md');
  assert.match(ctxAfterSample.voiceSamples[0].content, /casuísticas/i);
});

test('anti-duplication engine blocks exact/near-duplicate topics and flags recycled examples', (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const { cfg } = createIsolatedEnv(t);
  editorial.ensureEditorialFiles({ cfg });

  editorial.saveRegistry(
    {
      schemaVersion: 'editorial-topics-registry-1',
      topics: [
        {
          id: 'topic_tu-ia-invento-un-tramite',
          slug: 'tu-ia-invento-un-tramite',
          title: 'Tu IA inventó un trámite',
          pillar: 'ia-vida-trabajo',
          thesis: 'Meter tres bots para consultar un estado simple crea burocracia cara en vez de resolver el problema.',
          keyTerms: ['agentes', 'bots', 'automatización', 'burocracia'],
          examplesUsed: ['preguntar dónde está un pedido de pizza a tres bots', 'factura pagada o pendiente'],
          status: 'delivered',
          createdAt: '2026-11-23T08:00:00.000Z',
        },
      ],
    },
    { cfg },
  );

  // 1. Fresh distinct topic -> clear
  const fresh = editorial.checkTopicDuplication(
    {
      title: 'Por qué tu RAG devuelve respuestas malas aunque el modelo sea top',
      thesis: 'El cuello de botella de un sistema RAG casi siempre está en el chunking y los embeddings, no en el LLM final.',
      pillar: 'dev-automatizacion',
      keyTerms: ['RAG', 'embeddings', 'chunking', 'reranking'],
      examplesUsed: ['buscador interno de pólizas de seguro con tablas rotas'],
    },
    { cfg },
  );
  assert.equal(fresh.ok, true);
  assert.equal(fresh.verdict, 'clear');

  // 2. Hard duplicate -> duplicate_blocked
  const dup = editorial.checkTopicDuplication(
    {
      title: 'Tu IA inventó un trámite innecesario',
      thesis: 'Meter varios bots para consultar un estado simple crea burocracia cara en vez de resolver el problema.',
      pillar: 'ia-vida-trabajo',
      keyTerms: ['bots', 'agentes', 'burocracia'],
    },
    { cfg },
  );
  assert.equal(dup.ok, false);
  assert.equal(dup.verdict, 'duplicate_blocked');
  assert.ok(dup.matches.length >= 1);

  // 3. Recycled iconic example -> overlap_warning + repeatedExamples
  const recycled = editorial.checkTopicDuplication(
    {
      title: 'Cuándo NO usar webhooks en soporte',
      thesis: 'Las colas de reintentos sin idempotencia duplican cobros y notificaciones.',
      pillar: 'dev-automatizacion',
      keyTerms: ['webhooks', 'idempotencia', 'colas'],
      examplesUsed: ['preguntar dónde está un pedido de pizza a tres bots'],
    },
    { cfg },
  );
  assert.equal(recycled.verdict, 'overlap_warning');
  assert.ok(recycled.repeatedExamples.length >= 1);
});

test('duration calibrator validates 1, 3, 5, and 10 minute scripts and catches oral formatting issues', () => {
  const editorial = require('../packages/core/editorial.cjs');

  for (const mins of [1, 3, 5, 10]) {
    const script = makeWords(mins * 176);
    const m = editorial.estimateScriptMetrics(script, { targetMinutes: mins });
    assert.equal(m.target.withinTarget, true, `Expected ${mins} min script (${m.estimatedDurationSec}s) within target [${m.target.minSec}s..${m.target.maxSec}s]`);
    assert.equal(m.oralWarnings.length, 0);
  }

  const tooShort = editorial.estimateScriptMetrics(makeWords(90), { targetMinutes: 5 });
  assert.equal(tooShort.target.withinTarget, false);

  // 2-min target grants up to +30s breathing room (150s ceiling) so copy keeps natural connectors without truncation
  const twoMinBounds = editorial.computeDurationBounds(2);
  assert.equal(twoMinBounds.targetSec, 120);
  assert.equal(twoMinBounds.slackUpSec, 30);
  assert.equal(twoMinBounds.maxSec, 150);
  assert.equal(twoMinBounds.minSec, 105.6);
  const natural2m22s = editorial.estimateScriptMetrics(makeWords(390), { targetMinutes: 2 });
  assert.ok(natural2m22s.estimatedDurationSec > 134.4 && natural2m22s.estimatedDurationSec <= 150);
  assert.equal(natural2m22s.target.withinTarget, true, '2-min script within +30s breathing margin must pass');
  const over2m30s = editorial.estimateScriptMetrics(makeWords(440), { targetMinutes: 2 });
  assert.ok(over2m30s.estimatedDurationSec > 150);
  assert.equal(over2m30s.target.withinTarget, false, '2-min script exceeding +30s ceiling must fail');

  const dirtyScript = '# Titulo\n- Bullet uno\nMira https://example.com [pausa dramatica] texto.';
  const dirty = editorial.estimateScriptMetrics(dirtyScript, { targetMinutes: 1 });
  assert.ok(dirty.oralWarnings.length >= 3);
});

test('Stage 0 save + promote updates project.scriptText, preserves 6 core stages, and survives purgeWorkspace', async (t) => {
  const env = createIsolatedEnv(t);
  const { studioData, tmpRoot, projectsRoot, libraryRoot, deliveryDir } = env;

  const projectId = 'proj_stage0_e2e';
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Por qué falla tu RAG en producción',
        scriptText: '',
        voiceId: 'auto',
        createdAt: '2026-11-24T12:00:00.000Z',
        updatedAt: '2026-11-24T12:00:00.000Z',
      },
    ], null, 2),
  );

  const briefPath = path.join(tmpRoot, 'brief.json');
  const researchPath = path.join(tmpRoot, 'research.md');
  const scriptPath = path.join(tmpRoot, 'script.txt');
  const scriptText = makeWords(525);

  fs.writeFileSync(
    briefPath,
    JSON.stringify({
      ...story,
      mode: 'autonomous',
      title: 'Por qué falla tu RAG en producción',
      pillar: 'dev-automatizacion',
      thesis: 'Un pipeline RAG suele fallar en la etapa de chunking y recuperación semántica antes de llegar al modelo.',
      angle: 'Diagnóstico práctico con términos técnicos reales',
      targetMinutes: 3,
      keyTerms: ['RAG', 'chunking', 'embeddings', 'reranking'],
      examplesUsed: ['buscador interno de contratos legales con tablas cortadas'],
    }, null, 2),
  );
  fs.writeFileSync(
    researchPath,
    [
      '# Investigación: RAG en producción',
      '- Fuente oficial contextual retrieval: https://www.anthropic.com/news/contextual-retrieval',
      '- Guía de evaluación RAG: https://platform.openai.com/docs/guides/retrieval',
      'Notas de ingeniería: chunking fijo rompe tablas y contexto.',
    ].join('\n'),
  );
  fs.writeFileSync(scriptPath, scriptText);

  const cliEnv = {
    ...process.env,
    FABRICA_WORKSPACE_ROOT: tmpRoot,
    FABRICA_PROJECTS_ROOT: projectsRoot,
    VOZ_CIRO_DATA_DIR: studioData,
    FABRICA_LIBRARY_ROOT: libraryRoot,
    VOZ_CIRO_VOICE_DIR: path.join(libraryRoot, 'voices'),
    FABRICA_FLOW_RUNTIME_DIR: path.join(tmpRoot, '.runtime', 'flow'),
    FABRICA_DELIVERY_DIR: deliveryDir,
  };
  delete cliEnv.NODE_TEST_CONTEXT;

  const saveOut = JSON.parse(
    execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'scripts/fabrica.mjs'),
        'research', 'save',
        '--project', projectId,
        '--brief', briefPath,
        '--research', researchPath,
        '--script', scriptPath,
      ],
      { env: cliEnv, encoding: 'utf8' },
    ),
  );
  assert.equal(saveOut.ok, true);
  assert.equal(saveOut.promoted, false);
  const audits = require('../packages/core/stage-audits.cjs');
  const args = {cfg: env.cfg, projectId, stage: 'research'};
  const packet = await audits.prepareStageAuditPacket(args);
  const seal = audits.sealStageAuditVerdict({...args, verdict: approval(packet)});
  assert.equal(seal.promoted, true);
  assert.equal(saveOut.research.sourcesCount, 2);

  // Check status via CLI: 6 core stages unchanged + research exposed
  const statusOut = JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/fabrica.mjs'), 'status', '--project', projectId],
      { env: cliEnv, encoding: 'utf8' },
    ),
  );
  assert.deepEqual(statusOut.stages.map((s) => s.id), ['research','voice','direction','production','review','render']);
  assert.equal(statusOut.stages[0].id, 'research');
  assert.equal(statusOut.stages[0].status, 'ready');
  assert.equal(statusOut.research.pillar, 'dev-automatizacion');

  // Verify project.scriptText received the promoted copy
  const updatedProjects = JSON.parse(fs.readFileSync(path.join(studioData, 'projects.json'), 'utf8'));
  assert.equal(updatedProjects[0].scriptText, scriptText);

  // Seed an already-delivered topic alongside the unfinished in_production project before running default purge
  const registryFile = path.join(libraryRoot, 'editorial', 'topics-registry.json');
  const registryBeforePurge = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  assert.ok(
    registryBeforePurge.topics.some((t) => t.slug === 'por-que-falla-tu-rag-en-produccion' && t.status === 'in_production'),
  );
  registryBeforePurge.topics.push({
    id: 'topic_arquitectura-rag-ya-entregada',
    slug: 'arquitectura-rag-ya-entregada',
    title: 'Arquitectura RAG ya entregada',
    pillar: 'dev-automatizacion',
    thesis: 'Los temas entregados permanecen intactos tras purgar proyectos inconclusos.',
    keyTerms: ['RAG'],
    examplesUsed: ['producción'],
    status: 'delivered',
    createdAt: '2026-11-20T10:00:00.000Z',
    deliveredAt: '2026-11-20T12:00:00.000Z',
  });
  fs.writeFileSync(registryFile, JSON.stringify(registryBeforePurge, null, 2), 'utf8');

  // Verify default purge (archiveDelivered: true) prunes unfinished deleted in_production topics while preserving delivered topics intact
  const purgeOut = JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/fabrica.mjs'), 'purge'],
      { env: cliEnv, encoding: 'utf8' },
    ),
  );
  assert.equal(purgeOut.status, 'purged');
  assert.equal(purgeOut.systemIntegrity, 'verified');
  assert.equal(purgeOut.prunedOrphanTopics.removedCount, 1);

  const registryAfterPurge = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  assert.equal(
    registryAfterPurge.topics.some((topic) => topic.slug === 'por-que-falla-tu-rag-en-produccion'),
    false,
    'Deleted unfinished in_production project must be pruned from topics-registry.json so it never causes duplicate_blocked',
  );
  assert.equal(
    registryAfterPurge.topics.some((topic) => topic.slug === 'arquitectura-rag-ya-entregada' && topic.status === 'delivered'),
    true,
    'Delivered topics must be preserved intact in topics-registry.json across default purge',
  );
});

test('zero-cost Radar computes YouTube RSS outliers + velocity, Spanish gap, anti-duplication filtering, and cache reuse without any API key', async (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const radar = require('../packages/core/radar.cjs');
  const { cfg, libraryRoot } = createIsolatedEnv(t);

  editorial.ensureEditorialFiles({ cfg });
  editorial.saveRegistry(
    {
      schemaVersion: 'editorial-topics-registry-1',
      topics: [
        {
          id: 'topic_tu-ia-invento-un-tramite',
          slug: 'tu-ia-invento-un-tramite',
          title: 'Tu IA inventó un trámite',
          pillar: 'ia-vida-trabajo',
          thesis: 'Meter tres bots para consultar un estado simple crea burocracia cara.',
          keyTerms: ['bots', 'agentes'],
          examplesUsed: ['pedido de pizza'],
          status: 'delivered',
          createdAt: '2026-11-23T08:00:00.000Z',
        },
      ],
    },
    { cfg },
  );

  fs.writeFileSync(
    path.join(libraryRoot, 'editorial', 'radar-sources.json'),
    JSON.stringify({
      schemaVersion: 'editorial-radar-sources-1',
      cacheTtlMinutes: 360,
      outlierPolicy: { minOutlierRatio: 1.8, strongOutlierRatio: 2.8, minVelocityRatio: 2.0, maxVideoAgeDays: 45, spanishCheckTopN: 4 },
      youtubeChannels: [
        { name: 'TestDevEN', channelId: 'UC_TEST_EN_1', pillar: 'dev-automatizacion', lang: 'en', role: 'signal' },
        { name: 'TestBenchES', channelId: 'UC_TEST_ES_1', pillar: 'dev-automatizacion', lang: 'es', role: 'es_benchmark' },
      ],
      googleNewsFeeds: [
        { id: 'gn_zh', pillar: 'tendencias-noticias', lang: 'zh', query: 'AI Agent', hl: 'zh-CN', gl: 'CN', ceid: 'CN:zh-Hans' },
      ],
      hackerNews: { enabled: true, hitsPerPage: 5, minPoints: 80 },
      githubTrending: { enabled: true, lookbackDays: 30, perPage: 3, query: 'mcp' },
    }, null, 2),
  );

  const nowMs = Date.parse('2026-11-24T12:00:00.000Z');
  const xmlEn = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_out_1</yt:videoId><title>Why MCP Servers Fail in Production</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_out_1"/><published>2026-11-23T12:00:00Z</published><media:statistics views="420000"/><media:description>Deep dive into MCP latency and tool loops.</media:description></entry>
    <entry><yt:videoId>vid_dup_1</yt:videoId><title>Tu IA inventó un trámite</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_dup_1"/><published>2026-11-23T06:00:00Z</published><media:statistics views="350000"/><media:description>Meter tres bots para consultar un estado simple crea burocracia cara.</media:description></entry>
    <entry><yt:videoId>vid_norm_1</yt:videoId><title>Weekly TypeScript Tips</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_norm_1"/><published>2026-11-15T12:00:00Z</published><media:statistics views="95000"/><media:description>Regular tips.</media:description></entry>
    <entry><yt:videoId>vid_norm_2</yt:videoId><title>Regular Docker Setup</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_norm_2"/><published>2026-11-10T12:00:00Z</published><media:statistics views="100000"/><media:description>Docker intro.</media:description></entry>
    <entry><yt:videoId>vid_norm_3</yt:videoId><title>CSS Grid Recap</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_norm_3"/><published>2026-11-05T12:00:00Z</published><media:statistics views="105000"/><media:description>Grid recap.</media:description></entry>
  </feed>`;
  const xmlEs = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_es_1</yt:videoId><title>Novedades de CSS y HTML</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_es_1"/><published>2026-11-22T12:00:00Z</published><media:statistics views="50000"/></entry>
  </feed>`;
  const xmlGnZh = `<rss><channel><item><title>DeepSeek新推理架构开源</title><link>https://news.example.cn/ds</link><pubDate>Mon, 23 Nov 2026 10:00:00 GMT</pubDate><source>36Kr</source></item></channel></rss>`;
  const xmlGnEsEmpty = `<rss><channel></channel></rss>`;

  let fetchCalls = 0;
  const mockFetch = async (url) => {
    fetchCalls += 1;
    const u = String(url);
    if (u.includes('UC_TEST_EN_1')) return { ok: true, status: 200, text: async () => xmlEn };
    if (u.includes('UC_TEST_ES_1')) return { ok: true, status: 200, text: async () => xmlEs };
    if (u.includes('hn.algolia.com')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          hits: [{ objectID: '991', title: 'Context Rot in Long-Context LLMs', url: 'https://research.example.com/context-rot', points: 420, num_comments: 190, created_at: '2026-11-24T04:00:00Z' }],
        }),
      };
    }
    if (u.includes('api.github.com')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          items: [{ id: 77, full_name: 'acme/fast-mcp-proxy', description: 'Zero-overhead MCP router', html_url: 'https://github.com/acme/fast-mcp-proxy', stargazers_count: 3400, language: 'Rust', created_at: '2026-11-18T00:00:00Z' }],
        }),
      };
    }
    if (u.includes('hl=zh-CN')) return { ok: true, status: 200, text: async () => xmlGnZh };
    if (u.includes('hl=es-419')) return { ok: true, status: 200, text: async () => xmlGnEsEmpty };
    return { ok: false, status: 404, text: async () => '' };
  };

  const first = await radar.runEditorialRadar(
    { refresh: true, fetchImpl: mockFetch, nowFn: () => nowMs, youtubeApiKey: '' },
    { cfg },
  );
  assert.equal(first.ok, true);
  assert.equal(first.fromCache, false);
  assert.equal(first.mode, 'zero_key_free_rss');
  assert.equal(first.requiresApiKey, false);

  // Duplicate video matching topics-registry.json is automatically filtered out
  assert.equal(first.opportunities.some((o) => o.videoId === 'vid_dup_1'), false);

  // Strong EN outlier is detected with >3x ratio and high Spanish opportunity gap
  const mcpOutlier = first.opportunities.find((o) => o.videoId === 'vid_out_1');
  assert.ok(mcpOutlier);
  assert.equal(mcpOutlier.isStrongOutlier, true);
  assert.ok(mcpOutlier.outlierRatio >= 3.5);
  assert.equal(mcpOutlier.spanishSaturation?.verdict, 'high_opportunity');

  // HN, GitHub, and ZH News items are also aggregated
  assert.ok(first.opportunities.some((o) => o.sourceKind === 'hacker_news'));
  assert.ok(first.opportunities.some((o) => o.sourceKind === 'github_trending'));
  assert.ok(first.opportunities.some((o) => o.lang === 'zh'));

  // Second call within TTL uses cache without making network requests
  const callsAfterFirst = fetchCalls;
  const second = await radar.runEditorialRadar(
    { refresh: false, fetchImpl: mockFetch, nowFn: () => nowMs + 60_000, youtubeApiKey: '' },
    { cfg },
  );
  assert.equal(second.fromCache, true);
  assert.equal(fetchCalls, callsAfterFirst);
});

test('Radar topic policy enforces 100% AI/Tech domain, blocks Claude Cowork and off-topic videos, and updates exclusions live', async (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const radar = require('../packages/core/radar.cjs');
  const { cfg, libraryRoot } = createIsolatedEnv(t);

  editorial.ensureEditorialFiles({ cfg });
  fs.writeFileSync(
    path.join(libraryRoot, 'editorial', 'radar-sources.json'),
    JSON.stringify({
      schemaVersion: 'editorial-radar-sources-1',
      cacheTtlMinutes: 360,
      outlierPolicy: { minOutlierRatio: 1.8, strongOutlierRatio: 2.8, minVelocityRatio: 2.0, maxVideoAgeDays: 45, spanishCheckTopN: 4 },
      topicPolicy: {
        requireTechAiDomain: true,
        excludedTerms: ['claude cowork', 'cowork'],
        priorityTerms: ['chatgpt', 'codex', 'anthropic', 'google', 'rag', 'skills', 'context'],
      },
      youtubeChannels: [
        { name: 'MixedChannel', channelId: 'UC_MIX_1', pillar: 'negocios-errores', lang: 'en', role: 'signal' },
      ],
      googleNewsFeeds: [],
      hackerNews: { enabled: false },
      githubTrending: { enabled: false },
    }, null, 2),
  );

  const nowMs = Date.parse('2026-11-24T19:00:00.000Z');
  const xmlMix = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_egypt_1</yt:videoId><title>Why Egypt Guards This River With an Army</title><link rel="alternate" href="https://www.youtube.com/watch?v=demo0000000"/><published>2026-11-23T12:00:00Z</published><media:statistics views="900000"/><media:description>Geopolitics of the Nile river.</media:description></entry>
    <entry><yt:videoId>vid_cowork1</yt:videoId><title>Claude Cowork Complete Tutorial for Beginners</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_cowork1"/><published>2026-11-23T11:00:00Z</published><media:statistics views="600000"/><media:description>How to use Claude Cowork desktop.</media:description></entry>
    <entry><yt:videoId>vid_example-sample-model</yt:videoId><title>OpenAI Codex Agents: Skills, Context Engineering and RAG Explained</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_example-sample-model"/><published>2026-11-23T10:00:00Z</published><media:statistics views="420000"/><media:description>Practical guide to ChatGPT Codex agents and RAG.</media:description></entry>
    <entry><yt:videoId>vid_anth_01</yt:videoId><title>Anthropic vs Google Gemini: Model Benchmarks and API Costs</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_anth_01"/><published>2026-11-22T10:00:00Z</published><media:statistics views="310000"/><media:description>Anthropic and Google model comparison.</media:description></entry>
  </feed>`;

  const mockFetch = async (url) => {
    if (String(url).includes('UC_MIX_1')) return { ok: true, status: 200, text: async () => xmlMix };
    return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
  };

  const res = await radar.runEditorialRadar(
    { refresh: true, fetchImpl: mockFetch, nowFn: () => nowMs, youtubeApiKey: '' },
    { cfg },
  );
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_egypt_1'), false);
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_cowork1'), false);
  assert.equal(res.stats.filteredOffTopicCount, 1);
  assert.equal(res.stats.filteredExcludedCount, 1);

  const codex = res.opportunities.find((o) => o.videoId === 'vid_example-sample-model');
  assert.ok(codex);
  assert.equal(codex.pillar, 'dev-automatizacion');
  assert.ok(codex.priorityMatches.includes('codex'));
  assert.ok(codex.priorityMatches.includes('rag'));

  // Updating policy to also exclude "gemini" immediately filters cached snapshot without rescanning
  const updatedPolicy = radar.updateRadarTopicPolicy({ excludedTerms: ['claude cowork', 'cowork', 'gemini'] }, { cfg });
  assert.ok(updatedPolicy.excludedTerms.includes('gemini'));
  const cachedAfterPolicy = await radar.runEditorialRadar(
    { refresh: false, fetchImpl: mockFetch, nowFn: () => nowMs + 1000, youtubeApiKey: '' },
    { cfg },
  );
  assert.equal(cachedAfterPolicy.fromCache, true);
  assert.equal(cachedAfterPolicy.opportunities.some((o) => o.videoId === 'vid_anth_01'), false);
  assert.equal(cachedAfterPolicy.opportunities.some((o) => o.videoId === 'vid_example-sample-model'), true);
});

test('inspectYouTubeVideo dissects YouTube URLs via Gemini with fallback + cache, and saveYouTubeApiKeyToDotEnv preserves existing .env keys', async (t) => {
  const radar = require('../packages/core/radar.cjs');
  const { tmpRoot, cfg } = createIsolatedEnv(t);
  const isolatedCfg = { ...cfg, root: tmpRoot };

  // 1. Test saveYouTubeApiKeyToDotEnv preserves GEMINI_API_KEY and verifies against YouTube API
  const envFile = path.join(tmpRoot, '.env');
  fs.writeFileSync(envFile, 'GEMINI_API_KEY=sample-offline-key-1\nPORT=3456\n', 'utf8');
  const prevYtEnv = process.env.YOUTUBE_API_KEY;
  t.after(() => {
    if (prevYtEnv === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = prevYtEnv;
  });

  const savedKey = await radar.saveYouTubeApiKeyToDotEnv(
    'sample-offline-key-2',
    {
      verify: true,
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ items: [{ id: 'dQw4w9WgXcQ' }] }) }),
    },
    { cfg: isolatedCfg },
  );
  assert.equal(savedKey.ok, true);
  assert.equal(savedKey.verified, true);
  assert.deepEqual(radar.readApiSettings({ cfg: isolatedCfg }).youtubeCheck, { verified: true, checkedAt: savedKey.checkedAt });
  const updatedEnv = fs.readFileSync(envFile, 'utf8');
  assert.match(updatedEnv, /GEMINI_API_KEY=sample-offline-key-1/);
  assert.match(updatedEnv, /YOUTUBE_API_KEY=sample-offline-key-2/);

  // 2. Test inspectYouTubeVideo fallback + 7-day cache
  let geminiCalls = 0;
  const mockGeminiFetch = async (url, init) => {
    geminiCalls += 1;
    const body = JSON.parse(init.body);
    assert.equal(body.contents[0].parts[0].fileData.fileUri, 'https://www.youtube.com/watch?v=demo0000001');
    if (String(url).includes('example-analysis-model')) {
      return { ok: false, status: 503, text: async () => 'overloaded' };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'internal reasoning' },
              {
                text: JSON.stringify({
                  detectedLanguage: 'en',
                  videoTitleSummary: 'Avance reciente en razonamiento matemático con IA',
                  coreThesis: 'Los nuevos modelos verifican demostraciones formales en Lean en lugar de solo predecir texto.',
                  hookStrategy: 'Pregunta provocadora sobre si la IA ya resolvió las matemáticas.',
                  keyClaimsAndData: ['Benchmark formal en Lean 4'],
                  technicalTerms: ['Lean 4', 'verificación formal', 'test-time compute'],
                  visualEvidenceShown: ['Gráfica comparativa de aciertos'],
                  gapsAndWeaknesses: ['No explica el costo computacional por prueba'],
                  primarySourcesToVerify: ['Paper oficial del benchmark'],
                  suggestedPillar: 'tendencias-noticias',
                  suggestedSpanishAngle: 'Explicar verificación formal con Lean 4 y por qué cambia la confiabilidad del software.',
                }),
              },
            ],
          },
        }],
      }),
    };
  };

  const firstInspect = await radar.inspectYouTubeVideo(
    { url: 'https://youtu.be/demo0000001', apiKey: 'AIzaTestKey', fetchImpl: mockGeminiFetch },
    { cfg: isolatedCfg },
  );
  assert.equal(firstInspect.ok, true);
  assert.equal(firstInspect.fromCache, false);
  assert.equal(firstInspect.model, 'example-analysis-model-alt');
  assert.equal(firstInspect.analysis.detectedLanguage, 'en');
  assert.ok(firstInspect.analysis.technicalTerms.includes('Lean 4'));
  assert.equal(geminiCalls, 2);

  // Second call hits 7-day local cache with 0 Gemini API calls
  const secondInspect = await radar.inspectYouTubeVideo(
    { videoId: 'demo0000001', apiKey: 'AIzaTestKey', fetchImpl: mockGeminiFetch },
    { cfg: isolatedCfg },
  );
  assert.equal(secondInspect.fromCache, true);
  assert.equal(geminiCalls, 2);
});

test('saveGeminiApiKeyToDotEnv verifies and updates GEMINI_API_KEY atomically while preserving YOUTUBE_API_KEY', async (t) => {
  const radar = require('../packages/core/radar.cjs');
  const { tmpRoot, cfg } = createIsolatedEnv(t);
  const envFile = path.join(tmpRoot, '.env');
  fs.writeFileSync(envFile, 'YOUTUBE_API_KEY=sample-offline-key-3\n', 'utf8');
  const isolatedCfg = { ...cfg, root: tmpRoot };
  const prevGeminiEnv = process.env.GEMINI_API_KEY;
  t.after(() => {
    if (prevGeminiEnv === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiEnv;
  });

  await assert.rejects(
    () =>
      radar.saveGeminiApiKeyToDotEnv(
        'sample-offline-key-4',
        {
          verify: true,
          fetchImpl: async () => ({
            ok: false,
            status: 400,
            text: async () => JSON.stringify({ error: { message: 'API key not valid' } }),
          }),
        },
        { cfg: isolatedCfg },
      ),
    /Gemini API rechazó la solicitud/,
  );

  const saved = await radar.saveGeminiApiKeyToDotEnv(
    'sample-offline-key-5',
    {
      verify: true,
      fetchImpl: async (url) => {
        assert.match(String(url), /generativelanguage\.googleapis\.com\/v1beta\/models/);
        return { ok: true, status: 200, text: async () => JSON.stringify({ models: [{ name: 'models/example-analysis-model-extra' }] }) };
      },
    },
    { cfg: isolatedCfg },
  );
  assert.equal(saved.ok, true);
  assert.equal(saved.verified, true);
  assert.deepEqual(radar.readApiSettings({ cfg: isolatedCfg }).geminiCheck, { verified: true, checkedAt: saved.checkedAt });
  const envAfter = fs.readFileSync(envFile, 'utf8');
  assert.match(envAfter, /YOUTUBE_API_KEY=sample-offline-key-3/);
  assert.match(envAfter, /GEMINI_API_KEY=sample-offline-key-5/);
});

test('APIs de Configuración verifican solo la clave guardada y no filtran credenciales ni escriben .env', async (t) => {
  const { Readable } = require('node:stream');
  const { handleFabricaRequest } = require('../packages/core/http.cjs');
  const core = require('../packages/core/projects.cjs');
  const { tmpRoot, cfg } = createIsolatedEnv(t);
  const originalCfg = core.cfg;
  const env = process.env;
  const gemini = 'sample-offline-key-6';
  const youtube = 'sample-offline-key-7';
  core.cfg = { ...cfg, root: tmpRoot };
  process.env = { ...env, GEMINI_API_KEY: gemini, YOUTUBE_API_KEY: youtube, VOZ_CIRO_DISABLE_DOTENV: '1' };
  t.after(() => { core.cfg = originalCfg; process.env = env; });
  const seen = [];
  let responseStatus = 200;
  const leaked = 'https://provider.test/?key=' + youtube;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([new URL(url).hostname, init.headers['x-goog-api-key'], init.redirect]);
    if (!responseStatus) throw new Error(leaked);
    const successBody = url.includes('/models') ? { models: [] } : { items: [] };
    const body = responseStatus === 200 ? successBody : { error: { message: leaked } };
    return { ok: responseStatus === 200, status: responseStatus, text: async () => JSON.stringify(body) };
  });
  const request = async (method, endpoint, body = {}) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url: '/api/fabrica/settings/' + endpoint, headers: { 'content-type': 'application/json' } });
    let status, data;
    assert.equal(await handleFabricaRequest(req, {
      writeHead: code => { status = code; },
      end: text => {
        assert.doesNotMatch(text, /AIza|provider\.test/);
        data = JSON.parse(text);
      },
    }), true);
    return { status, data };
  };
  const overview = async () => (await request('GET', 'overview')).data.apis;
  assert.deepEqual(await overview(), {
    geminiConfigured: true, geminiCheck: null, youtubeConfigured: true, youtubeCheck: null,
  });
  assert.equal((await request('GET', 'gemini/verify')).status, 405);
  assert.equal((await request('POST', 'gemini/verify', { apiKey: youtube })).status, 400);
  assert.deepEqual(seen, []);
  for (const provider of ['gemini', 'youtube']) {
    const { status, data } = await request('POST', provider + '/verify');
    assert.equal(status, 200);
    assert.equal(data.verified, true);
    assert.equal(new Date(data.checkedAt).toISOString(), data.checkedAt);
    assert.deepEqual((await overview())[provider + 'Check'], { verified: true, checkedAt: data.checkedAt });
  }
  assert.deepEqual(seen, [
    ['generativelanguage.googleapis.com', gemini, 'error'],
    ['www.googleapis.com', youtube, 'error'],
  ]);
  const before = (await overview()).geminiCheck;
  responseStatus = 403;
  assert.equal((await request('PUT', 'gemini-key', { apiKey: youtube, verify: true })).status, 400);
  assert.deepEqual((await overview()).geminiCheck, before);
  assert.equal(process.env.GEMINI_API_KEY, gemini);
  for (const [code, expected] of [[403, 400], [429, 429], [0, 502]]) {
    responseStatus = code;
    const { status, data } = await request('POST', 'youtube/verify');
    assert.equal(status, expected);
    assert.match(data.error.message, /YouTube Data API/);
    assert.deepEqual((await overview()).youtubeCheck, { verified: false, checkedAt: data.checkedAt });
  }
  process.env.GEMINI_API_KEY = youtube;
  assert.equal((await overview()).geminiCheck, null);
  delete process.env.YOUTUBE_API_KEY;
  assert.equal((await request('POST', 'youtube/verify')).status, 400);
  assert.equal((await overview()).youtubeConfigured, false);
  assert.equal((await overview()).youtubeCheck, null);
  assert.equal(fs.existsSync(path.join(tmpRoot, '.env')), false);
});

test('Una comprobación tardía de Gemini no valida otra clave ni acepta una pantalla de acceso', async () => {
  const radar = require('../packages/core/radar.cjs');
  const environment = { GEMINI_API_KEY: 'offline-fixture-key', VOZ_CIRO_DISABLE_DOTENV: '1' };
  await assert.rejects(radar.verifyConfiguredApi('gemini', {
    environment,
    fetchImpl: async () => {
      environment.GEMINI_API_KEY = 'offline-fixture-key';
      return { ok: true, status: 200, text: async () => '{"models":[]}' };
    },
  }), { statusCode: 409 });
  assert.equal(radar.readApiSettings({ environment }).geminiCheck, null);
  await assert.rejects(radar.verifyConfiguredApi('gemini', {
    environment,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>Sign in</html>' }),
  }), { statusCode: 502 });
  assert.equal(radar.readApiSettings({ environment }).geminiCheck.verified, false);
});

test('pruneOrphanInProductionTopics keeps delivered and active topics, sync reads tiktok.md and the brief leaves visual direction open', (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const { studioData, deliveryDir, cfg } = createIsolatedEnv(t);
  editorial.ensureEditorialFiles({ cfg });

  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([{ id: 'proj_active_ok', name: 'Activo Real', scriptText: 'Texto activo' }], null, 2),
  );
  editorial.saveRegistry(
    {
      schemaVersion: 'editorial-topics-registry-1',
      topics: [
        { id: 'topic_orphan_gone', slug: 'orphan-gone', title: 'Orphan', status: 'in_production', projectId: 'proj_deleted' },
        { id: 'topic_active_ok', slug: 'activo-real', title: 'Activo Real', status: 'in_production', projectId: 'proj_active_ok' },
        { id: 'topic_delivered_keep', slug: 'delivered-keep', title: 'Delivered', status: 'delivered', projectId: 'proj_old_deleted' },
      ],
    },
    { cfg },
  );

  const pruned = editorial.pruneOrphanInProductionTopics({ cfg });
  assert.equal(pruned.ok, true);
  assert.equal(pruned.removedCount, 1);
  assert.deepEqual(pruned.removedIds, ['topic_orphan_gone']);
  const regAfterPrune = editorial.readRegistry({ cfg });
  assert.deepEqual(regAfterPrune.topics.map((x) => x.id).sort(), ['topic_active_ok', 'topic_delivered_keep']);

  // Historical delivery folder with tiktok.md and no brief.json should parse thesis/tags and NOT blindly force pillar='ia-vida-trabajo'
  const histDir = path.join(deliveryDir, 'Historia Curiosa Sin Brief');
  fs.mkdirSync(histDir, { recursive: true });
  fs.writeFileSync(path.join(histDir, 'video.mp4'), Buffer.alloc(32));
  fs.writeFileSync(
    path.join(histDir, 'tiktok.md'),
    '# Historia Curiosa Sin Brief\n\nEste experimento compara relojes mecánicos antiguos frente a osciladores modernos.\n\n#Relojes #Ingenieria #Historia\n',
  );
  const synced = editorial.syncRegistryFromWorkspaceAndDelivery({ cfg });
  const histTopic = synced.topics.find((x) => x.slug === 'historia-curiosa-sin-brief');
  assert.ok(histTopic);
  assert.equal(histTopic.status, 'delivered');
  assert.match(histTopic.thesis, /relojes mecánicos antiguos/i);
  assert.ok(histTopic.keyTerms.includes('Relojes'));
  assert.notEqual(histTopic.pillar, 'ia-vida-trabajo', 'Must not force ia-vida-trabajo on historical deliveries without brief.json');

  const ctx5 = editorial.buildEditorialContext({ minutes: 5 }, { cfg });
  assert.equal(ctx5.durationBudget.targetSec, 300);
  assert.equal(ctx5.durationBudget.visualBudget, undefined);
});

test('directed briefs keep the exact request and the voice, isolated from other projects and Radar', t => {
  const editorial = require('../packages/core/editorial.cjs');
  const {cfg, studioData, projectsRoot} = createIsolatedEnv(t);
  const projectId = 'proj_new';
  const request = path.join(projectsRoot, projectId, 'work/workflow-request.json');
  fs.mkdirSync(path.dirname(request), {recursive: true});
  writeProfile(path.dirname(request));
  fs.writeFileSync(path.join(studioData, 'projects.json'), JSON.stringify([{id:projectId}, {id:'proj_old'}]));
  editorial.saveRegistry({topics: [{title: 'Historia anterior', examplesUsed: ['Objeto anterior']}]}, {cfg});
  const topic = 'Explica las baterías solares';
  const old = path.join(projectsRoot, 'proj_old/00-guion');
  fs.mkdirSync(old, {recursive:true});
  fs.writeFileSync(path.join(old, 'brief.json'), JSON.stringify({
    title:topic, evidence:[{kind:'fact', source:{url:'https://example.org/solar'}}],
  }));
  const context = options => editorial.buildEditorialContext({projectId, minutes: 1, ...options}, {cfg});
  for (const delivery of ['creative', 'publication']) {
    fs.writeFileSync(request, JSON.stringify({delivery, mode:'topic', topic}));
    const ctx = context({topic});
    const prompt = fs.readFileSync(ctx.creatorBrief0File, 'utf8');
    assert.deepEqual(ctx.existingTopics, []);
    assert.equal(ctx.initialDuplicateCheck, null);
    assert.equal(ctx.selectedPillar, null);
    assert.equal(ctx.styleProfileFile, path.join(REPO_ROOT, 'packages/production/narrative-legacy.md'));
    assert.ok(!prompt.includes(ctx.styleProfile.trim()));
    assert.equal(prompt.split(topic).length, 2);
    assert.equal(fs.readFileSync(ctx.userInputFile, 'utf8'), topic);
    assert.doesNotMatch(prompt, /anterior|pillar|dedup|differentiationNote|user-input\.md|Radar|example\.org/i);
    for (const input of [{inputText:'Documento aportado\r\nLiteral del archivo.'}, {topic:'Texto largo. '.repeat(220)}]) {
      const copy = context(input);
      assert.ok(fs.readFileSync(copy.creatorBrief0File, 'utf8').includes(copy.userInputFile));
      assert.equal(fs.readFileSync(copy.userInputFile, 'utf8'), input.inputText || input.topic);
    }
  }
  fs.writeFileSync(request, JSON.stringify({delivery:'publication', mode:'radar'}));
  const radar = context({fromRadar:true});
  assert.equal(radar.modeSuggestion, 'autonomous');
  assert.match(fs.readFileSync(radar.creatorBrief0File, 'utf8'), /brief\.pillar/);
});

test('same title on different commissions keeps separate records even across publication and sync', t => {
  const {editorial, args, scriptText} = setupDraft(t);
  const {cfg, projectId} = args;
  const ids = [projectId, 'proj_other'];
  fs.writeFileSync(path.join(cfg.studioData, 'projects.json'), JSON.stringify(ids.map(id => ({id, name:'Convocatoria'}))));
  for (const id of ids) {
    const work = path.join(cfg.projectsRoot, id, 'work');
    fs.mkdirSync(work, {recursive: true});
    writeProfile(work);
    fs.writeFileSync(path.join(work, 'workflow-request.json'), JSON.stringify({
      delivery:'publication', mode:'topic', topic:'Convocatoria', minutes:1, presenter:false,
    }));
    const saved = editorial.saveProjectResearch(id, {
      brief:withBasis(scriptText, {title:'Convocatoria', singlePromise:'Fechas del pleno municipal', evidence:[]}),
      scriptText, researchMarkdown:'Simulacro sin datos reales.',
    }, {cfg});
    assert.equal(saved.research.pillar, null);
    assert.equal(saved.research.mode, 'directed');
  }
  editorial.syncRegistryFromWorkspaceAndDelivery({cfg});
  const {topics} = editorial.readRegistry({cfg});
  assert.deepEqual(topics.map(t => t.projectId).sort(), ids.sort());
  assert.equal(new Set(topics.map(t => t.id)).size, 2);
  assert.ok(topics.every(t => !t.pillar));
});

test('the manual brief skips writing advice and older creative notes can still be read', t => {
  const {editorial, args, dir, save} = setupDraft(t, true);
  const {creatorBrief0File} = editorial.buildEditorialContext({
    projectId: args.projectId, minutes: 1, topic: 'El stock',
  }, {cfg: args.cfg});
  const prompt = fs.readFileSync(creatorBrief0File, 'utf8');
  assert.match(prompt, /Guion definitivo/);
  assert.doesNotMatch(prompt, /calibración|palabras|Referencias de voz/i);
  const {research} = save();
  const previous = {...research.brief, schemaVersion: 'editorial-brief-2',
    narrativeSpine: {protagonist: 'Histórico', turningPoints: ['Abre la caja.']}};
  const pathBrief = path.join(dir, 'brief.json');
  fs.writeFileSync(pathBrief, JSON.stringify(previous));
  assert.deepEqual(editorial.readProjectResearch(args.projectId, {cfg: args.cfg}).brief, previous);
  assert.deepEqual(JSON.parse(fs.readFileSync(pathBrief, 'utf8')), previous);
});

test('a voice-over may use an extended sentence without a hook template', t => {
  const {editorial, save, scriptText} = setupDraft(t);
  const long = scriptText.replaceAll('.', ',') + ' y espera.';
  const saved = save(long, {
    ...story, title: 'Almacén', mode: 'directed', targetMinutes: 1, pillar: 'ia-vida-trabajo',
    hookPlan: {visualFrame0: 'Abrir con un personaje'}, narrativeSpine: {protagonist: 'Alba'},
  });
  assert.equal(saved.research.brief.thesis, story.singlePromise);
  assert.equal(saved.research.brief.hookPlan, undefined);
  assert.equal(saved.research.brief.narrativeSpine, undefined);
  assert.deepEqual(editorial.estimateScriptMetrics(long).oralWarnings, []);
});

test('Radar general_curious audience mode elevates curious everyday tech/AI stories above niche dev jargon and diversifies channels', async (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const radar = require('../packages/core/radar.cjs');
  const { cfg, libraryRoot } = createIsolatedEnv(t);

  editorial.ensureEditorialFiles({ cfg });
  fs.writeFileSync(
    path.join(libraryRoot, 'editorial', 'radar-sources.json'),
    JSON.stringify({
      schemaVersion: 'editorial-radar-sources-1',
      cacheTtlMinutes: 360,
      outlierPolicy: { minOutlierRatio: 1.7, strongOutlierRatio: 2.6, minVelocityRatio: 1.9, maxVideoAgeDays: 45, spanishCheckTopN: 4 },
      topicPolicy: {
        requireTechAiDomain: true,
        audienceMode: 'general_curious',
        priorityTerms: ['chatgpt', 'delivery', 'ai slop', 'privacy', 'fake'],
        excludedTerms: ['claude cowork', 'cowork'],
      },
      youtubeChannels: [
        { name: 'CuriousGeneral', channelId: 'UC_GEN_1', pillar: 'negocios-errores', lang: 'en', role: 'signal', audience: 'general' },
        { name: 'HardcoreDev', channelId: 'UC_DEV_1', pillar: 'dev-automatizacion', lang: 'en', role: 'signal', audience: 'technical' },
      ],
      googleNewsFeeds: [],
      hackerNews: { enabled: false },
      githubTrending: { enabled: false },
    }, null, 2),
  );

  const nowMs = Date.parse('2026-11-30T01:00:00.000Z');
  const xmlGen = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_deliv_1</yt:videoId><title>Why delivery apps are drowning in fake AI slop food photos</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_deliv_1"/><published>2026-11-28T12:00:00Z</published><media:statistics views="480000"/><media:description>Fake menus and AI refund tricks.</media:description></entry>
    <entry><yt:videoId>vid_noise_1</yt:videoId><title>Welcome to My Ultimate Video Studio Tour</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_noise_1"/><published>2026-11-29T12:00:00Z</published><media:statistics views="1200000"/><media:description>Touring our studio.</media:description></entry>
    <entry><yt:videoId>vid_ice_1</yt:videoId><title>The paradox of Latino ICE agents</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_ice_1"/><published>2026-11-28T10:00:00Z</published><media:statistics views="190000"/><media:description>Immigration politics story.</media:description></entry>
    <entry><yt:videoId>vid_ad_1</yt:videoId><title>School Day | Make a day do anything with ChatGPT (Official)</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_ad_1"/><published>2026-11-28T08:00:00Z</published><media:statistics views="195000"/><media:description>Official commercial.</media:description></entry>
    <entry><yt:videoId>vid_scam_1</yt:videoId><title>How the Internet Exposed a $10,000,000 Scam</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_scam_1"/><published>2026-11-27T08:00:00Z</published><media:statistics views="200000"/><media:description>Pokemon card scam.</media:description></entry>
    <entry><yt:videoId>vid_nv_1</yt:videoId><title>Jensen Huang Nvidia Ouster and Return Explained</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_nv_1"/><published>2026-11-26T12:00:00Z</published><media:statistics views="420000"/><media:description>Nvidia board story.</media:description></entry>
    <entry><yt:videoId>vid_norm_g1</yt:videoId><title>How Wi-Fi Actually Works in Your Home</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_norm_g1"/><published>2026-11-20T12:00:00Z</published><media:statistics views="200000"/><media:description>Wi-Fi explained.</media:description></entry>
    <entry><yt:videoId>vid_norm_g2</yt:videoId><title>Why Smartphone Batteries Die So Fast</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_norm_g2"/><published>2026-11-15T12:00:00Z</published><media:statistics views="210000"/><media:description>Battery science.</media:description></entry>
  </feed>`;
  const xmlDev = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_dev_1</yt:videoId><title>Kubernetes MCP Coding Agent CLI Benchmark Walkthrough in Rust</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_dev_1"/><published>2026-11-29T12:00:00Z</published><media:statistics views="90000"/><media:description>Deep Rust CLI agent benchmark.</media:description></entry>
    <entry><yt:videoId>vid_nv_2</yt:videoId><title>Jensen Huang is back at Nvidia after Ouster</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_nv_2"/><published>2026-11-26T10:00:00Z</published><media:statistics views="40000"/><media:description>Duplicate Nvidia story.</media:description></entry>
    <entry><yt:videoId>vid_dev_b1</yt:videoId><title>Docker Postgres Setup</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_dev_b1"/><published>2026-11-15T12:00:00Z</published><media:statistics views="25000"/><media:description>Setup.</media:description></entry>
    <entry><yt:videoId>vid_dev_b2</yt:videoId><title>TypeScript Tips</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_dev_b2"/><published>2026-11-10T12:00:00Z</published><media:statistics views="24000"/><media:description>Tips.</media:description></entry>
  </feed>`;

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('UC_GEN_1')) return { ok: true, status: 200, text: async () => xmlGen };
    if (u.includes('UC_DEV_1')) return { ok: true, status: 200, text: async () => xmlDev };
    return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
  };

  const res = await radar.runEditorialRadar(
    { refresh: true, fetchImpl: mockFetch, nowFn: () => nowMs, youtubeApiKey: '' },
    { cfg },
  );
  assert.equal(res.ok, true);
  assert.equal(res.topicPolicy.audienceMode, 'general_curious');
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_noise_1'), false, 'Studio tour vlog must be filtered off-topic');
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_ice_1'), false, 'Non-AI "ICE agents" must be filtered off-topic');
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_ad_1'), false, 'Official commercial spot must be filtered out');
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_scam_1'), false, 'Non-AI internet scam must be filtered off-topic');
  const nvLeader = res.opportunities.find((o) => o.videoId === 'vid_nv_1');
  assert.ok(nvLeader, 'Primary Nvidia story should remain');
  assert.equal(nvLeader.pillar, 'negocios-errores');
  assert.equal(nvLeader.relatedCoverageCount, 2, 'Duplicate story across channels must collapse into leader');
  assert.equal(res.opportunities.some((o) => o.videoId === 'vid_nv_2'), false, 'Duplicate Nvidia story from second channel must be collapsed');
  const delivery = res.opportunities.find((o) => o.videoId === 'vid_deliv_1');
  const devItem = res.opportunities.find((o) => o.videoId === 'vid_dev_1');
  assert.ok(delivery && devItem);
  assert.ok(delivery.finalScore > devItem.finalScore + 20, `Expected curious general video (${delivery.finalScore}) to decisively outrank niche dev video (${devItem.finalScore})`);
  assert.ok(delivery.audienceAdjustment > 0);
  assert.ok(devItem.audienceAdjustment < 0);
});

test('Stage 0 v3: 3-scenario classification (radar/topic/dossier), byte-exact --input-file, story intent without idea quotas, 1-20m support, and Radar plain-Spanish inspect schema', async (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const radar = require('../packages/core/radar.cjs');
  const { cfg, studioData, tmpRoot, projectsRoot, libraryRoot, deliveryDir } = createIsolatedEnv(t);
  editorial.ensureEditorialFiles({ cfg });

  // 1. 3-scenario classifier + 1..20m tiers
  assert.equal(editorial.classifyEditorialInput({ inputText: '', fromRadar: true }).inputKind, 'radar');
  assert.equal(
    editorial.classifyEditorialInput({ inputText: 'Cómo usar ChatGPT para responder mensajes de clientes sin sonar a robot' }).inputKind,
    'topic',
  );
  const tinaDossier = [
    '# Hoja de ruta para aprender IA estructurada como un RPG',
    'Fuente: https://www.youtube.com/watch?v=demo0000002',
    'Canal: Tina Huang',
    'Datos y afirmaciones clave:',
    '- Tutorial Island / Starter Pack de 4 a 15 horas.',
    '- 6 clases: Estratega, Rogue, Alchemist, Crafter, Sage y Machinist.',
    'Huecos a superar:',
    '- Stanford CS336, MIT TinyML, LoRA y chips H100.',
  ].join('\n');
  assert.equal(editorial.classifyEditorialInput({ inputText: tinaDossier }).inputKind, 'dossier');
  assert.equal(editorial.resolveDurationTier(15), 'extended_11_20m');

  // 2. CLI editorial context --input-file writes byte-exact user-input.md and creator-brief-0.md
  const projectId = 'proj_v3_dossier';
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([{ id: projectId, name: 'Ruta IA RPG', scriptText: '', voiceId: 'auto' }], null, 2),
  );
  const inputFilePath = path.join(tmpRoot, 'raw-dossier.md');
  fs.writeFileSync(inputFilePath, tinaDossier, 'utf8');

  const cliEnv = {
    ...process.env,
    FABRICA_WORKSPACE_ROOT: tmpRoot,
    FABRICA_PROJECTS_ROOT: projectsRoot,
    VOZ_CIRO_DATA_DIR: studioData,
    FABRICA_LIBRARY_ROOT: libraryRoot,
    VOZ_CIRO_VOICE_DIR: path.join(libraryRoot, 'voices'),
    FABRICA_FLOW_RUNTIME_DIR: path.join(tmpRoot, '.runtime', 'flow'),
    FABRICA_DELIVERY_DIR: deliveryDir,
  };
  delete cliEnv.NODE_TEST_CONTEXT;

  const ctxRes = JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts/fabrica.mjs'), 'editorial', 'context', '--project', projectId, '--minutes', '2', '--input-file', inputFilePath],
      { env: cliEnv, encoding: 'utf8' },
    ),
  );
  assert.equal(ctxRes.inputKind, 'dossier');
  assert.equal(fs.readFileSync(ctxRes.userInputFile, 'utf8'), tinaDossier, 'user-input.md must match raw input byte-for-byte');
  assert.ok(fs.existsSync(ctxRes.creatorBrief0File), 'creator-brief-0.md must be generated');

  const clean2mScript = `Mucha gente pasa meses viendo tutoriales básicos de ChatGPT y siente que sigue en el mismo lugar. Y pasa por una razón muy simple: aprender inteligencia artificial se parece a un videojuego, donde casi todos se quedan atrapados en la Isla Tutorial. ${makeWords(310)}`;
  const validResearch = '# Fuentes\n- https://www.coursera.org/learn/google-ai-essentials\n- https://academy.openai.com/\n';

  assert.doesNotMatch(fs.readFileSync(ctxRes.creatorBrief0File, 'utf8'), /archetype|payoff cotidiano|máximo.*hechos/);
  // 3d. Accepts clean distilled 2m save AND supports 15m targetMinutes (rejecting 25m)
  const cleanSaved = editorial.saveProjectResearch(
    projectId,
    {
      brief: {
        mode: 'directed',
        title: 'Ruta práctica para aprender IA',
        pillar: 'negocios-errores',
        thesis: 'Salir del nivel básico rápido y elegir un solo camino práctico evita perder meses en cursos sueltos.',
        targetMinutes: 2,
        ...story,
      },
      researchMarkdown: validResearch,
      scriptText: clean2mScript,
    },
    { cfg },
  );
  assert.equal(cleanSaved.ok, true);
  assert.equal(cleanSaved.research.brief.narrativeSpine, undefined);
  assert.equal(cleanSaved.research.brief.singlePromise, story.singlePromise);

  assert.throws(
    () =>
      editorial.saveProjectResearch(
        projectId,
        {
          brief: { title: 'Demasiado largo', pillar: 'negocios-errores', thesis: 'Tesis suficientemente larga para validar.', targetMinutes: 25 },
          researchMarkdown: validResearch,
          scriptText: clean2mScript,
          allowDurationDrift: true,
        },
        { cfg },
      ),
    /entre 0[.]2 y 20 minutos/,
  );

  // 4. Radar inspectYouTubeVideo exposes plain-Spanish takeaway, technicalNoiseToDrop, and suggestedAnglesByLength
  const inspectRes = await radar.inspectYouTubeVideo(
    {
      url: 'https://www.youtube.com/watch?v=demo0000002',
      apiKey: 'fake-key',
      refresh: true,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      detectedLanguage: 'en',
                      videoTitleSummary: 'Mapa RPG para aprender IA',
                      coreTakeawayInPlainSpanish: 'Domina lo básico en un fin de semana y elige un solo camino práctico.',
                      coreThesis: 'Aprender IA exige elegir una ruta práctica.',
                      hookStrategy: 'Metáfora de videojuego RPG.',
                      keyClaimsAndData: ['Bases en 4 a 10 horas'],
                      technicalTerms: ['vibe coding'],
                      technicalNoiseToDrop: ['Stanford CS336', 'MIT TinyML', 'LoRA'],
                      visualEvidenceShown: ['Árbol de habilidades'],
                      gapsAndWeaknesses: ['Falta aterrizar qué camino elegir si tienes un negocio pequeño'],
                      primarySourcesToVerify: ['Google AI Essentials'],
                      suggestedPillar: 'negocios-errores',
                      suggestedSpanishAngle: 'Cómo salir de los cursos básicos de IA.',
                      suggestedAnglesByLength: {
                        short1to2m: 'Salir del tutorial y elegir entre 3 caminos prácticos.',
                        mid3to5m: 'Los 3 caminos con un ejemplo real de negocio.',
                        long6plus: 'Guía completa paso a paso con herramientas reales.',
                      },
                    }),
                  },
                ],
              },
            },
          ],
        }),
      }),
    },
    { cfg },
  );
  assert.equal(inspectRes.ok, true);
  assert.equal(inspectRes.analysis.coreTakeawayInPlainSpanish, 'Domina lo básico en un fin de semana y elige un solo camino práctico.');
  assert.deepEqual(inspectRes.analysis.technicalNoiseToDrop, ['Stanford CS336', 'MIT TinyML', 'LoRA']);
  assert.ok(inspectRes.analysis.suggestedAnglesByLength.short1to2m);
});

test('Radar inspects a supplied source independently of script format, audience and catalog fit', async (t) => {
  const radar = require('../packages/core/radar.cjs');
  const { cfg, libraryRoot } = createIsolatedEnv(t);
  const videoId = 'abcdEFG1234';
  const dir = path.join(libraryRoot, 'editorial');
  fs.mkdirSync(dir, { recursive: true });
  const old = { inspectedAt: new Date().toISOString(), analysis: { coreThesis: 'TikTok de tres puntos' } };
  fs.writeFileSync(path.join(dir, 'video-inspections-cache.json'), JSON.stringify({ items: { [videoId]: old } }));
  const source = { videoTitleSummary: 'Comisión municipal', technicalTerms: ['quórum'], coreThesis: 'Se pospuso la votación.' };
  let prompt;
  const result = await radar.inspectYouTubeVideo({
    videoId, apiKey: 'test-key',
    fetchImpl: async (_url, init) => {
      prompt = JSON.parse(init.body).contents[0].parts[1].text;
      const parts = [{ text: JSON.stringify(source) }];
      return { ok: true, json: async () => ({ candidates: [{ content: { parts } }] }) };
    },
  }, { cfg });
  assert.equal(result.fromCache, false);
  assert.doesNotMatch(prompt, /TikTok|no técnicas|1 sola promesa|máximo 3 puntos|3 bloques|tensión narrativa|caso real de negocio/i);
  assert.equal(result.analysis.suggestedPillar, '');
  assert.equal(result.analysis.suggestedSpanishAngle, '');
  assert.equal(result.analysis.coreThesis, source.coreThesis);
  assert.deepEqual(result.analysis.technicalTerms, source.technicalTerms);
});

test('Radar enforces strict 2-day max age across YouTube, Hacker News, GitHub, Google News, and cached reads while keeping ES benchmarks & channel medians intact', async (t) => {
  const editorial = require('../packages/core/editorial.cjs');
  const radar = require('../packages/core/radar.cjs');
  const { cfg, libraryRoot } = createIsolatedEnv(t);

  editorial.ensureEditorialFiles({ cfg });
  assert.equal(radar.DEFAULT_MAX_AGE_DAYS, 2);

  fs.writeFileSync(
    path.join(libraryRoot, 'editorial', 'radar-sources.json'),
    JSON.stringify({
      schemaVersion: 'editorial-radar-sources-1',
      cacheTtlMinutes: 360,
      outlierPolicy: { minOutlierRatio: 1.8, strongOutlierRatio: 2.8, minVelocityRatio: 2.0, maxVideoAgeDays: 2, spanishCheckTopN: 4 },
      youtubeChannels: [
        { name: 'FreshSignalEN', channelId: 'UC_FRESH_EN', pillar: 'tendencias-noticias', lang: 'en', role: 'signal' },
        { name: 'BenchES', channelId: 'UC_BENCH_ES', pillar: 'tendencias-noticias', lang: 'es', role: 'es_benchmark' },
      ],
      googleNewsFeeds: [
        { id: 'gn_en', pillar: 'tendencias-noticias', lang: 'en', query: '"OpenAI" launch when:7d', hl: 'en-US', gl: 'US', ceid: 'US:en' },
      ],
      hackerNews: { enabled: true, hitsPerPage: 10, minPoints: 80 },
      githubTrending: { enabled: true, lookbackDays: 30, perPage: 5, query: 'ai' },
    }, null, 2),
  );

  const nowMs = Date.parse('2026-12-01T12:00:00.000Z');
  const xmlEn = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_fresh_1</yt:videoId><title>OpenAI Agents New Launch Explained</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_fresh_1"/><published>2026-11-30T00:00:00Z</published><media:statistics views="400000"/><media:description>Fresh AI launch.</media:description></entry>
    <entry><yt:videoId>vid_old_1</yt:videoId><title>Old Viral ChatGPT Video From 3 Days Ago</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_old_1"/><published>2026-11-28T10:00:00Z</published><media:statistics views="900000"/><media:description>Older than 48h.</media:description></entry>
    <entry><yt:videoId>vid_base_1</yt:videoId><title>Baseline AI Video 1</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_base_1"/><published>2026-11-15T10:00:00Z</published><media:statistics views="100000"/><media:description>Baseline.</media:description></entry>
    <entry><yt:videoId>vid_base_2</yt:videoId><title>Baseline AI Video 2</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_base_2"/><published>2026-11-10T10:00:00Z</published><media:statistics views="100000"/><media:description>Baseline.</media:description></entry>
  </feed>`;
  const xmlEs = `<?xml version="1.0" encoding="UTF-8"?><feed>
    <entry><yt:videoId>vid_es_old</yt:videoId><title>OpenAI Agents New Launch Explicado</title><link rel="alternate" href="https://www.youtube.com/watch?v=vid_es_old"/><published>2026-11-20T12:00:00Z</published><media:statistics views="50000"/></entry>
  </feed>`;
  const xmlGn = `<rss><channel>
    <item><title>OpenAI launches fresh AI workflow tool</title><link>https://news.example.com/fresh</link><pubDate>Mon, 30 Nov 2026 18:00:00 GMT</pubDate><source>TechNews</source></item>
    <item><title>OpenAI old announcement from last week</title><link>https://news.example.com/old</link><pubDate>Tue, 24 Nov 2026 12:00:00 GMT</pubDate><source>TechNews</source></item>
  </channel></rss>`;

  const seenUrls = [];
  const mockFetch = async (url) => {
    const u = String(url);
    seenUrls.push(u);
    if (u.includes('UC_FRESH_EN')) return { ok: true, status: 200, text: async () => xmlEn };
    if (u.includes('UC_BENCH_ES')) return { ok: true, status: 200, text: async () => xmlEs };
    if (u.includes('hn.algolia.com')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          hits: [
            { objectID: 'hn_fresh', title: 'Fresh AI Agent Runtime Released', url: 'https://hn.example.com/fresh', points: 320, num_comments: 90, created_at: '2026-11-30T18:00:00Z' },
            { objectID: 'hn_old', title: 'Old AI Paper From 5 Days Ago', url: 'https://hn.example.com/old', points: 900, num_comments: 400, created_at: '2026-11-26T00:00:00Z' },
          ],
        }),
      };
    }
    if (u.includes('api.github.com')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          items: [
            { id: 101, full_name: 'acme/fresh-ai-agent', description: 'Fresh AI agent', html_url: 'https://github.com/acme/fresh-ai-agent', stargazers_count: 1800, language: 'TypeScript', created_at: '2026-11-30T12:00:00Z' },
            { id: 102, full_name: 'acme/old-ai-repo', description: 'Old AI repo', html_url: 'https://github.com/acme/old-ai-repo', stargazers_count: 9500, language: 'Python', created_at: '2026-11-25T12:00:00Z' },
          ],
        }),
      };
    }
    if (u.includes('hl=en-US')) return { ok: true, status: 200, text: async () => xmlGn };
    if (u.includes('hl=es-419')) return { ok: true, status: 200, text: async () => '<rss><channel></channel></rss>' };
    return { ok: false, status: 404, text: async () => '' };
  };

  const first = await radar.runEditorialRadar(
    { refresh: true, fetchImpl: mockFetch, nowFn: () => nowMs, youtubeApiKey: '' },
    { cfg },
  );
  assert.equal(first.ok, true);
  assert.equal(first.maxAgeDays, 2);

  // Only <= 2 day items survive across all 4 sources
  assert.equal(first.opportunities.some((o) => o.videoId === 'vid_fresh_1'), true);
  assert.equal(first.opportunities.some((o) => o.videoId === 'vid_old_1'), false);
  assert.equal(first.opportunities.some((o) => o.id === 'hn_hn_fresh'), true);
  assert.equal(first.opportunities.some((o) => o.id === 'hn_hn_old'), false);
  assert.equal(first.opportunities.some((o) => o.id === 'gh_101'), true);
  assert.equal(first.opportunities.some((o) => o.id === 'gh_102'), false);
  assert.equal(first.opportunities.some((o) => o.url === 'https://news.example.com/fresh'), true);
  assert.equal(first.opportunities.some((o) => o.url === 'https://news.example.com/old'), false);
  assert.ok(first.opportunities.every((o) => Number(o.ageDays) <= 2));

  // Google News when:7d query was dynamically clamped to when:2d
  const gnUrl = seenUrls.find((u) => u.includes('hl=en-US'));
  assert.ok(gnUrl && decodeURIComponent(gnUrl).includes('when:2d'));

  // Channel baseline median still used older videos from RSS (median of 100k, 100k, 400k, 900k = 250k -> ratio 1.6)
  // AND Spanish benchmark (11 days old) was preserved for saturation detection
  assert.equal(first.esBenchmarks.length, 1);
  const ytFresh = first.opportunities.find((o) => o.videoId === 'vid_fresh_1');
  assert.equal(ytFresh.channelMedianViews, 250000);
  assert.equal(ytFresh.spanishSaturation?.benchmarkEsMatches, 1);

  // 13 hours later (still within 6h? no, test 13h? Wait: test 2h later with TTL still fresh, or 13h?
  // vid_fresh_1 was published 2026-11-30T00:00:00Z -> at nowMs (Dec 1 12:00) it is 36h (1.5d) old.
  // If cache TTL is 360 min (6h), 5h later (Dec 1 17:00) it is 41h (1.7d) old; let's test an item at 46h old crossing 48h!)
  // Better: test with cache read 13h later by temporarily bumping cacheTtlMinutes or checking readCompactRadarDigest
  const digestAtPlus13h = radar.readCompactRadarDigest(
    { nowFn: () => nowMs + 13 * 3600000 },
    { cfg },
  );
  assert.ok(digestAtPlus13h);
  // vid_fresh_1 is now 49h (> 2d) old so runtime filter drops it immediately, while hn_fresh (31h old) remains
  assert.equal(digestAtPlus13h.opportunities.some((o) => o.url === 'https://www.youtube.com/watch?v=vid_fresh_1'), false);
  assert.equal(digestAtPlus13h.opportunities.some((o) => o.url === 'https://hn.example.com/fresh'), true);
});
