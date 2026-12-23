const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadUi() {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        id,
        open: id === 'stage-card-textos',
        hidden: false,
        disabled: false,
        value: '',
        innerHTML: '',
        textContent: '',
        attrs: {},
        classList: {
          toggle(c, force) {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c);
            else classes.delete(c);
            return next;
          },
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          contains(c) { return classes.has(c); },
        },
        listeners: {},
        addEventListener(type, handler) { this.listeners[type] = handler; },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        removeAttribute(k) { delete this.attrs[k]; },
        scrollIntoView() { this.scrolledIntoView = true; },
        pause() {},
        load() {},
        play() { return Promise.resolve(); },
      });
    }
    return elements.get(id);
  }
  const storageMap = new Map();
  const colorSchemeMeta = { content: 'light dark' };
  const context = vm.createContext({
    document: {
      visibilityState: 'visible',
      listeners: {},
      getElementById: element,
      querySelectorAll() { return []; },
      querySelector(sel) {
        if (sel === 'meta[name="color-scheme"]') return colorSchemeMeta;
        return null;
      },
      addEventListener(type, handler) { this.listeners[type] = handler; },
    },
    localStorage: {
      getItem(k) { return storageMap.has(k) ? storageMap.get(k) : null; },
      setItem(k, v) { storageMap.set(k, String(v)); },
      removeItem(k) { storageMap.delete(k); },
    },
    window: {
      matchMedia() { return { addEventListener() {}, matches: false }; },
      addEventListener() {},
    },
    HTMLDialogElement: function HTMLDialogElement() {},
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    console,
  });
  const source = fs
    .readFileSync(path.join(__dirname, '../public/app.js'), 'utf8')
    .replace(/initStudioApp\(\);\s*$/, '');
  vm.runInContext(
    source +
      '\nglobalThis.ui = {isPreparationReady, getCurrentFinalVideo, renderPreparationSection, renderDocumentsSection, renderUnifiedProductionSection, renderFabricaPanels, renderTelemetryPanel, renderStudioMonitor, syncStageDisclosure};',
    context,
  );
  return { ui: context.ui, element, context, storageMap, colorSchemeMeta };
}

function project() {
  return {
    id: 'test',
    name: 'Producción de prueba',
    masterWavFileName: 'master.wav',
    jsonUrl: '/history/flow.json',
    blueprint: {
      escenas: [
        {
          escena: 1,
          duracion_seg: 4,
          copy: 'Texto adaptado.',
          copy_original: 'Texto original.',
          tiempos_voz_seg: { pausa_final: 0.1 },
        },
      ],
    },
    sceneWavs: [{ escena: 1, url: '/history/scene.wav' }],
    sessionMeta: {
      takesByScene: { '1': [{ takeId: 't1', syncedVideoUrl: '/history/take.mp4' }] },
      selectedTakeByScene: { '1': 't1' },
      finalVideo: null,
    },
  };
}

test('historical project stays readable without claiming recalibration or exposing audio delivery', () => {
  const { ui, element } = loadUi();
  const p = project();
  ui.renderPreparationSection(p);
  assert.equal(element('flow-delivery').hidden, false);
  assert.match(element('preparation-note').textContent, /no se han recalibrado/);
  assert.match(element('preparation-scenes').innerHTML, /Escuchar escena/);
  assert.doesNotMatch(element('preparation-scenes').innerHTML, /download=|master\.wav/);
});

test('pending scene retains reason and valid audio but blocks Flow delivery and montage', () => {
  const { ui, element } = loadUi();
  const p = project();
  p.calibration = {
    status: 'pending',
    scenes: [
      {
        status: 'pending',
        reason: 'La voz excede el objetivo.',
        attempts: 8,
        calibratedBlock: { bloque: 1, duracion_seg: 4, copy_original_bloque: 'Origen.', copy_bloque: 'Adaptado.' },
      },
    ],
  };
  ui.renderUnifiedProductionSection(p);
  assert.equal(element('flow-delivery').hidden, true);
  assert.equal(element('retry-pending-scenes-btn').hidden, false);
  assert.match(element('preparation-scenes').innerHTML, /La voz excede el objetivo/);
  assert.equal(element('merge-render-btn').disabled, true);
  assert.equal(element('documents-list').innerHTML, '');
});

test('unsaved edits immediately suppress stale final video, monitor preview, and document links', () => {
  const { ui, element, context } = loadUi();
  const p = project();
  p.localDirty = true;
  p.sessionMeta.finalVideo = { url: '/history/final.mp4', fileName: 'final.mp4', scenesIncluded: [1] };
  p.documents = [{ kind: 'analysis', url: '/history/analysis.json', fileName: 'analysis.json' }];
  context.fixture = p;
  vm.runInContext(
    "state.projects = [fixture]; state.activeProjectId = fixture.id; state.fabricaStatus.test = { render: { status: 'ready', url: '/api/fabrica/projects/test/file?kind=final' }, episodeOverview: { story: { present: true, beatCount: 2, beats: [{ rangeLabel: '0.0s–4.0s', mode: 'visual', title: 'Inicio' }] }, stillAudit: { present: true, visualAuditStatus: 'clean', current: true, checkedFrames: 3, contactSheetAvailable: true, contactSheetUrl: '/sheet' } } };",
    context,
  );
  ui.renderUnifiedProductionSection(p);
  ui.renderFabricaPanels();
  assert.equal(ui.getCurrentFinalVideo(p), null);
  assert.equal(element('documents-list').innerHTML, '');
  assert.equal(element('story-beats-preview').hidden, true);
  assert.equal(element('episode-postprod-summary').hidden, true);
  assert.equal(element('flow-delivery').hidden, true);
  assert.equal(element('merge-result-box').hidden, true);
  assert.equal(element('studio-monitor-video').hidden, true);
  assert.equal(element('studio-monitor-video').getAttribute('src'), undefined);
});

test('failed preparation reloads persisted progress before rendering and preserves the original error', async () => {
  const { element, context } = loadUi();
  const oldProject = project();
  oldProject.scriptText = 'Guion original.';
  const latestProject = {
    ...oldProject,
    blueprint: null,
    masterWavFileName: '',
    calibration: { status: 'pending', scenes: [] },
  };
  const calls = [];
  context.fetch = async (url) => {
    calls.push(url);
    return url === '/api/smart-blueprint'
      ? { ok: false, json: async () => ({ error: { message: 'El plan recibido es inválido.' } }) }
      : { ok: true, json: async () => ({ projects: [latestProject] }) };
  };
  context.fixture = oldProject;
  vm.runInContext(
    'state.projects = [fixture]; state.activeProjectId = fixture.id; startLiveProgressPolling = () => {}; stopLiveProgressPolling = () => {};',
    context,
  );
  await vm.runInContext('generatePreparation(false)', context);
  assert.deepEqual(calls, ['/api/smart-blueprint', '/api/projects']);
  assert.equal(element('flow-delivery').hidden, true);
  assert.equal(element('retry-pending-scenes-btn').hidden, false);
  assert.equal(element('tts-feedback').textContent, 'El plan recibido es inválido.');
});

test('successful transcription re-renders stages to remove the prior final and documents', async () => {
  const { element, context } = loadUi();
  const oldProject = project();
  oldProject.sessionMeta.finalVideo = { url: '/history/final.mp4', fileName: 'final.mp4', scenesIncluded: [1] };
  const staleProject = {
    ...oldProject,
    scriptText: 'Nuevo guion transcrito.',
    blueprint: null,
    masterWavFileName: '',
    calibration: { status: 'stale', scenes: [] },
    sessionMeta: null,
  };
  context.fixture = oldProject;
  context.fetch = async () => ({
    ok: true,
    json: async () => ({ transcript: staleProject.scriptText, durationSec: 4, projects: [staleProject] }),
  });
  vm.runInContext(
    "state.projects = [fixture]; state.activeProjectId = fixture.id; state.activeSection = 'produccion'; fileToRawBase64 = async () => 'audio'; startLiveProgressPolling = () => {}; stopLiveProgressPolling = () => {}; renderUnifiedProductionSection(fixture);",
    context,
  );
  assert.equal(element('merge-result-box').hidden, false);
  await element('bp-media-file').listeners.change({ target: { files: [{ name: 'guion.wav' }] } });
  assert.equal(element('merge-result-box').hidden, true);
  assert.equal(element('documents-list').innerHTML, '');
  assert.equal(element('ws-panel-textos').hidden, false);
  assert.equal(element('ws-panel-produccion').hidden, true);
  assert.equal(element('wf-step-textos').getAttribute('aria-selected'), 'true');
  assert.equal(element('bp-text-input').value, 'Nuevo guion transcrito.');
});

test('el visor reproduce y descarga el corte creativo sin mostrar una publicación ni auditorías ficticias', () => {
  const { context, element } = loadUi();
  context.fixture = project();
  const sha256='f'.repeat(64);
  const url='/api/fabrica/projects/test/file?kind=preview&sha='+sha256;
  context.pipeline={
    delivery:'creative',
    render:{status:'pending'},
    preview:{status:'ready',url,sha256,label:'Video terminado'},
    research:{present:true,status:'ready'},
    episodeOverview:{style:'Relieve',presenter:false,hasTimeline:true,review:'No debe mostrarse'},
    stages:['voice','direction','production','preview'].map(id=>({id,status:'ready'})),
  };
  vm.runInContext(`state.projects=[fixture];state.activeProjectId=fixture.id;state.activeSection='postproduccion';
    state.fabricaStatus.test=pipeline;renderFabricaPanels();renderStudioMonitor(fixture);`,context);
  assert.equal(element('postproduction-title').textContent,'Entrega TikTok');
  assert.equal(element('postproduction-status').textContent,'Video terminado');
  assert.equal(element('postproduction-result').hidden,false);
  assert.equal(element('postproduction-download').getAttribute('href'),url+'&download=1');
  assert.equal(element('postproduction-cover-download').hidden,true);
  assert.equal(element('postproduction-md-download').hidden,true);
  assert.equal(element('episode-postprod-summary').hidden,true);
  assert.equal(element('postproduction-copy-command').hidden,true);
  assert.equal(element('postproduction-chat-request').textContent,'');
  assert.match(element('monitor-source-switcher').innerHTML,/data-monitor-src="preview">Video completo/);
  element('preview-final-in-monitor-btn').listeners.click();
  assert.equal(element('studio-monitor-video').getAttribute('src'),url);
  assert.equal(vm.runInContext('deriveHomeProjectProgress(fixture).bucket',context),'done');
  context.pipeline.episodeOverview.deliverables={
    coverAvailable:true,coverUrl:'/file?kind=cover',tiktokMdAvailable:true,tiktokMdUrl:'/file?kind=tiktok-md',
  };
  vm.runInContext('renderFabricaPanels()',context);
  assert.equal(element('tiktok-thumbnail').getAttribute('src'),'/file?kind=cover');
  assert.equal(element('save-tiktok').hidden,false);
  assert.equal(element('postproduction-md-download').href,'/file?kind=tiktok-md&download=1');
  context.pipeline.preview={status:'stale'};
  vm.runInContext('renderFabricaPanels();renderStudioMonitor(fixture)',context);
  assert.equal(element('postproduction-result').hidden,true);
  assert.equal(element('postproduction-download').getAttribute('href'),undefined);
  assert.notEqual(element('studio-monitor-video').getAttribute('src'),url);
});

test('3-zone AI Video Studio navigation isolates active stage tabpanel without offscreen layout bloat and reads status cleanly', async () => {
  const { context, element } = loadUi();
  context.fixture = project();
  const calls = [];
  context.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      json: async () => ({
        flow: { status: 'ready', scenes: [{ scene: 1, status: 'ready', file: 'clip.mp4', duration: 4 }] },
        render: { status: 'pending', canRun: false },
      }),
    };
  };
  vm.runInContext("state.projects=[fixture];state.activeProjectId=fixture.id;switchWorkspaceSection('flow');", context);
  await new Promise((resolve) => setImmediate(resolve));

  // Single-focus Workbench: only the active stage tabpanel is visible; inactive panels remain hidden
  assert.equal(element('ws-panel-flow').hidden, false);
  assert.equal(element('ws-panel-textos').hidden, true);
  assert.equal(element('ws-panel-produccion').hidden, true);
  assert.equal(element('ws-panel-documentos').hidden, true);
  assert.equal(element('ws-panel-postproduccion').hidden, true);
  assert.equal(element('wf-step-flow').getAttribute('aria-selected'), 'true');
  assert.equal(element('wf-step-textos').getAttribute('aria-selected'), 'false');

  // Switching to another stage from the rail cleanly swaps focus to the target tabpanel
  vm.runInContext("switchWorkspaceSection('postproduccion');", context);
  assert.equal(element('ws-panel-flow').hidden, true);
  assert.equal(element('ws-panel-postproduccion').hidden, false);
  assert.equal(element('wf-step-postproduccion').getAttribute('aria-selected'), 'true');
  assert.equal(element('wf-step-flow').getAttribute('aria-selected'), 'false');

  assert.equal(calls[0].url, '/api/fabrica/projects/test/status');
  assert.equal(calls[0].options, undefined);
  assert.match(element('flow-stage-scenes').innerHTML, /Escena 1/);
  assert.match(element('flow-stage-scenes').innerHTML, /kind=flow&scene=1/);
});

test('first render can run after prerequisites, exposes QA/TikTok deliverables and telemetry bottleneck, and hides stale outputs', () => {
  const { context, element } = loadUi();
  context.fixture = project();
  vm.runInContext(
    `state.projects=[fixture];state.activeProjectId=fixture.id;
     state.fabricaStatus.test={
       flow:{scenes:[]},
       render:{status:'pending',canRun:true},
       telemetry:{stageTotalsMs:{voice:12000,flow:95000,montage:8000,direction:6000,render:0},totalDurationMs:121000,bottleneckStage:'flow',steps:[{stage:'flow',stepKey:'flow.run',label:'Generando clips',durationMs:95000,status:'ok'}]},
       episodeOverview:{
         episodeId:'ep-test',direction:'Dos ángulos distintos',opening:'A',style:'Ensayo',
         deliverables:{fresh:false,coverAvailable:false,coverUrl:null,tiktokMdAvailable:false,tiktokMdUrl:null}
       }
     };
     renderFabricaPanels();`,
    context,
  );
  assert.equal(element('postproduction-result').hidden, true);
  assert.equal(element('story-beats-preview').hidden, false);
  assert.match(element('telemetry-stages-list').innerHTML, /Mayor demora/);

  vm.runInContext(
    `Object.assign(state.fabricaStatus.test.episodeOverview, {
       opening: null, animaticUrl: '/api/fabrica/projects/test/file?kind=animatic',
       animaticReading: 'La grúa se queda sin fuerza.'
     });
     renderFabricaPanels();
     renderStudioMonitor(fixture);`,
    context,
  );
  assert.match(element('monitor-source-switcher').innerHTML, /data-monitor-src="animatic">Animático/);
  assert.match(element('story-stage-status').textContent, /Animático aprobado · Ensayo · La grúa/);

  vm.runInContext(
    `state.fabricaStatus.test.render={status:'ready',canRun:true,url:'/api/fabrica/projects/test/file?kind=final'};
     state.fabricaStatus.test.episodeOverview.videoReview={observations:'El corte coincide con el golpe.',
       story:[{at:4,idea:'Carga excesiva',action:'El brazo cede.',consequence:'El bulto cae.',
         meaning:'La caja pesa demasiado.',evidence:'La carga vence al motor.',sound:'El motor se apaga.'}],reads:[
       {start:0,end:15,fps:1,frames:15,audio:true},{start:4.1,end:4.4,fps:30,frames:9,audio:false}]};
     state.fabricaStatus.test.episodeOverview.deliverables={fresh:true,coverAvailable:true,coverUrl:'/api/fabrica/projects/test/file?kind=cover',tiktokMdAvailable:true,tiktokMdUrl:'/api/fabrica/projects/test/file?kind=tiktok-md'};
     renderFabricaPanels();`,
    context,
  );
  assert.equal(element('postproduction-result').hidden, false);
  assert.equal(element('episode-video-review').hidden, false);
  assert.equal(element('postproduction-status').textContent,'Listo para publicación');
  assert.match(element('episode-review-notes').textContent, /coincide con el golpe/);
  assert.equal(element('episode-story-reading').hidden, false);
  assert.match(element('episode-story-passages').textContent, /Sin sonido · El brazo cede\. El bulto cae\./);
  assert.match(element('episode-story-passages').textContent, /Con audio · La caja pesa demasiado/);
  assert.match(element('episode-review-windows').textContent, /15 imágenes · audio\n4\.1–4\.4 s · 30 fps · 9 imágenes$/);
  assert.equal(element('postproduction-cover-download').hidden, false);
  assert.equal(element('postproduction-md-download').hidden, false);
  assert.equal(element('studio-monitor-video').getAttribute('src'), '/api/fabrica/projects/test/file?kind=final');

  vm.runInContext(
    `state.fabricaStatus.test.episodeOverview.deliverables={fresh:true,coverAvailable:false,coverStatus:'pending',coverUrl:null,tiktokMdAvailable:true,tiktokMdUrl:'/api/fabrica/projects/test/file?kind=tiktok-md'};
     renderFabricaPanels();`,
    context,
  );
  assert.equal(element('postproduction-result').hidden, false);
  assert.equal(element('postproduction-cover-download').hidden, true);
  assert.equal(element('postproduction-md-download').hidden, false);
  assert.match(element('postproduction-delivery-meta').textContent, /Portada pendiente/);

  vm.runInContext('fixture.localDirty=true;renderFabricaPanels();', context);
  assert.equal(element('episode-video-review').hidden, true);
  assert.equal(element('episode-review-windows').textContent, '');
  assert.equal(element('postproduction-result').hidden, true);
  assert.equal(element('story-beats-preview').hidden, true);
});

test('HTML and CSS follow 3-zone AI Video Studio semantics, 60-30-10 palette tokens, and modern-web-guidance rules without accordions', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../public/styles.css'), 'utf8');

  assert.doesNotMatch(html, /id="project-explorer"|id="stage-context-bar"|id="pipeline-accordion"|<details[^>]*class="stage-card"/);
  assert.doesNotMatch(html, /id="active-voice-select"[^>]*aria-hidden="true"/);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /id="bp-text-input"[\s\S]*?aria-label="/);
  assert.match(html, /for="bp-json-viewer"/);
  assert.match(html, /id="studio-stage-tablist"[^>]*role="tablist"/);
  assert.match(html, /id="studio-timeline-track"/);

  const expectedOrder = ['textos', 'historia', 'flow', 'produccion', 'documentos', 'postproduccion'];
  let prevTabIdx = -1;
  let prevPanelIdx = -1;
  for (const stage of expectedOrder) {
    assert.match(html, new RegExp(`id="wf-step-${stage}"`));
    const tIdx = html.indexOf(`id="wf-step-${stage}"`);
    assert.ok(tIdx > prevTabIdx, `Expected wf-step-${stage} in Story-First DOM order`);
    prevTabIdx = tIdx;

    assert.match(html, new RegExp(`<section[^>]*id="ws-panel-${stage}"[^>]*role="tabpanel"`));
    const pIdx = html.indexOf(`id="ws-panel-${stage}"`);
    assert.ok(pIdx > prevPanelIdx, `Expected ws-panel-${stage} in Story-First DOM order`);
    prevPanelIdx = pIdx;
  }

  // Strict 60-30-10 studio tokens + non-color tab selection shape
  assert.match(css, /--studio-60-canvas:\s*#[0-9a-fA-F]{6}/);
  assert.match(css, /--studio-30-surface:\s*#[0-9a-fA-F]{6}/);
  assert.match(css, /--studio-10-accent:\s*#[0-9a-fA-F]{6}/);
  assert.match(css, /\.stage-rail-tab\[aria-selected="true"\]/);
  assert.doesNotMatch(css, /\.story-beat-title\s*\{[^}]*text-overflow:\s*ellipsis/);

  const summaries = [...html.matchAll(/<summary[\s\S]*?<\/summary>/g)].map((m) => m[0]);
  for (const summaryBlock of summaries) {
    assert.doesNotMatch(summaryBlock, /<h[1-6]\b|<button\b|<a\b/i);
  }
  assert.match(css, /progress\.studio-progress::-webkit-progress-value/);
  assert.match(css, /progress\.studio-progress::-moz-progress-bar/);
  assert.doesNotMatch(css, /::-webkit-progress-value\s*,\s*[^{]*::-moz-progress-bar/);

  // Tablet (>700px) preserves 3-column grid; only mobile (<=700px) stacks to 1fr; right column has larger fr share than center
  assert.doesNotMatch(css, /@media\s*\(max-width:\s*11\d\dpx\)\s*\{[\s\S]*?grid-template-columns:\s*1fr/);
  assert.match(css, /@media\s*\(max-width:\s*700px\)[\s\S]*?grid-template-columns:\s*1fr/);
  assert.match(css, /@container\s+right-studio/);
});

test('auto-advance selects recommended stage in Workbench, preserves manual tab inspection on idle polls, and renders proportional timeline blocks', async () => {
  const { context, element } = loadUi();
  const p = project();
  p.sessionMeta.takesByScene = {};
  p.sessionMeta.selectedTakeByScene = {};
  context.fixture = p;
  context.fetch = async () => ({
    ok: true,
    json: async () => ({ flow: { status: 'pending', scenes: [] }, render: { status: 'pending', canRun: false } }),
  });

  await vm.runInContext('state.projects=[fixture]; openProjectWorkspace("test");', context);
  await new Promise((r) => setImmediate(r));

  // Stage 1 ready, no takes yet -> automatically focuses direction tabpanel
  assert.equal(element('ws-panel-textos').hidden, true);
  assert.equal(element('ws-panel-historia').hidden, false);
  assert.equal(element('wf-step-historia').getAttribute('aria-selected'), 'true');
  assert.match(element('studio-timeline-track').innerHTML, /data-timeline-scene="1"/);

  // User manually clicks 'textos' to inspect script; idle poll with unchanged recommended stage keeps 'textos' focused
  vm.runInContext('switchWorkspaceSection("textos"); syncStageDisclosure(fixture);', context);
  assert.equal(element('ws-panel-textos').hidden, false);
  assert.equal(element('ws-panel-flow').hidden, true);

  // Now Stage 3A ('flow') finishes -> recommended stage advances to 'produccion' automatically
  vm.runInContext(
    'state.fabricaStatus.test = { episodeOverview:{presenter:true},flow: { status: "ready", scenes: [{ scene: 1, status: "ready", file: "c.mp4" }] }, render: { status: "pending", canRun: false } }; syncStageDisclosure(fixture);',
    context,
  );
  assert.equal(element('ws-panel-flow').hidden, true);
  assert.equal(element('ws-panel-produccion').hidden, false);
  assert.equal(element('wf-step-produccion').getAttribute('aria-selected'), 'true');

  // Prev/Next workbench buttons step cleanly between stages
  element('workbench-next-stage-btn').listeners.click();
  assert.equal(vm.runInContext('state.activeSection', context), 'documentos');
  assert.equal(element('ws-panel-documentos').hidden, false);
});

test('tiktok.md lazy preview loads on toggle, invalidates on new render sha256, resets on project switch, and CLI polling hydrates projects', async () => {
  const { context, element } = loadUi();
  const p1 = { ...project(), id: 'p1', name: 'P1', blueprint: null, masterWavFileName: '', sessionMeta: null };
  const p2 = { ...project(), id: 'p2', name: 'P2' };
  const hydratedP1 = project();
  hydratedP1.id = 'p1';
  hydratedP1.name = 'P1';
  hydratedP1.sessionMeta.finalVideo = { url: '/history/base.mp4', fileName: 'base.mp4', scenesIncluded: [1] };

  let mdFetchCount = 0;
  let currentMdBody = '# Copy v1 #IA';
  let projectsHydratedCount = 0;

  context.p1 = p1;
  context.p2 = p2;
  context.fetch = async (url) => {
    if (url === '/api/projects') {
      projectsHydratedCount += 1;
      return { ok: true, json: async () => ({ projects: [hydratedP1, p2] }) };
    }
    if (url.includes('kind=tiktok-md')) {
      mdFetchCount += 1;
      return { ok: true, text: async () => currentMdBody };
    }
    if (url === '/api/fabrica/projects/p1/status') {
      return {
        ok: true,
        json: async () => ({
          project: { id: 'p1', revision: 'rev1' },
          stages: [
            { id: 'voice', status: 'ready' },
            { id: 'flow', status: 'ready' },
            { id: 'montage', status: 'ready' },
            { id: 'direction', status: 'ready' },
            { id: 'render', status: 'ready' },
          ],
          flow: { status: 'ready', scenes: [] },
          render: { status: 'ready', canRun: true, sha256: 'sha_v1', url: '/api/fabrica/projects/p1/file?kind=final' },
          telemetry: { updatedAt: '2026-11-16T23:00:00.000Z', stageTotalsMs: {}, steps: [] },
          episodeOverview: {
            episodeId: 'ep1',
            current: true,
            story: { present: false, beatCount: 0, beats: [] },
            stillAudit: { present: true, visualAuditStatus: 'clean', current: true, checkedFrames: 2 },
            deliverables: {
              fresh: true,
              coverAvailable: true,
              coverUrl: '/api/fabrica/projects/p1/file?kind=cover',
              tiktokMdAvailable: true,
              tiktokMdUrl: '/api/fabrica/projects/p1/file?kind=tiktok-md',
            },
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ status: 'idle', documents: [], flow: { scenes: [] }, render: { status: 'pending', canRun: false } }) };
  };

  vm.runInContext('state.projects = [p1, p2]; state.activeProjectId = "p1";', context);
  await vm.runInContext('refreshFabricaStatus(false)', context);

  // CLI hydration updated p1 with blueprint + base video automatically
  assert.equal(projectsHydratedCount, 1);
  assert.equal(element('merge-result-box').hidden, false);

  // Lazy load tiktok.md when opening <details id="tiktok-md-preview-details">
  element('tiktok-md-preview-details').open = true;
  await element('tiktok-md-preview-details').listeners.toggle();
  assert.equal(mdFetchCount, 1);
  assert.equal(element('tiktok-md-preview-code').textContent, '# Copy v1 #IA');

  // Re-opening same render sha256 uses cache without re-fetching
  await element('tiktok-md-preview-details').listeners.toggle();
  assert.equal(mdFetchCount, 1);

  // New render sha256 invalidates cache and fetches updated markdown
  currentMdBody = '# Copy v2 #Skills';
  vm.runInContext('state.fabricaStatus.p1.render.sha256 = "sha_v2"; renderFabricaPanels();', context);
  await new Promise((r) => setImmediate(r));
  assert.equal(mdFetchCount, 2);
  assert.equal(element('tiktok-md-preview-code').textContent, '# Copy v2 #Skills');

  // Switching to Project 2 closes preview details and clears Project 1 markdown
  await vm.runInContext('openProjectWorkspace("p2")', context);
  assert.equal(element('tiktok-md-preview-details').open, false);
  assert.equal(element('tiktok-md-preview-code').textContent, '');
});

test('unified 9:16 monitor keeps audio and video mutually exclusive per scene and renders dual-clock watchdog telemetry', () => {
  const { context, element } = loadUi();
  const p = project();
  p.blueprint = {
    titulo: 'Skill',
    escenas: [
      { escena: 1, duracion_seg: 15, copy: 'Texto exacto escena uno.' },
      { escena: 2, duracion_seg: 14, copy: 'Texto exacto escena dos.' },
    ],
  };
  p.sceneWavs = [
    { escena: 1, duracion_seg: 15, url: '/history/s1.wav' },
    { escena: 2, duracion_seg: 14, url: '/history/s2.wav' },
  ];
  p.sessionMeta.takesByScene = {
    1: [{ takeId: 't1', audioRevision: 'audio1', syncedVideoUrl: '/history/s1_sync.mp4', origVideoUrl: '/history/s1_orig.mp4' }],
    2: [{ takeId: 't2', audioRevision: 'audio2', syncedVideoUrl: '/history/s2_sync.mp4', origVideoUrl: '/history/s2_orig.mp4' }],
  };
  p.sessionMeta.selectedTakeByScene = { 1: 't1', 2: 't2' };
  p.sessionMeta.sceneRevisions = { 1: 'audio1', 2: 'audio2' };
  p.sessionMeta.finalVideo = { url: '/history/montaje64.mp4', fileName: 'montaje64.mp4', durationSec: 29, scenesIncluded: [1, 2] };

  context.fixture = p;
  vm.runInContext(
    `state.projects = [fixture];
     state.activeProjectId = fixture.id;
     state.fabricaStatus.test = {
       flow: { status: 'ready', scenes: [{ scene: 1, status: 'ready', file: 'f1.mp4' }, { scene: 2, status: 'ready', file: 'f2.mp4' }] },
       render: { status: 'pending', canRun: false },
       telemetry: {
         stageTotalsMs: { voice: 19000, flow: 320000, montage: 26000, direction: 0, render: 0 },
         totalDurationMs: 365000,
         wallClockDurationMs: 2100000,
         firstStartedAt: '2026-11-17T02:09:05.000Z',
         issueCount: 2,
         bottleneckStage: 'flow',
         activeOp: { id: 'op1', stage: 'direction', stepKey: 'direction.analyze', label: 'Analizando', startedAtMs: Date.now() - 100000, stalled: true },
         steps: []
       }
     };
     renderFabricaPanels();`,
    context,
  );

  // Default monitor shows Montaje Base with audio stage hidden
  assert.equal(element('studio-monitor-video').getAttribute('src'), '/history/montaje64.mp4');
  assert.equal(element('studio-monitor-audio-stage').hidden, true);
  assert.equal(element('monitor-scene-strip').hidden, true);

  // Selecting Scene 2 WAV hides video, clears video src, and displays Scene 2 copy + WAV in the 9:16 stage
  vm.runInContext('selectMonitorScene(2, "wav", true);', context);
  assert.equal(element('studio-monitor-video').hidden, true);
  assert.equal(element('studio-monitor-video').getAttribute('src'), undefined);
  assert.equal(element('studio-monitor-audio-stage').hidden, false);
  assert.equal(element('tts-output-player').getAttribute('src'), '/history/s2.wav');
  assert.match(element('monitor-audio-copy').textContent, /Texto exacto escena dos/);

  // Switching Scene 2 to synced 1.0x video immediately clears WAV src and hides audio stage
  vm.runInContext('selectMonitorScene(2, "sync", true);', context);
  assert.equal(element('studio-monitor-audio-stage').hidden, true);
  assert.equal(element('tts-output-player').getAttribute('src'), undefined);
  assert.equal(element('studio-monitor-video').hidden, false);
  assert.equal(element('studio-monitor-video').getAttribute('src'), '/history/s2_sync.mp4');

  // Dual-clock telemetry shows both active time, wall-clock time, retry count, and stalled watchdog warning
  assert.equal(element('telemetry-clock-summary').hidden, false);
  assert.match(element('telemetry-clock-summary').innerHTML, /Reloj real:/);
  assert.match(element('telemetry-clock-summary').innerHTML, /2 reintentos\/cortes/);
  assert.match(element('telemetry-live-label').textContent, /Sin latido/);
});

test('Studio voice and montage metadata, and playback bar floor timing', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.doesNotMatch(html, /Flujo secuencial en 6 pasos:/);
  assert.match(html, /1\. Guion y Voz 1\.0x \(Bloques ≤ 11s\)/);
  assert.match(html, /3\. Clips del Presentador en Google Flow/);
  assert.match(html, /4\. Montaje Base \(Video Base sincronizado\)/);

  const { ui, context, element } = loadUi();
  const p = project();
  p.calibration = {
    status: 'ready',
    calibrationPolicy: { policyId: 'continuous-flow-8-11s', packingMode: 'continuous-flow-8-11s' },
    scenes: [
      { status: 'ready', calibratedBlock: { bloque: 1, duracion_seg: 10, needsFlow: true, copy_original_bloque: 'Uno.', copy_bloque: 'Uno.' } },
      { status: 'ready', calibratedBlock: { bloque: 2, duracion_seg: 11, needsFlow: true, copy_original_bloque: 'Dos.', copy_bloque: 'Dos.' } },
      { status: 'ready', calibratedBlock: { bloque: 3, duracion_seg: 9, needsFlow: true, copy_original_bloque: 'Tres.', copy_bloque: 'Tres.' } },
    ],
  };
  p.blueprint = {
    titulo: 'Flujo 8-11s',
    escenas: [
      { escena: 1, needsFlow: true, duracion_seg: 10, copy: 'Uno.', copy_original: 'Uno.' },
      { escena: 2, needsFlow: true, duracion_seg: 11, copy: 'Dos.', copy_original: 'Dos.' },
      { escena: 3, needsFlow: true, duracion_seg: 9, copy: 'Tres.', copy_original: 'Tres.' },
    ],
  };
  p.sceneWavs = [
    { escena: 1, duracion_seg: 10, url: '/history/s1.wav' },
    { escena: 2, duracion_seg: 11, url: '/history/s2.wav' },
    { escena: 3, duracion_seg: 9, url: '/history/s3.wav' },
  ];
  p.sessionMeta.takesByScene = {
    1: [{ takeId: 't1', syncedVideoUrl: '/history/s1.mp4', origVideoUrl: '/history/o1.mp4' }],
    2: [{ takeId: 't2', syncedVideoUrl: '/history/s2.mp4', origVideoUrl: '/history/o2.mp4' }],
  };
  p.sessionMeta.selectedTakeByScene = { 1: 't1', 2: 't2' };

  context.fixture = p;
  vm.runInContext(
    `state.projects = [fixture];
     state.activeProjectId = fixture.id;
     state.fabricaStatus.test = {
       flow: { status: 'pending', scenes: [] },
       render: { status: 'pending', canRun: false },
       episodeOverview: { episodeId: 'ep-cont', current: true, storyStatus: 'pending', story: { present: false, beats: [] }, assetsCount: 3, scenesCount: 2, sceneFiles: ['scenes/scene-01.tsx', 'scenes/scene-02.tsx'] }
     };`,
    context,
  );

  // Word counter estimates ~N bloques ≤ 11s (~28 words per block)
  element('bp-text-input').value = Array.from({ length: 80 }, (_, i) => `palabra${i}`).join(' ');
  vm.runInContext('updateBpWordCount(); updateTopbarAndFlowStepper();', context);
  assert.match(element('bp-scene-estimator').textContent, /~3 bloques ≤ 11s/);

  ui.renderUnifiedProductionSection(p);
  ui.renderFabricaPanels();
  assert.match(element('preparation-note').textContent, /8–11s[\s\S]*Paso 2 \(Dirección\)[\s\S]*Paso 3 \(Flow opcional\)/);
  assert.match(element('story-stage-status').textContent, /montaje directamente o ensayar/);
  assert.match(element('flow-stage-status').textContent, /elige las intervenciones de Ciro/);
  assert.match(element('stage-meta-textos').textContent, /3 bloques 8–11s · 30s · voice-clock\.json/);
  assert.match(element('stage-meta-flow').textContent, /Clips 8–11s Ciro \(3 escenas\)/);
  assert.match(element('stage-meta-produccion').textContent, /2\/3 clips sincronizados/);
  // Merge remains disabled until Scene 3 clip is also ready
  assert.equal(element('merge-render-btn').disabled, true);

  // Flow stage dialogue badges display verified vs tailTruncated/omissions clearly
  vm.runInContext(
    `state.fabricaStatus.test.flow = {
       status: 'ready',
       scenes: [
         { scene: 1, duration: 10, status: 'ready', file: 'p/s1.mp4', validation: { dialogue: 'verified', coverageRatio: 1 } },
         { scene: 2, duration: 11, status: 'ready', file: 'p/s2.mp4', validation: { dialogue: 'omissions_detected', coverageRatio: 0.8, omittedWords: ['sentimientos', 'nosotros'], tailTruncated: true } },
       ],
     };`,
    context,
  );
  ui.renderFabricaPanels();
  assert.match(element('flow-stage-scenes').innerHTML, /✓ Diálogo íntegro/);
  assert.match(element('flow-stage-scenes').innerHTML, /⚠ Cola truncada \(80%\)/);

  // Playback bar uses floor during playback so 12.55s of 13.00s shows 0:12 / 0:13, snapping to 0:13 / 0:13 at 100% on ended
  assert.equal(vm.runInContext('formatTimecodeMmSs(12.55, { floor: true })', context), '0:12');
  assert.equal(vm.runInContext('formatTimecodeMmSs(13.0, { floor: false })', context), '0:13');

  p.sessionMeta.takesByScene[3] = [{ takeId: 't3', syncedVideoUrl: '/history/s3.mp4', origVideoUrl: '/history/o3.mp4' }];
  p.sessionMeta.selectedTakeByScene[3] = 't3';
  p.sessionMeta.finalVideo = { url: '/history/base30.mp4', fileName: 'base30.mp4', durationSec: 30, scenesIncluded: [1, 2, 3] };
  ui.renderUnifiedProductionSection(p);
  vm.runInContext('updateTopbarAndFlowStepper();', context);
  assert.equal(element('merge-render-btn').disabled, false);
  assert.match(element('merged-final-meta').textContent, /24fps CFR \+ FLAC 1\.0x sin deriva/);
  assert.match(element('stage-meta-produccion').textContent, /Video Base · 30s · 3 escenas/);

  // Progress bar step pills reflect ≤ 11s + reloj and Unir Video Base
  vm.runInContext('updateProgressUi({ mode: "blueprint", step: 3, progress: 65, title: "Preparando" });', context);
  assert.match(element('bp-progress-steps').innerHTML, /1\. Bloques ≤ 11s/);
  assert.match(element('bp-progress-steps').innerHTML, /3\. WAVs \+ reloj/);
  vm.runInContext('updateProgressUi({ mode: "merge", step: 2, progress: 50, title: "Ensamblando" });', context);
  assert.match(element('bp-progress-steps').innerHTML, /2\. Unir Video Base/);

  // Legacy 13-15s project keeps showing 13–15s label
  p.calibration.calibrationPolicy = { policyId: 'continuous-flow-13-15s', packingMode: 'continuous-flow-13-15s' };
  vm.runInContext('updateTopbarAndFlowStepper();', context);
  assert.match(element('stage-meta-textos').textContent, /3 bloques 13–15s · 30s · voice-clock\.json/);

  // Explicit bookend-only project shows "escenas Bookend" in stage-meta-textos
  p.blueprint.escenas[1].needsFlow = false;
  vm.runInContext('updateTopbarAndFlowStepper();', context);
  assert.match(element('stage-meta-textos').textContent, /3 escenas Bookend · 30s · voice-clock\.json/);
});

test('scene detail card is strictly read-only and displays fluid vs wide tail badges', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.doesNotMatch(html, /id="scene-detail-edit-btn"/);
  assert.doesNotMatch(html, /id="scene-detail-emotion-select"/);
  assert.match(html, /id="scene-detail-tail-badge"/);

  const { ui, context, element } = loadUi();
  const p = project();
  p.calibration = {
    status: 'ready',
    scenes: [
      { status: 'ready', calibratedBlock: { bloque: 1, duracion_seg: 14, inicio_voz_seg: 0.035, fin_voz_seg: 13.82, pausa_final_seg: 0.18, needsFlow: true, copy_bloque: 'Escena fluida.' } },
      { status: 'ready', calibratedBlock: { bloque: 2, duracion_seg: 14, inicio_voz_seg: 0.035, fin_voz_seg: 13.15, pausa_final_seg: 0.85, needsFlow: true, copy_bloque: 'Escena con cola larga.' } },
    ],
  };
  p.blueprint = {
    titulo: 'Lectura Cola',
    escenas: [
      { escena: 1, needsFlow: true, duracion_seg: 14, copy: 'Escena fluida.' },
      { escena: 2, needsFlow: true, duracion_seg: 14, copy: 'Escena con cola larga.' },
    ],
  };
  context.fixture = p;
  vm.runInContext('state.projects = [fixture]; state.activeProjectId = fixture.id; state.selectedSceneByProject[fixture.id] = 1;', context);
  ui.renderUnifiedProductionSection(p);
  assert.equal(element('scene-detail-tail-badge').getAttribute('data-tail-state'), 'ok');
  assert.match(element('scene-detail-tail-badge').textContent, /Cola 0\.18s ✓/);

  vm.runInContext('state.selectedSceneByProject[fixture.id] = 2;', context);
  ui.renderUnifiedProductionSection(p);
  assert.equal(element('scene-detail-tail-badge').getAttribute('data-tail-state'), 'warn');
  assert.match(element('scene-detail-tail-badge').textContent, /Cola 0\.85s > 0\.50s/);
  assert.match(element('preparation-scenes').innerHTML, /cola 0\.85s/);
});

test('Montaje Base Panel 4 offers 1-click sync+merge from 02-flow/, per-scene disk sync, filename scene inference + binary upload, honest step labels, and diagnostic badges', async () => {
  const fetchCalls = [];
  const { ui, context, element } = loadUi();
  context.fetch = async (url, init = {}) => {
    fetchCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        if (url === '/api/montage/run') {
          return {
            ok: true,
            streamCopyUsed: true,
            mergeMode: 'stream-copy',
            finalVideo: { url: '/history/base-sc.mp4', fileName: 'base-sc.mp4', durationSec: 28, scenesIncluded: [1, 2], streamCopyUsed: true, mergeMode: 'stream-copy' },
            projects: context.state.projects,
          };
        }
        if (url === '/api/flow-video-retime') {
          return {
            escena: 2,
            take: { takeId: 't2_new', label: 'Toma 1', fluidezPct: 96, errorResidualMs: 8 },
            projects: context.state.projects,
          };
        }
        return { ok: true, flow: { scenes: [] }, render: { status: 'pending' } };
      },
    };
  };

  const p = project();
  p.calibration = {
    status: 'ready',
    scenes: [
      { status: 'ready', calibratedBlock: { bloque: 1, duracion_seg: 14, needsFlow: true, copy_bloque: 'Uno.' } },
      { status: 'ready', calibratedBlock: { bloque: 2, duracion_seg: 14, needsFlow: true, copy_bloque: 'Dos.' } },
    ],
  };
  p.blueprint = {
    titulo: 'Montaje 1-Clic',
    escenas: [
      { escena: 1, needsFlow: true, duracion_seg: 14, copy: 'Uno.' },
      { escena: 2, needsFlow: true, duracion_seg: 14, copy: 'Dos.' },
    ],
  };
  p.sceneWavs = [
    { escena: 1, duracion_seg: 14, url: '/history/s1.wav' },
    { escena: 2, duracion_seg: 14, url: '/history/s2.wav' },
  ];
  p.sessionMeta.takesByScene = {
    1: [
      {
        takeId: 't1',
        label: 'Toma 1',
        fluidezPct: 95,
        errorResidualMs: 12,
        omisionesCount: 1,
        mandatoryVisualWindowsCount: 2,
        origVideoSha256: 'a'.repeat(64),
        syncedVideoUrl: '/history/s1.mp4',
        origVideoUrl: '/api/fabrica/projects/test/file?kind=flow&scene=1&sha=aaaaaaaaaaaaaaaa',
      },
    ],
    2: [],
  };
  p.sessionMeta.selectedTakeByScene = { 1: 't1' };
  p.sessionMeta.finalVideo = {
    url: '/history/base-sc.mp4',
    fileName: 'base-sc.mp4',
    durationSec: 28,
    scenesIncluded: [1, 2],
    streamCopyUsed: true,
    mergeMode: 'stream-copy',
  };

  context.fixture = p;
  vm.runInContext(
    `state.projects = [fixture];
     state.activeProjectId = fixture.id;
     state.fabricaStatus.test = {
       flow: {
         status: 'ready',
         scenes: [
           { scene: 1, status: 'ready', file: 'projects/test/02-flow/rev1/scene-01-aaaaaaaaaaaaaaaa.mp4', sha256: '${'a'.repeat(64)}' },
           { scene: 2, status: 'ready', file: 'projects/test/02-flow/rev1/scene-02-bbbbbbbbbbbbbbbb.mp4', sha256: '${'b'.repeat(64)}' },
         ],
       },
       render: { status: 'pending', canRun: false },
     };`,
    context,
  );

  ui.renderUnifiedProductionSection(p);

  // 1. Smart 1-click button enabled for the 1 pending Flow scene on disk
  const mergeBtn = element('merge-render-btn');
  assert.equal(mergeBtn.disabled, false);
  assert.equal(mergeBtn.getAttribute('data-montage-action'), 'run');
  assert.match(mergeBtn.textContent, /Sincronizar 1 y Unir Base/);

  // 2. Diagnostic badges: ±12ms residual error, amber Modo: visual warning, ⚡ Stream-copy badge, and Scene 2 disk-ready bar
  const slotsHtml = element('scene-slots-grid').innerHTML;
  assert.match(slotsHtml, /±12ms/);
  assert.match(slotsHtml, /⚠ 2 tramos en Modo: visual/);
  assert.match(slotsHtml, /Clip Flow listo en disco/);
  assert.match(slotsHtml, /data-sync-flow-scene="2"/);
  assert.equal(element('merged-stream-copy-badge').hidden, false);

  // 3. Clicking smart #merge-render-btn invokes POST /api/montage/run (1 click)
  const clickHandler = mergeBtn.listeners.click;
  assert.equal(typeof clickHandler, 'function');
  await clickHandler();
  assert.ok(
    fetchCalls.some((c) => c.url === '/api/montage/run' && c.init?.method === 'POST'),
    `Expected POST /api/montage/run call, got ${JSON.stringify(fetchCalls.map((c) => c.url))}`,
  );

  // 4. Honest step pills for retime and montage while preserving merge
  vm.runInContext('updateProgressUi({ mode: "retime", step: 2, progress: 40, title: "Alineando" });', context);
  assert.match(element('bp-progress-steps').innerHTML, /1\. Audio 16k/);
  assert.match(element('bp-progress-steps').innerHTML, /2\. Fonética wav2vec2/);
  vm.runInContext('updateProgressUi({ mode: "montage", step: 4, progress: 92, title: "Uniendo" });', context);
  assert.match(element('bp-progress-steps').innerHTML, /4\. Unir Base/);

  // 5. Filename scene inference + binary application/octet-stream upload (zero Base64)
  fetchCalls.length = 0;
  const fakeBinaryFile = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  fakeBinaryFile.name = 'scene-02-take-final.mp4';
  context.fakeBinaryFile = fakeBinaryFile;
  await vm.runInContext('uploadAndSyncVideosForScene([fakeBinaryFile], "auto")', context);
  const retimeCall = fetchCalls.find((c) => c.url === '/api/flow-video-retime');
  assert.ok(retimeCall, 'Expected POST /api/flow-video-retime');
  assert.equal(retimeCall.init.headers['Content-Type'], 'application/octet-stream');
  assert.equal(retimeCall.init.headers['X-Scene'], '2');
  assert.equal(retimeCall.init.headers['X-Project-Id'], 'test');
  assert.equal(retimeCall.init.body, fakeBinaryFile);

  // 6. Monitor 9:16 must prioritize selected take's origVideoUrl (&sha=) over generic latest Flow URL (Toma 1 vs Toma 2 preview)
  vm.runInContext(
    `state.fabricaStatus.test.flow.scenes = [
       { scene: 1, status: 'ready', file: 'projects/test/02-flow/rev1/scene-01-bbbbbbbbbbbbbbbb.mp4', sha256: '${'b'.repeat(64)}' },
       { scene: 2, status: 'ready', file: 'projects/test/02-flow/rev1/scene-02-dddddddddddddddd.mp4', sha256: '${'d'.repeat(64)}' },
     ];`,
    context,
  );
  const monEntries = vm.runInContext('collectSceneEntriesForMonitor(fixture)', context);
  assert.equal(
    monEntries[0].flowUrl,
    '/api/fabrica/projects/test/file?kind=flow&scene=1&sha=aaaaaaaaaaaaaaaa',
    'Selected take origVideoUrl with &sha= must win over generic ?kind=flow&scene=1',
  );
  assert.equal(
    monEntries[1].flowUrl,
    '/api/fabrica/projects/test/file?kind=flow&scene=2',
    'Scene without a synced take still falls back to latest Flow URL',
  );

  // 7. Partial Flow coverage + overlapping synced/pending scene must NOT double-count or crash /api/montage/run with 409
  // Scene 1 has synced take (sha=aaa) AND a newer Flow clip on disk (sha=ccc); Scene 2 has NO Flow clip yet (pending).
  vm.runInContext(
    `state.fabricaStatus.test.flow.scenes = [
       { scene: 1, status: 'ready', file: 'projects/test/02-flow/rev1/scene-01-cccccccccccccccc.mp4', sha256: '${'c'.repeat(64)}' },
       { scene: 2, status: 'pending', file: null },
     ];`,
    context,
  );
  ui.renderUnifiedProductionSection(p);
  assert.equal(mergeBtn.disabled, false);
  assert.equal(mergeBtn.getAttribute('data-montage-action'), 'sync-batch');
  assert.match(mergeBtn.textContent, /Sincronizar 1 en disco/);
  fetchCalls.length = 0;
  await mergeBtn.listeners.click();
  assert.ok(
    fetchCalls.some((c) => c.url === '/api/flow-video-retime-batch' && c.init?.method === 'POST'),
    `Partial disk sync must invoke /api/flow-video-retime-batch instead of failing /api/montage/run: ${JSON.stringify(fetchCalls.map((c) => c.url))}`,
  );

  // 8. Path A (flow-safe-v6): range label <=10s (<=68 syl), Panel 3 shows "voz -> Flow" decoupled duration and hybrid Whisper / Tartamudeo badges
  p.calibration.calibrationPolicy = { policyId: 'continuous-flow-safe', policyVersion: 'flow-safe-v6', packingMode: 'continuous-flow-safe' };
  vm.runInContext(
    `state.fabricaStatus.test.flow = {
       status: 'ready',
       message: '2/2 clips disponibles',
       scenes: [
         { scene: 1, duration: 6.75, flowDurationSec: 9, flowSpec: { durationSec: 9 }, status: 'ready', file: 'projects/test/02-flow/r/s1.mp4', validation: { dialogue: 'verified', gateTier: 'hybrid_whisper', coverageRatio: 1 } },
         { scene: 2, duration: 7.25, flowDurationSec: 9, flowSpec: { durationSec: 9 }, status: 'ready', file: 'projects/test/02-flow/r/s2.mp4', validation: { dialogue: 'stutter_detected', gateTier: 'hybrid_whisper', repeatedSpans: [{ text: 'el mismo sentido' }] } },
       ],
     };`,
    context,
  );
  assert.equal(vm.runInContext('getProjectBlockRangeLabel(fixture)', context), '4–15s enteros');
  ui.renderFabricaPanels();
  const flowScenesHtml = element('flow-stage-scenes').innerHTML;
  assert.match(flowScenesHtml, /6\.75s voz → 9s Flow/);
  assert.match(flowScenesHtml, /✓ Diálogo íntegro · Whisper/);
  assert.match(flowScenesHtml, /⚠ Tartamudeo · Whisper/);
});

test('Stage 0 (0. Investigación) renders before 1. Voz without breaking Steps 1-6 kickers, supports promotion, and switches to native Editorial view', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.ok(html.indexOf('id="wf-step-investigacion"') < html.indexOf('id="wf-step-textos"'));
  assert.ok(html.indexOf('id="ws-panel-investigacion"') < html.indexOf('id="ws-panel-textos"'));
  assert.doesNotMatch(html, /<dialog[^>]*id="editorial-dialog"/);
  assert.match(html, /<main[^>]*id="home-radar-view"/);
  assert.match(html, /<main[^>]*id="home-editorial-view"/);

  const { context, element } = loadUi();
  const p = { ...project(), blueprint: null, masterWavFileName: '', sessionMeta: null, scriptText: '' };
  context.fixture = p;
  const fetchCalls = [];
  context.fetch = async (url, options = {}) => {
    fetchCalls.push({ url: String(url), options });
    if (String(url).endsWith('/status')) {
      return {
        ok: true,
        json: async () => ({
          stage0: { id: 'research', number: 0, status: 'drafting' },
          research: {
            present: true,
            status: 'drafting',
            mode: 'autonomous',
            title: 'RAG en producción',
            pillar: 'dev-automatizacion',
            thesis: 'El chunking define la calidad real de un sistema RAG.',
            targetMinutes: 3,
            estimatedDurationSec: 178,
            wordCount: 534,
            sourcesCount: 2,
            sources: ['https://example.com/a', 'https://example.com/b'],
            keyTerms: ['RAG', 'embeddings'],
            examplesUsed: ['buscador interno de contratos'],
            dedupVerdict: 'clear',
          },
          flow: { status: 'pending', scenes: [] },
          render: { status: 'pending', canRun: false },
          stages: [
            { id: 'voice', number: 1, status: 'pending' },
            { id: 'story', number: 2, status: 'pending' },
            { id: 'flow', number: 3, status: 'pending' },
            { id: 'montage', number: 4, status: 'pending' },
            { id: 'direction', number: 5, status: 'pending' },
            { id: 'render', number: 6, status: 'pending' },
          ],
        }),
      };
    }
    if (String(url).endsWith('/research/promote')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          research: {
            present: true,
            status: 'ready',
            scriptDraft: 'Guion promovido desde Etapa 0.',
          },
        }),
      };
    }
    if (String(url).startsWith('/api/fabrica/editorial')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          pillarRotation: {
            recommendedPillar: { id: 'dev-automatizacion' },
            rankedPillars: [{ id: 'dev-automatizacion', name: 'Dev y agentes', totalVideos: 0 }],
          },
          existingTopics: [{ id: 't1', title: 'Tu IA inventó un trámite', pillar: 'ia-vida-trabajo', status: 'delivered', thesis: 'Burocracia con IA', keyTerms: ['bots'] }],
          styleProfile: '# Estilo Ciro\nMidudev + Perú neutro.',
        }),
      };
    }
    return { ok: true, json: async () => ({ ok: true, research: { present: true, status: 'drafting', scriptDraft: 'Borrador inicial.', researchMarkdown: '# Notas' } }) };
  };

  await vm.runInContext('state.projects=[fixture]; openProjectWorkspace("test");', context);
  await new Promise((r) => setImmediate(r));

  // Project in Stage 0 drafting auto-focuses 'investigacion' with ETAPA 0 kicker
  assert.equal(element('ws-panel-investigacion').hidden, false);
  assert.equal(element('workbench-stage-kicker').textContent, 'ETAPA 0 · PREPRODUCCIÓN');
  assert.match(element('research-meta-strip').innerHTML, /Tema inédito/);

  // Clicking promote calls POST /research/promote and moves to Paso 1 (textos)
  element('research-draft-textarea').value = 'Guion promovido desde Etapa 0.';
  await element('research-promote-btn').listeners.click();
  assert.ok(fetchCalls.some((c) => c.url === '/api/fabrica/projects/test/research/promote' && c.options?.method === 'POST'));
  assert.equal(vm.runInContext('state.activeSection', context), 'textos');
  assert.equal(element('workbench-stage-kicker').textContent, 'PASO 1 DE 6');

  // Opening Editorial view switches to native full-page Editorial view (no modal) and loads topics + style
  await element('home-open-editorial-btn').listeners.click();
  assert.equal(vm.runInContext('state.activeHomeView', context), 'editorial');
  assert.equal(element('home-main').hidden, true);
  assert.equal(element('home-editorial-view').hidden, false);
  assert.match(element('editorial-topics-list').innerHTML, /Tu IA inventó un trámite/);
  assert.match(element('editorial-style-textarea').value, /Midudev/);
  const profile = 'Habla con calma y adapta el vocabulario a quien te escucha.';
  element('editorial-style-textarea').value = profile;
  await element('editorial-save-style-btn').listeners.click();
  const save = fetchCalls.find(c => c.url === '/api/fabrica/editorial/style' && c.options?.method === 'PUT');
  assert.equal(JSON.parse(save.options.body).styleProfile, profile + '\n');
  assert.equal(vm.runInContext('state.editorialCatalog.styleProfile', context), profile + '\n');
});

test('El guion creativo muestra sus fuentes sin pedir ni descargar un informe ausente', async () => {
  const { context, element } = loadUi();
  context.fixture = project();
  const requests = [];
  context.fetch = async url => {
    requests.push(url);
    return { ok: true, json: async () => ({research: {
      present: true, updatedAt: '2026-01-02', researchMarkdown: '# Fuentes', scriptDraft: 'Nueva versión.',
    }}) };
  };
  const raw = element('research-raw-md');
  raw.parentElement = {};
  vm.runInContext(`
    state.projects = [fixture];
    state.activeProjectId = fixture.id;
    state.fabricaStatus.test = {delivery: 'creative', progress: {active: true},
      research: {present: true, status: 'drafting', updatedAt: '2026-01-01', sources: ['https://example.org/nota']}};
    state.researchDetailByProject.test = {present: true, scriptDraft: 'Una noticia.', researchMarkdown: '', updatedAt: '2026-01-01'};
    renderResearchStagePanel(fixture);
    renderResearchStagePanel(fixture);
  `, context);
  assert.equal(requests.length, 0);
  assert.equal(element('research-draft-textarea').value, 'Una noticia.');
  assert.equal(element('research-promote-btn').hidden, true);
  assert.equal(element('research-dl-md').hidden, true);
  assert.equal(raw.parentElement.hidden, true);
  assert.match(element('research-sources-list').innerHTML, /example.org/);
  vm.runInContext(`
    state.fabricaStatus.test.research.updatedAt = '2026-01-02';
    state.fabricaStatus.test.progress.active = false;
    renderResearchStagePanel(fixture);
  `, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(element('research-draft-textarea').value, 'Nueva versión.');
  assert.equal(element('research-draft-textarea').readOnly, false);
  assert.equal(element('research-dl-md').hidden, false);
  assert.equal(raw.parentElement.hidden, false);
});

test('Copiar prompt conserva las citas, la fuente y el encargo original al reanudar', async () => {
  const { context, element, ui } = loadUi();
  context.fixture = {
    id: 'p1', name: 'Infraestructura', targetMinutes: 1,
    description: 'Explica «quórum» para una audiencia técnica.\nCompara los dos dictámenes.',
    sourceUrl: 'https://example.org/comision',
  };
  vm.runInContext(`state.projects = [fixture]; state.activeProjectId = fixture.id;
    state.fabricaStatus.p1 = {delivery: 'publication', research: {present: false}};`, context);
  let copied;
  context.navigator = { clipboard: { writeText: async text => { copied = text; } } };
  async function copy(id) {
    const btn = element('copy');
    btn.setAttribute('data-copy-prompt', id);
    await context.document.listeners.click({ target: { closest: () => btn } });
    return copied;
  }
  ui.renderFabricaPanels();
  const original = await copy('research-chat-request');
  assert.match(original, /1 minuto/);
  assert.ok(original.includes(context.fixture.description));
  assert.ok(original.includes(context.fixture.sourceUrl));
  assert.match(await copy('flow-chat-request'), /^Consulta las apariciones de Ciro en «Infraestructura».*p1/);

  context.fixture.scriptText = 'Texto definitivo';
  ui.renderFabricaPanels();
  assert.match(await copy('research-chat-request'), /guion literal/);
  vm.runInContext('state.fabricaStatus.p1.progress = { failed: true };', context);
  ui.renderFabricaPanels();
  for (const stage of ['research', 'story', 'documents', 'postproduction']) {
    assert.equal(await copy(stage + '-chat-request'), 'npm run fabrica -- workflow resume --project p1');
  }
});

test('Adaptive zero-redundancy layout hides empty monitor/inspector/timeline per stage and renders Stage 0 research cleanly', async () => {
  const { context, element } = loadUi();
  const emptyProj = { ...project(), blueprint: null, masterWavFileName: '', sessionMeta: null, scriptText: '', sceneWavs: [] };
  context.fixture = emptyProj;

  // 1. Stage 0 (Investigación): no monitor, no inspector, no timeline; renders structured Markdown sections + separates terms/examples
  vm.runInContext(
    `state.projects=[fixture];
     state.activeProjectId=fixture.id;
     state.fabricaStatus.test={
       stages:[{id:'voice',status:'pending'}],
       research:{
         present:true,status:'ready',mode:'directed',pillar:'ia-vida-trabajo',
         thesis:'Acceso local acotado elimina fricción.',
         angle:'Contraste directo manual vs local.',
         targetMinutes:1,estimatedDurationSec:59.8,wordCount:173,sourcesCount:2,
         sources:['https://openai.com/chatgpt/desktop/','https://modelcontextprotocol.io/docs/learn/architecture'],
         keyTerms:['filesystem','protocolo MCP'],
         examplesUsed:['ordenar facturas laborales','cruzar apuntes de estudio'],
         dedupVerdict:'clear'
       }
     };
     state.researchDetailByProject.test={
       present:true,status:'ready',
       researchMarkdown:'# Titulo\\n\\n## 1. Mecanismo técnico\\nUsa **tool calling** sobre el \`filesystem\`.\\n- **Sandbox**: permisos por carpeta.\\n\\n## 5. Fuentes verificables\\n- https://openai.com/chatgpt/desktop/ — App oficial de escritorio.',
       scriptDraft:'Guion de prueba limpio para un minuto.'
     };
     switchWorkspaceSection('investigacion');
     renderResearchStagePanel(fixture);`,
    context,
  );
  const grid = element('studio-bento-grid');
  assert.equal(grid.getAttribute('data-active-stage'), 'investigacion');
  assert.equal(grid.getAttribute('data-has-monitor'), 'false');
  assert.equal(grid.getAttribute('data-has-inspector'), 'false');
  assert.equal(grid.getAttribute('data-has-timeline'), 'false');
  assert.equal(grid.getAttribute('data-has-scenes'), 'false');
  assert.match(element('research-rendered-md').innerHTML, /<h3 class="doc-section-heading">Mecanismo técnico<\/h3>/);
  assert.match(element('research-rendered-md').innerHTML, /<strong>tool calling<\/strong>/);
  assert.match(element('research-rendered-md').innerHTML, /<code>filesystem<\/code>/);
  assert.doesNotMatch(element('research-rendered-md').innerHTML, /Fuentes verificables/, 'Fuentes no deben duplicarse dentro del bloque de notas');
  assert.match(element('research-sources-list').innerHTML, /openai\.com/);
  assert.match(element('research-sources-list').innerHTML, /App oficial de escritorio/);
  assert.match(element('research-terms-list').innerHTML, /protocolo MCP/);
  assert.doesNotMatch(element('research-terms-list').innerHTML, /ordenar facturas/, 'Ejemplos deben ir en su propia lista separada');
  assert.match(element('research-examples-list').innerHTML, /ordenar facturas laborales/);
  assert.equal(element('research-goto-voice-btn').hidden, false);

  // Stage 0 sub-tabs switch cleanly between Guion (default) and Investigación
  assert.equal(element('research-tab-btn-script').getAttribute('aria-selected'), 'true');
  assert.equal(element('research-tab-btn-dossier').getAttribute('aria-selected'), 'false');
  assert.equal(element('research-tabpanel-script').hidden, false);
  assert.equal(element('research-tabpanel-dossier').hidden, 'until-found');
  element('research-tab-btn-dossier').listeners.click();
  assert.equal(element('research-tab-btn-dossier').getAttribute('aria-selected'), 'true');
  assert.equal(element('research-tab-btn-script').getAttribute('aria-selected'), 'false');
  assert.equal(element('research-tabpanel-dossier').hidden, false);
  assert.equal(element('research-tabpanel-script').hidden, 'until-found');

  // 2. Stage 1 (Voz) before voice synthesis: hides empty monitor/inspector/timeline
  vm.runInContext(`switchWorkspaceSection('textos');`, context);
  assert.equal(grid.getAttribute('data-has-monitor'), 'false');
  assert.equal(grid.getAttribute('data-has-inspector'), 'false');
  assert.equal(grid.getAttribute('data-has-timeline'), 'false');

  // 3. Stage 1 once voice WAV is sealed replaces duplicate bottom single-scene inspector with full-height continuous script feed; Stage 2 also hides redundant inspector
  const voiceOnlyProj = { ...project(), sessionMeta: null };
  context.voiceProj = voiceOnlyProj;
  vm.runInContext(`state.projects=[voiceProj]; state.activeProjectId=voiceProj.id; switchWorkspaceSection('textos');`, context);
  assert.equal(grid.getAttribute('data-has-monitor'), 'false');
  assert.equal(grid.getAttribute('data-has-inspector'), 'false');
  assert.equal(grid.getAttribute('data-has-timeline'), 'true');

  vm.runInContext(`switchWorkspaceSection('historia');`, context);
  assert.equal(grid.getAttribute('data-has-monitor'), 'false');
  assert.equal(grid.getAttribute('data-has-inspector'), 'false');
  assert.equal(grid.getAttribute('data-has-timeline'), 'true');

  // 4. Stage 4 (Montaje) & Stage 6 (Render) with video: show 9:16 monitor + timeline, hide redundant scene inspector
  const mediaProj = project();
  context.mediaProj = mediaProj;
  vm.runInContext(`state.projects=[mediaProj]; state.activeProjectId=mediaProj.id; switchWorkspaceSection('produccion');`, context);
  assert.equal(grid.getAttribute('data-has-monitor'), 'true');
  assert.equal(grid.getAttribute('data-has-inspector'), 'false');
  assert.equal(grid.getAttribute('data-has-timeline'), 'true');

  vm.runInContext(`switchWorkspaceSection('postproduccion');`, context);
  assert.equal(grid.getAttribute('data-has-monitor'), 'true');
  assert.equal(grid.getAttribute('data-has-inspector'), 'false');
  assert.equal(grid.getAttribute('data-has-timeline'), 'true');

  // 5. Stage 3 (Flow) with scenes keeps monitor + inspector + timeline
  vm.runInContext(`switchWorkspaceSection('flow');`, context);
  assert.equal(grid.getAttribute('data-has-monitor'), 'true');
  assert.equal(grid.getAttribute('data-has-inspector'), 'true');
  assert.equal(grid.getAttribute('data-has-timeline'), 'true');
});

test('Modern Home Command Deck classifies projects across Todos/En curso/Finalizados/Borradores and renders Editorial Pulse (5 pillars + Radar)', async () => {
  const { context, element } = loadUi();
  const activeProj = {
    ...project(),
    id: 'p_active',
    name: 'Tus archivos con IA vs manual',
    masterWavFileName: '',
    blueprint: null,
    sessionMeta: null,
    documents: [],
    stats: { wordCount: 173, sceneCount: 0, syncedSceneCount: 0, durationSec: 0, hasFinalVideo: false },
  };
  const doneProj = {
    ...project(),
    id: 'p_done',
    name: 'Video entregado final',
    stats: { wordCount: 210, sceneCount: 6, syncedSceneCount: 6, durationSec: 68, hasFinalVideo: true },
  };
  const draftProj = {
    ...project(),
    id: 'p_draft',
    name: 'Idea en borrador',
    scriptText: '',
    masterWavFileName: '',
    blueprint: null,
    sessionMeta: null,
    documents: [],
    stats: { wordCount: 0, sceneCount: 0, syncedSceneCount: 0, durationSec: 0, hasFinalVideo: false },
  };

  context.homeFixtures = [activeProj, doneProj, draftProj];
  vm.runInContext(
    `state.projects = homeFixtures;
     state.editorialCatalog = {
       existingTopics: [
         { projectId: 'p_active', pillar: 'ia-vida-trabajo', status: 'in_production', thesis: 'Acceso local controlado.' },
         { projectId: 'p_done', pillar: 'dev-automatizacion', status: 'delivered', thesis: 'Motor real.' }
       ],
       pillarRotation: {
         recommendedPillar: { id: 'negocios-errores', name: 'Negocios y errores' },
         rankedPillars: [
           { id: 'negocios-errores', name: 'Negocios y errores', totalVideos: 0 },
           { id: 'ia-vida-trabajo', name: 'IA en vida y trabajo', totalVideos: 1 }
         ]
       }
     };
     state.editorialRadar = {
       generatedAt: '2026-11-24T22:00:00Z',
       fromCache: true,
       opportunities: [
         { lang: 'en', title: 'Local AI Agents Benchmark', url: 'https://example.com/1', channelName: 'Fireship', outlierRatio: 4.5, spanishGap: 'high_opportunity' }
       ]
     };
     setHomeStatusFilter('all');
     renderHomeEditorialPulse();`,
    context,
  );

  assert.equal(element('home-count-all').textContent, '3');
  assert.equal(element('home-count-active').textContent, '1');
  assert.equal(element('home-count-done').textContent, '1');
  assert.equal(element('home-count-draft').textContent, '1');
  assert.match(element('projects-grid').innerHTML, /Tus archivos con IA vs manual/);
  assert.match(element('projects-grid').innerHTML, /Siguiente: 1\. Voz/);
  assert.match(element('projects-grid').innerHTML, /Video entregado final/);
  assert.match(element('projects-grid').innerHTML, /slate-stage-track/);

  // Filter to Finalizados only shows doneProj
  vm.runInContext(`setHomeStatusFilter('done');`, context);
  assert.match(element('projects-grid').innerHTML, /Video entregado final/);
  assert.doesNotMatch(element('projects-grid').innerHTML, /Idea en borrador/);

  // Filter to Borradores only shows draftProj
  vm.runInContext(`setHomeStatusFilter('draft');`, context);
  assert.match(element('projects-grid').innerHTML, /Idea en borrador/);
  assert.doesNotMatch(element('projects-grid').innerHTML, /Tus archivos con IA vs manual/);

  // Topbar counts stay synced even without the removed bottom pulse block
  assert.equal(element('editorial-tab-radar-count').textContent, '1');
  assert.equal(element('editorial-tab-registry-count').textContent, '2');

  // Producciones home must stay clean: no bottom pulse, no settings modal, no YouTube details in Radar
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.doesNotMatch(html, /id="home-editorial-pulse"/);
  assert.doesNotMatch(html, /id="home-radar-refresh-btn"/);
  assert.doesNotMatch(html, /id="settings-dialog"/);
  assert.doesNotMatch(html, /class="compact-subdetails radar-api-details"/);
  assert.match(html, /id="home-radar-open-all-btn"[\s\S]*Explorar Radar \$0/);
  assert.match(html, /id="editorial-radar-refresh-btn"[\s\S]*Escanear radar/);

  // Clicking "Ver todo →" switches directly to native full-page Radar view (hiding Producciones)
  context.fetch = async (url) => {
    if (String(url).includes('/editorial/radar')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          fromCache: true,
          generatedAt: '2026-11-24T22:00:00Z',
          recommendedPillar: 'dev-automatizacion',
          stats: { outliersCount: 2, youtubeChannelsOk: 27 },
          opportunitiesCount: 2,
          opportunities: [
            {
              id: 'yt_abc123',
              videoId: 'abc123',
              sourceKind: 'youtube_outlier',
              pillar: 'dev-automatizacion',
              lang: 'en',
              title: 'MCP Agents Architecture Deep Dive',
              url: 'https://www.youtube.com/watch?v=abc123',
              channelName: 'Fireship',
              outlierRatio: 4.8,
              isStrongOutlier: true,
              views: 420000,
              durationIso: 'PT14M05S',
              spanishSaturation: { verdict: 'high_opportunity' },
            },
            {
              id: 'hn_999',
              sourceKind: 'hacker_news',
              pillar: 'negocios-errores',
              lang: 'en',
              title: 'Postmortem: Cloud Bill Exploded Overnight',
              url: 'https://news.ycombinator.com/item?id=999',
              channelName: 'Hacker News',
              points: 512,
            },
          ],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        ok: true,
        pillarRotation: {
          recommendedPillar: { id: 'dev-automatizacion' },
          rankedPillars: [
            { id: 'dev-automatizacion', name: 'Agentes, Codex, Skills y RAG', totalVideos: 0 },
            { id: 'negocios-errores', name: 'Empresas Tech, dinero y fallos', totalVideos: 0 },
          ],
        },
        existingTopics: [],
        styleProfile: '# Estilo',
      }),
    };
  };

  await element('home-radar-open-all-btn').listeners.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(vm.runInContext('state.activeHomeView', context), 'radar');
  assert.equal(element('home-main').hidden, true);
  assert.equal(element('home-radar-view').hidden, false);
  assert.equal(element('home-editorial-view').hidden, true);
  assert.match(element('editorial-radar-categories').innerHTML, /Agentes, Codex y RAG/);
  assert.match(element('editorial-radar-categories').innerHTML, /Empresas Tech/);
  assert.match(element('editorial-radar-list').innerHTML, /MCP Agents Architecture Deep Dive/);
  assert.match(element('editorial-radar-list').innerHTML, /Resumir video/);
  assert.match(element('editorial-radar-list').innerHTML, /Copiar para chat/);
  assert.match(element('editorial-radar-list').innerHTML, /\+ Crear/);
  assert.match(element('editorial-radar-list').innerHTML, /14:05/);
  assert.match(element('editorial-radar-list').innerHTML, /Postmortem: Cloud Bill Exploded Overnight/);
  assert.match(element('editorial-radar-list').innerHTML, /Siguiente en rotación/);

  // Clicking "+ Crear" opens the project modal with duration picker (1-10 min) and updates word-budget hint
  let projectModalOpened = false;
  element('project-modal-dialog').showModal = () => { projectModalOpened = true; };
  vm.runInContext(`openProjectModalForCreate('Vibe Coding vs Agentic Coding', { sourceUrl: 'https://www.youtube.com/watch?v=abc123', channelName: 'IBM Technology', targetMinutes: 5 });`, context);
  assert.equal(projectModalOpened, true);
  assert.equal(element('project-modal-name').value, 'Vibe Coding vs Agentic Coding');
  assert.equal(element('project-modal-minutes').value, '5');
  assert.match(element('project-modal-duration-hint').textContent, /900 palabras/);
  assert.match(element('project-modal-source-preview').innerHTML, /IBM Technology/);

  // Clicking "Resumir video" opens native <dialog id="radar-inspect-dialog"> immediately and renders full Gemini breakdown
  assert.match(html, /<dialog[^>]*id="radar-inspect-dialog"[^>]*closedby="any"/);
  let inspectModalOpened = false;
  element('radar-inspect-dialog').showModal = () => {
    inspectModalOpened = true;
    element('radar-inspect-dialog').open = true;
  };
  element('radar-inspect-dialog').close = () => {
    element('radar-inspect-dialog').open = false;
  };
  context.fetch = async (url) => {
    if (String(url).includes('/editorial/inspect-video')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          fromCache: false,
          videoId: 'abc123',
          url: 'https://www.youtube.com/watch?v=abc123',
          model: 'example-analysis-model',
          analysis: {
            detectedLanguage: 'en',
            videoTitleSummary: 'Arquitectura real de agentes MCP en producción',
            coreThesis: 'Los servidores MCP desacoplan herramientas de los prompts sin pegar código frágil.',
            hookStrategy: 'Arranca mostrando una integración rota que se arregla en 10 líneas.',
            keyClaimsAndData: ['Reduce código de integración en 60%'],
            visualEvidenceShown: ['Diagrama cliente-servidor JSON-RPC'],
            gapsAndWeaknesses: ['No cubre autenticación OAuth ni límites de latencia'],
            primarySourcesToVerify: ['Especificación oficial MCP'],
            technicalTerms: ['MCP', 'JSON-RPC', 'Tool Calling'],
            technicalNoiseToDrop: ['Detalle sobre OAuth'],
            suggestedPillar: 'dev-automatizacion',
            suggestedSpanishAngle: 'Cómo diseñar servidores MCP seguros para producción sin caer en demos de juguete.',
          },
          dedup: { verdict: 'clear', recommendation: 'Tema inédito' },
        }),
      };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  await vm.runInContext(
    `openRadarVideoInspectModal('abc123', { title: 'MCP Agents Architecture Deep Dive', channelName: 'Fireship', url: 'https://www.youtube.com/watch?v=abc123' })`,
    context,
  );
  assert.equal(inspectModalOpened, true);
  assert.match(element('radar-inspect-modal-title').textContent, /Arquitectura real de agentes MCP/);
  assert.match(element('radar-inspect-modal-body').innerHTML, /Ángulo sugerido en español para Ciro/);
  assert.match(element('radar-inspect-modal-body').innerHTML, /Reduce código de integración en 60%/);
  assert.match(element('radar-inspect-modal-body').innerHTML, /No cubre autenticación OAuth/);
  assert.match(element('radar-inspect-modal-body').innerHTML, /JSON-RPC/);
  assert.equal(element('radar-inspect-create-btn').hidden, false);
  assert.equal(element('radar-inspect-yt-link').hidden, false);
  const dossier = vm.runInContext('buildRadarInspectCopyText(activeRadarInspectContext)', context);
  assert.match(dossier, /Apertura del video/);
  assert.match(dossier, /Detalle sobre OAuth/);
  assert.match(dossier, /Enfoque opcional/);
  assert.doesNotMatch(dossier, /a descartar|1 promesa|atrapó vistas/);

  // Clicking "+ Crear proyecto" inside summary modal closes summary and prefills title + angle description
  projectModalOpened = false;
  element('radar-inspect-create-btn').listeners.click();
  assert.equal(element('radar-inspect-dialog').open, false);
  assert.equal(projectModalOpened, true);
  assert.match(element('project-modal-name').value, /Arquitectura real de agentes MCP/);
  assert.match(element('project-modal-desc').value, /servidores MCP seguros/);
});

test('Light/Dark theme toggle follows color-scheme meta & localStorage contract and centralized Settings exposes 5 organized sections', async () => {
  const { element, context, storageMap, colorSchemeMeta } = loadUi();
  const studioHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');

  // Both Studio and Library declare light+dark support with FOUC prevention and discreet toggle
  for (const docHtml of [studioHtml]) {
    assert.match(docHtml, /<meta name="color-scheme" content="light dark">/);
    assert.match(docHtml, /localStorage\.getItem\('color-scheme'\)/);
    assert.match(docHtml, /data-theme-toggle/);
  }

  // Centralized Settings markup contains all 5 organized categories (no Salud del Sistema) and discreet /library link
  for (const sec of ['appearance', 'apis', 'flow', 'voices', 'system']) {
    assert.match(studioHtml, new RegExp(`data-settings-section="${sec}"`));
    assert.match(studioHtml, new RegExp(`data-settings-panel="${sec}"`));
  }
  assert.doesNotMatch(studioHtml, /data-settings-section="health"/);
  assert.doesNotMatch(studioHtml, /data-settings-panel="health"/);
  assert.doesNotMatch(studioHtml, /id="ws-stage-health-alert"/);
  assert.doesNotMatch(studioHtml, /class="home-nav-item"[^>]*href="\/library"/);
  assert.doesNotMatch(studioHtml, /topbar-lib-link/);

  // 2-state Sun/Moon quick toggle (mock OS is light -> toggling pins dark -> toggling again clears storage back to system)
  assert.equal(colorSchemeMeta.content, 'light dark');
  vm.runInContext(`toggleQuickTheme();`, context);
  assert.equal(storageMap.get('color-scheme'), 'dark');
  assert.equal(colorSchemeMeta.content, 'dark');
  assert.match(element('settings-theme-resolved-note').textContent, /oscuro fijo/i);

  vm.runInContext(`toggleQuickTheme();`, context);
  assert.equal(storageMap.has('color-scheme'), false);
  assert.equal(colorSchemeMeta.content, 'light dark');
  assert.match(element('settings-theme-resolved-note').textContent, /sistema operativo/i);

  // Explicit 3-state selection inside Settings -> Apariencia
  vm.runInContext(`setExplicitThemePreference('light');`, context);
  assert.equal(storageMap.get('color-scheme'), 'light');
  assert.equal(colorSchemeMeta.content, 'light');

  // Opening Settings from a project workspace shows "Volver al proyecto" and hydrates overview
  context.fetch = async (url) => {
    if (String(url).includes('/settings/overview')) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          apis: { geminiConfigured: true, youtubeConfigured: true },
          flow: {
            prepared: true,
            chromeAvailable: true,
            sessionStatus: 'ready',
            verifiedEmail: 'ciro@example.com',
            editorVerified: true,
            characterCiroVerified: true,
            bindingVerified: true,
            configurationVerified: true,
            lastVerifiedAt: '2026-11-24T12:00:00Z',
            cooldownActive: false,
          },
          paths: {
            projectsRoot: '/tmp/projects',
            libraryRoot: '/tmp/library',
            studioData: '/tmp/data',
            flowProfileDir: '/tmp/flow',
          },
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };

  await vm.runInContext(`openSettingsView({ section: 'flow', returnProjectId: 'proj_demo' });`, context);
  await new Promise((r) => setImmediate(r));
  assert.equal(vm.runInContext('state.activeHomeView', context), 'settings');
  assert.equal(vm.runInContext('state.activeSettingsSection', context), 'flow');
  assert.equal(element('home-settings-view').hidden, false);
  assert.equal(element('home-main').hidden, true);
  assert.equal(element('home-return-workspace-btn').hidden, false);
  assert.equal(element('home-open-settings-btn').getAttribute('aria-current'), 'page');
  assert.equal(element('settings-gemini-status').textContent, 'Configurada');
  assert.equal(element('editorial-yt-key-status').textContent, 'Configurada');
  assert.equal(element('settings-appearance-status').textContent, 'Aplicada');
  assert.match(element('settings-apis-dot').className, /is-ok/);
  assert.equal(element('settings-flow-status').textContent, 'Configurado');
  assert.match(element('settings-flow-status').className, /is-ok/);
  assert.match(element('settings-flow-dot').className, /is-ok/);
  assert.equal(element('settings-flow-login-btn').hidden, true);
  assert.match(studioHtml, /id="settings-flow-inspect-btn"[^>]*>Verificar sesión y saldo<\/button>/);
  assert.equal(element('settings-flow-inspect-btn').hidden, false);
  assert.equal(element('settings-flow-pause').hidden, true);
  assert.match(element('settings-flow-email').textContent, /ciro@example\.com/);
  assert.equal(element('settings-flow-account').textContent, 'Verificada');
  assert.equal(element('settings-flow-editor').textContent, 'Disponible');
  assert.equal(element('settings-flow-ciro').textContent, 'Disponible');
  assert.match(element('settings-flow-meta').textContent, /Última verificación.*2026/);
  assert.match(element('settings-paths-list').innerHTML, /\/tmp\/flow/);
});

test('Configuración distingue claves guardadas, opcionales y verificadas sin reenviar credenciales', async () => {
  const { element, context } = loadUi();
  vm.runInContext('renderSettingsOverview({apis:{geminiConfigured:true,youtubeConfigured:false}})', context);
  const gemini = element('settings-gemini-status');
  const yt = element('editorial-yt-key-status');
  assert.equal(gemini.textContent, 'Configurada');
  assert.equal(yt.textContent, 'Opcional');
  assert.doesNotMatch(yt.className, /is-warn/);
  assert.equal(element('youtube-verify').hidden, true);
  assert.equal(element('gemini-key-form').hidden, true);
  assert.equal(element('gemini-edit').textContent, 'Cambiar clave');
  assert.match(element('settings-apis-dot').className, /is-ok/);
  const calls = [];
  let success = true;
  context.fetch = async (url, options) => {
    calls.push([url, options.method, JSON.parse(options.body)]);
    return { ok: success, json: async () => ({
      verified: success, checkedAt: '2026-12-13T19:00:00Z', error: success ? null : { message: 'Acceso rechazado' },
    }) };
  };
  await element('gemini-verify').listeners.click();
  assert.deepEqual(calls[0], ['/api/fabrica/settings/gemini/verify', 'POST', {}]);
  assert.equal(gemini.textContent, 'Verificada');
  assert.match(element('gemini-checked').textContent, /2026/);
  element('gemini-edit').listeners.click();
  const input = element('api-key-input');
  assert.equal(input.value, '');
  input.value = 'borrador';
  element('toggle-key-btn').listeners.click();
  assert.equal(input.type, 'text');
  success = false;
  await element('gemini-key-form').listeners.submit({preventDefault() {}});
  assert.equal(gemini.textContent, 'Verificada');
  assert.equal(element('gemini-key-form').hidden, false);
  assert.match(element('gemini-feedback').textContent, /rechazado/);
  element('gemini-cancel').listeners.click();
  assert.equal(input.value, '');
  assert.equal(input.type, 'password');
  assert.equal(element('gemini-key-form').hidden, true);
  await element('gemini-verify').listeners.click();
  assert.equal(gemini.textContent, 'Sin verificar');
  assert.match(element('settings-apis-dot').className, /is-warn/);
  assert.equal(element('gemini-verify').textContent, 'Reintentar');
  assert.equal(element('settings-voices-status').textContent, 'Revisar Gemini');
  success = true;
  element('gemini-edit').listeners.click();
  input.value = 'nueva';
  await element('gemini-key-form').listeners.submit({preventDefault() {}});
  assert.deepEqual(calls.at(-1), ['/api/fabrica/settings/gemini-key', 'PUT', {apiKey:'nueva', verify:true}]);
  assert.equal(input.value, '');
  assert.equal(element('gemini-key-form').hidden, true);
  assert.equal(gemini.textContent, 'Verificada');
});

test('Voces muestra registros reales, consentimiento y coincidencia remota sin clonar', async () => {
  const { context, element } = loadUi();
  vm.runInContext('renderSettingsOverview({apis:{geminiConfigured:true, youtubeConfigured:true}})', context);
  const badge = element('settings-voices-status');
  const list = element('voices-manager-list');
  assert.equal(badge.textContent, 'Sin registros');
  assert.equal(list.innerHTML, '');
  assert.equal(element('settings-consent-status').textContent, 'Sin archivo guardado');
  vm.runInContext(`state.localVoices = [{id:'voz1', display_name:'Voz normal', registerKey:'normal'}];
    state.hasSavedConsent = true; renderVoiceCards()`, context);
  assert.equal(badge.textContent, 'Configurada');
  assert.match(element('settings-voices-meta').textContent, /1 de 6/);
  assert.equal(element('settings-consent-status').textContent, 'Guardado');
  assert.equal(element('clone-form').hidden, true);
  assert.doesNotMatch(list.innerHTML, /Eliminar/);
  element('manage-voices-btn').listeners.click();
  assert.match(list.innerHTML, /Eliminar/);
  assert.equal(element('clone-form').hidden, false);
  element('manage-voices-btn').listeners.click();
  let payload = { remoteReplicatedVoices: [{ id: 'voz1' }] };
  const calls = [];
  context.fetch = async (url, options) => {
    calls.push([url,options?.method || 'GET']);
    return {ok:true, json:async () => payload};
  };
  const verify = element('sync-voices-btn').listeners.click;
  await verify();
  assert.deepEqual(calls, [['/api/voices','GET']]);
  assert.equal(badge.textContent, 'Verificada');
  payload = {remoteReplicatedVoices:[{id:'otra'}]};
  await verify();
  assert.equal(badge.textContent, 'Revisar tonos');
  assert.match(list.innerHTML, /No aparece en Gemini/);
  payload = {error:{message:'Error de cuenta'}};
  await verify();
  assert.equal(badge.textContent, 'Sin verificar');
  assert.doesNotMatch(list.innerHTML, /otra/);
  assert.match(element('settings-voices-dot').className, /is-warn/);
});

test('Sistema diferencia las carpetas opcionales, los permisos y la caché vacía', () => {
  const { context, element } = loadUi();
  context.storage = {
    paths: { projectsRoot: '/tmp/<proyectos>' }, temporaryFiles: 0,
    pathStatus: {projectsRoot:'ready',libraryRoot:'ready',studioData:'ready',voiceRoot:'ready',flowProfileDir:'missing'},
  };
  const show = () => vm.runInContext('renderStorageSettings(storage)', context);
  show();
  assert.equal(element('settings-system-status').textContent, 'Disponible');
  assert.match(element('settings-paths-list').innerHTML, /&lt;proyectos&gt;/);
  assert.equal(element('clear-cache-btn').hidden, true);
  context.storage.pathStatus.studioData = 'unavailable';
  context.storage.temporaryFiles = 2;
  show();
  assert.equal(element('settings-system-status').textContent, 'Revisar rutas');
  assert.equal(element('clear-cache-btn').hidden, false);
  assert.match(element('settings-cache-meta').textContent, /2 archivos/);
});

test('Flow exige verificación en vivo y reemplaza el resultado anterior al fallar la sesión o el editor', async () => {
  const { element, context } = loadUi();
  const status = element('settings-flow-status');
  const ciro = element('settings-flow-ciro');
  const feedback = element('editorial-dialog-feedback');
  const inspect = element('settings-flow-inspect-btn');
  const login = element('settings-flow-login-btn');
  const ready = {
    sessionStatus: 'ready', prepared: true, liveVerified: true, editorVerified: true,
    characterCiroVerified: true, bindingVerified: true, configurationVerified: true, lastVerifiedAt: '2026-12-13T18:00:00Z',
  };
  const check = async (button, flow, error) => {
    let request;
    context.fetch = async (url, options) => {
      request = [url, JSON.parse(options.body), inspect.disabled, login.disabled];
      assert.equal(element('settings-flow-dot').hidden, true);
      assert.doesNotMatch(status.className, /is-ok/);
      return { ok: !error, json: async () => ({ flow, error }) };
    };
    await button.listeners.click();
    assert.deepEqual(request, [
      '/api/fabrica/flow/' + (button === login ? 'login' : 'inspect'),
      button === login ? {} : { verifyLive: true }, true, true,
    ]);
    assert.ok(!inspect.disabled && !login.disabled);
  };
  await check(inspect, ready);
  assert.equal(status.textContent, 'Conectado');
  assert.equal(login.hidden, true);
  assert.equal(inspect.hidden, false);
  assert.match(status.className, /is-ok/);
  assert.match(ciro.className, /is-ok/);
  assert.match(feedback.className, /is-success/);
  assert.equal(element('settings-flow-config').textContent, 'Verificados');
  assert.match(element('settings-flow-config-detail').textContent, /720p · ×1/);
  assert.equal(element('settings-flow-binding').textContent, 'Vinculado');
  for (const [code, label] of [['FLOW_BROWSER_CLOSED', 'Chrome se cerró'], ['FLOW_PROFILE_IN_USE', 'Perfil de Chrome en uso'],
    ['FLOW_BROWSER_UNAVAILABLE', 'Chrome sin respuesta'], ['FLOW_LOCK_BUSY', 'Flow en uso']]) {
    await check(inspect, code === 'FLOW_BROWSER_UNAVAILABLE' ? undefined : ready, { code, message: label });
    assert.equal(status.textContent, label);
    assert.match(status.className, /is-warn/);
    assert.match(element('settings-flow-meta').textContent, /Vuelve a verificar.*Última verificación/);
    assert.equal(element('settings-flow-binding').textContent, 'Vinculado');
    assert.equal(element('settings-flow-account').textContent, 'Verificada');
    assert.equal(login.hidden, true);
    assert.equal(inspect.hidden, false);
  }
  const paused = { ...ready, cooldownActive: true, cooldown: {
    reason: 'actividad', until: '2026-12-13T18:30:00Z', source: 'local',
  } };
  await check(inspect, paused);
  assert.match(feedback.textContent, /pausa de envíos/);
  assert.match(status.className, /is-warn/);
  await check(inspect, paused, { code: 'FLOW_UNUSUAL_ACTIVITY', message: 'Actividad inusual' });
  assert.equal(status.textContent, 'Configurado');
  assert.equal(login.hidden, true);
  assert.equal(element('settings-flow-binding').textContent, 'Vinculado');
  assert.match(element('settings-flow-cooldown').textContent, /Actividad inusual · Pausa local/);
  for (const bindingIssue of ['FLOW_CHARACTER_NOT_BOUND', 'FLOW_COMPOSER_OCCUPIED', null]) {
    await check(inspect, { ...ready, prepared: false, bindingVerified: false, bindingIssue });
    assert.match(status.className, /is-warn/);
    assert.equal(login.hidden, true);
    assert.match(ciro.className, /is-ok/);
    assert.doesNotMatch(element('settings-flow-binding').className, /is-ok/);
    assert.equal(element('settings-flow-config').textContent, 'Verificados');
    assert.doesNotMatch(feedback.className, /is-success/);
    if (bindingIssue === 'FLOW_COMPOSER_OCCUPIED') assert.match(element('settings-flow-binding-detail').textContent, /borrador/);
  }
  await check(inspect, { ...ready, configurationVerified: false,
    configurationIssue:'FLOW_CONFIGURATION_MISMATCH',configuration:{resolution:'360p',outputs:4} });
  assert.equal(status.textContent, 'Conectado');
  assert.match(status.className, /is-warn/);
  assert.equal(element('settings-flow-config').textContent, 'Revisar');
  assert.match(element('settings-flow-config-detail').textContent, /360p · ×4/);
  assert.equal(login.hidden, true);
  await check(inspect, { ...ready, configurationVerified: false });
  assert.equal(element('settings-flow-config').textContent, 'Pendientes');
  assert.doesNotMatch(element('settings-flow-dot').className, /is-ok/);
  await check(inspect, {
    sessionStatus: 'expired', cooldownActive: true, cooldown: { reason: 'sesion' },
    expectedEmail: 'ciro@example.com', verifiedEmail: 'old@example.com', characterCiroVerified: true,
  }, { code: 'FLOW_AUTH_REQUIRED', message: 'Vuelve a iniciar sesión.' });
  assert.equal(status.textContent, 'Sesión cerrada');
  assert.match(element('settings-flow-dot').className, /is-error/);
  assert.equal(ciro.textContent, 'Pendiente');
  assert.match(element('settings-flow-email').textContent, /ciro@example\.com/);
  assert.equal(element('settings-flow-pause').hidden, true);
  assert.equal(login.hidden, false);
  assert.equal(login.textContent, 'Iniciar sesión');
  assert.equal(inspect.hidden, true);
  assert.equal(feedback.textContent, 'Vuelve a iniciar sesión.');
  assert.doesNotMatch(status.className + ciro.className, /is-ok/);
  await check(login, { sessionStatus: 'unverified' }, { code: 'FLOW_BROWSER_CLOSED', message: 'Acceso interrumpido.' });
  assert.equal(login.hidden, false);
  assert.equal(inspect.hidden, true);
  await check(login, { sessionStatus: 'wrong_account' }, { code: 'FLOW_WRONG_ACCOUNT', message: 'Cambia de cuenta.' });
  assert.equal(status.textContent, 'Cuenta distinta');
  assert.equal(login.textContent, 'Cambiar cuenta');
  await check(login, { ...ready, liveVerified: false });
  assert.equal(status.textContent, 'Configurado');
  assert.match(feedback.textContent, /verificar la conexión/);
  await check(inspect, { sessionStatus: 'unverified' }, { code: 'FLOW_COMPOSER_MISSING', message: 'Falta el editor.' });
  assert.equal(status.textContent, 'Editor no disponible');
  assert.equal(element('settings-flow-editor').textContent, 'No disponible');
  assert.equal(login.hidden, true);
  assert.equal(inspect.hidden, false);
  assert.equal(feedback.textContent, 'Falta el editor.');
  assert.doesNotMatch(element('settings-flow-meta').textContent, /Inicia sesión/);
  await check(inspect, { sessionStatus: 'unverified' }, { code: 'FLOW_CHARACTER_NOT_BOUND', message: 'Falta Ciro.' });
  assert.equal(ciro.textContent, 'No encontrado');
  assert.equal(login.hidden, true);
  await check(inspect, { ...ready, characterCiroVerified: false });
  assert.doesNotMatch(status.className + ciro.className, /is-ok/);
  await check(inspect, { sessionStatus: 'unverified' }, { code: 'FLOW_CHALLENGE_BLOCKED', message: 'Verificación de Google.' });
  assert.equal(login.hidden, false);
  assert.equal(login.textContent, 'Abrir Chrome');
  await check(login, ready);
  assert.equal(status.textContent, 'Conectado');
  assert.equal(login.hidden, true);
  context.fetch = async () => { throw new Error('Sin conexión'); };
  await inspect.listeners.click();
  assert.doesNotMatch(status.className + ciro.className, /is-ok/);
  assert.equal(feedback.textContent, 'Sin conexión');
});

test('Flow agrega una sesión de pruebas y solo cambia la predeterminada por una acción explícita', async () => {
  const { element, context } = loadUi();
  const control = name => element('settings-flow-' + name);
  const select = id => control('accounts').listeners.change({ target: { value: id } });
  const primary = {
    id: 'primary', email: 'principal@example.org', backup: false,
    flow: { expectedEmail: 'principal@example.org', prepared: true, editorVerified: true, sessionStatus: 'ready',
      characterCiroVerified: true, bindingVerified: true, configurationVerified: true, lastVerifiedAt: new Date().toISOString() },
  };
  const extra = {
    id: 'secondary', email: 'pruebas@example.org', backup: false,
    flow: { expectedEmail: 'pruebas@example.org', sessionStatus: 'uninitialized', profileExists: false },
  };
  const snapshot = (accounts, defaultId = primary.id) => ({
    accountId: extra.id, flowAccounts: { accounts, defaultId }, flow: accounts.find(a => a.id === defaultId).flow,
  });
  context.fixture = snapshot([primary]);
  vm.runInContext('renderSettingsOverview(fixture)', context);
  const requests = [];
  const response = (data, ok = true) => {
    context.fetch = async (url, options) => {
      requests.push([url, options.method, JSON.parse(options.body)]);
      assert.ok(control('add-btn').disabled && control('login-btn').disabled && control('default-btn').disabled);
      return { ok, json: async () => data };
    };
  };
  assert.match(control('accounts').innerHTML, /principal@example.org[\s\S]+Predeterminada/);
  assert.equal(control('actions').hidden, true);
  control('add-form').hidden = true;
  control('add-btn').listeners.click();
  assert.equal(control('add-form').hidden, false);
  control('new-email').value = '  pruebas@example.org ';
  response(snapshot([primary, extra]));
  await control('add-form').listeners.submit({ preventDefault() {} });
  assert.equal(control('new-email').value, '');
  assert.equal(control('add-form').hidden, true);
  assert.equal(control('status').textContent, 'Sin sesión');
  assert.equal(control('email').textContent, extra.email);
  assert.equal(control('test-option').textContent, '--flow-account secondary');
  assert.match(control('dot').className, /is-ok/);
  assert.equal(control('actions').hidden, false);
  assert.equal(control('backup').checked, false);
  assert.match(control('accounts').innerHTML, /value="secondary" checked[\s\S]+Solo pruebas/);
  const connected = { ...primary.flow, expectedEmail: extra.email, liveVerified: true };
  response({ accountId: extra.id, flow: connected });
  await control('login-btn').listeners.click();
  assert.equal(control('status').textContent, 'Conectado');
  assert.equal(control('login-btn').hidden, true);
  await control('inspect-btn').listeners.click();
  select(primary.id);
  assert.equal(control('email').textContent, primary.email);
  assert.equal(control('status').textContent, 'Configurado');
  select(extra.id);
  assert.equal(control('status').textContent, 'Conectado');
  assert.equal(vm.runInContext('state.settingsOverview.flow.expectedEmail', context), primary.email);
  const backup = { ...extra, flow: connected, backup: true };
  response(snapshot([primary, backup]));
  control('backup').checked = true;
  await control('backup').listeners.change();
  assert.match(control('accounts').innerHTML, /Respaldo/);
  response({ ...snapshot([primary, backup], extra.id), paths: { flowProfileDir: '/pruebas' }, pathStatus: { flowProfileDir: 'ready' } });
  await control('default-btn').listeners.click();
  assert.equal(control('actions').hidden, true);
  assert.equal(vm.runInContext('state.settingsOverview.flow.expectedEmail', context), extra.email);
  assert.equal(vm.runInContext('state.settingsOverview.paths.flowProfileDir', context), '/pruebas');
  select(primary.id);
  assert.equal(control('backup').checked, false);
  assert.deepEqual(requests, [
    ['/api/fabrica/flow/accounts', 'POST', { email: extra.email, backup: false }],
    ['/api/fabrica/flow/login', 'POST', { accountId: extra.id }],
    ['/api/fabrica/flow/inspect', 'POST', { accountId: extra.id, verifyLive: true }],
    ['/api/fabrica/flow/accounts', 'PATCH', { id: extra.id, backup: true }],
    ['/api/fabrica/flow/accounts', 'PATCH', { id: extra.id, makeDefault: true }],
  ]);
});

test('Flow muestra cada saldo guardado y su fecha sin sondear y verifica solo la cuenta elegida', async () => {
  const { element, context } = loadUi();
  const list = element('settings-flow-accounts');
  const requests = [];
  const timers = [];
  context.setTimeout = fn => timers.push(fn);
  const checkedAt = '2026-12-14T10:03:22Z';
  const accounts = [0, 1, 26, null].map((remaining, i) => ({
    id: 'flow' + i, email: 'user' + i + '@example.org', flow: {
      sessionStatus: 'ready', prepared: true, editorVerified: true, characterCiroVerified: true,
      bindingVerified: true, configurationVerified: true, lastVerifiedAt: '2026-12-14T12:09:15Z',
      creditBalance: remaining === null ? null : { remaining, checkedAt },
    },
  }));
  context.fixture = { flow: accounts[0].flow, flowAccounts: { accounts, defaultId: accounts[0].id } };
  const inspect = () => element('settings-flow-inspect-btn').listeners.click();
  const newer = '2026-12-14T12:30:00Z';
  context.fetch = async (url, options) => {
    requests.push([url, JSON.parse(options.body)]);
    return { ok: true, json: async () => ({
      accountId: 'flow2', flow: { ...accounts[2].flow, liveVerified: true, creditBalance: { remaining: 14, checkedAt: newer } },
    }) };
  };
  vm.runInContext('renderSettingsOverview(fixture)', context);
  const rows = () => list.innerHTML.split('</label>');
  assert.match(rows()[0], />0 créditos</);
  assert.match(rows()[1], />1 crédito</);
  assert.match(rows()[2], />26 créditos</);
  assert.match(rows()[2], /datetime="2026-12-14T10:03:22Z"[^>]*>.*2026.*\d{2}:\d{2}/);
  assert.match(rows()[3], /Saldo sin registrar/);
  list.listeners.change({ target: { value: 'flow2' } });
  assert.equal(requests.length, 0);
  assert.equal(timers.length, 0);
  await inspect();
  assert.deepEqual(requests, [['/api/fabrica/flow/inspect', { accountId: 'flow2', verifyLive: true }]]);
  assert.match(rows()[2], />14 créditos</);
  assert.ok(rows()[2].includes(newer));
  assert.ok(rows()[0].includes(checkedAt));
  assert.equal(element('settings-flow-feedback').hidden, true);
  await inspect();
  assert.match(element('settings-flow-feedback').textContent, /No se pudo actualizar el saldo/);
  context.fetch = async () => { throw new Error('Sin conexión'); };
  await inspect();
  assert.match(rows()[2], />14 créditos</);
  assert.ok(rows()[2].includes(newer));
  assert.match(rows()[0], />0 créditos</);
  assert.equal(timers.length, 0);
});

test('Flow permite quitar una cuenta sin configurar con confirmación, sin cambiar la predeterminada', async () => {
  const { element, context } = loadUi();
  const control = name => element('settings-flow-' + name);
  const select = id => control('accounts').listeners.change({ target: { value: id } });
  const dialog = element('confirm-delete-dialog');
  const confirm = element('accept-confirm-delete-btn');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.listeners.close(); };
  const accounts = ['primary', 'default', 'unused'].map(id => ({
    id, email: id + '@example.org', backup: false, flow: { expectedEmail: id + '@example.org', sessionStatus: 'uninitialized' },
  }));
  context.fixture = { flow: accounts[1].flow, flowAccounts: { accounts, defaultId: 'default' } };
  vm.runInContext('renderSettingsOverview(fixture)', context);
  const remove = control('remove-btn');
  assert.equal(remove.hidden, true);
  select('primary');
  assert.equal(remove.hidden, true);
  select('unused');
  assert.equal(remove.hidden, false);
  remove.listeners.click();
  assert.equal(dialog.open, true);
  assert.match(element('confirm-delete-message').textContent, /unused@example.org/);
  assert.equal(confirm.textContent, 'Quitar cuenta');
  element('cancel-confirm-delete-btn').listeners.click();
  assert.equal(dialog.open, false);
  assert.equal(vm.runInContext('state.pendingDeleteAction', context), null);
  assert.match(control('accounts').innerHTML, /unused@example.org/);

  const requests = [];
  context.fetch = async (url, options) => {
    requests.push([url, options.method, JSON.parse(options.body)]);
    assert.equal(remove.disabled, true);
    if (requests.length === 1) return { ok: false, json: async () => ({ error: { message: 'Perfil ocupado' } }) };
    return { ok: true, json: async () => ({
      accountId: 'default', removedAccountId: 'unused', flow: accounts[1].flow,
      flowAccounts: { accounts: accounts.slice(0, 2), defaultId: 'default' },
    }) };
  };
  remove.listeners.click();
  await confirm.listeners.click();
  assert.equal(control('feedback').textContent, 'Perfil ocupado');
  assert.equal(control('email').textContent, 'unused@example.org');
  assert.equal(remove.disabled, false);
  remove.listeners.click();
  await confirm.listeners.click();
  assert.deepEqual(requests, Array(2).fill(['/api/fabrica/flow/accounts', 'DELETE', { id: 'unused' }]));
  assert.equal(control('email').textContent, 'default@example.org');
  assert.doesNotMatch(control('accounts').innerHTML, /unused@example.org/);
  assert.equal(remove.hidden, true);
  vm.runInContext('openConfirmDeleteDialog({title:"Proyecto"})', context);
  assert.equal(confirm.textContent, 'Sí, eliminar definitivamente');
});

test('Flow aísla fallos por cuenta, conserva la selección y revierte cambios rechazados', async () => {
  const { element, context } = loadUi();
  const control = name => element('settings-flow-' + name);
  const select = id => control('accounts').listeners.change({ target: { value: id } });
  const accounts = ['primary', 'other', 'alternate'].map(id => ({
    id, email: id + '@test.org', backup: id === 'other',
    flow: { expectedEmail: id + '@test.org', sessionStatus: 'ready', lastVerifiedAt: new Date().toISOString(),
      prepared: true, editorVerified: true, characterCiroVerified: true, bindingVerified: true, configurationVerified: true },
  }));
  context.fixture = { flowAccounts: { accounts, defaultId: 'primary' }, flow: accounts[0].flow };
  const refresh = () => vm.runInContext('renderSettingsOverview(fixture)', context);
  refresh();
  select('other');
  assert.equal(control('backup').checked, true);
  context.fetch = async () => ({ ok: false, json: async () => ({ error: { message: 'No se pudo guardar' } }) });
  control('backup').checked = false;
  await control('backup').listeners.change();
  assert.equal(control('backup').checked, true);
  assert.match(control('feedback').textContent, /No se pudo guardar/);
  assert.equal(control('default-btn').disabled, false);
  refresh();
  assert.equal(control('email').textContent, accounts[1].email);
  context.fetch = async () => ({ ok: true, json: async () => ({ accountId: 'primary', flow: accounts[0].flow }) });
  await control('inspect-btn').listeners.click();
  assert.equal(control('email').textContent, accounts[1].email);
  assert.doesNotMatch(control('status').className, /is-ok/);
  select('primary');
  assert.match(control('status').className, /is-ok/);
  assert.equal(control('email').textContent, accounts[0].email);
  select('alternate');
  context.fetch = async () => ({ ok: false, json: async () => ({
    accountId: 'alternate', error: { code: 'FLOW_AUTH_REQUIRED', message: 'Sesión vencida.' },
    flow: { expectedEmail: accounts[2].email, sessionStatus: 'expired' },
  }) });
  await control('inspect-btn').listeners.click();
  assert.equal(control('login-btn').hidden, false);
  assert.equal(control('status').textContent, 'Sesión cerrada');
  assert.equal(vm.runInContext('state.settingsOverview.flow.expectedEmail', context), accounts[0].email);
  context.fixture = { flow: { error: 'No se pudo leer la configuración de cuentas de Flow.' } };
  refresh();
  assert.equal(control('manager').hidden, true);
  assert.equal(control('add-btn').hidden, true);
  assert.equal(control('inspect-btn').hidden, true);
  assert.equal(control('login-btn').hidden, true);
  assert.equal(control('meta').textContent, context.fixture.flow.error);
});

test('La lista de Ciro separa tomas, sustituciones, recuperaciones y cambios de recorte', () => {
  const { element, context } = loadUi();
  const target = element('presenter-schedule');
  context.overview = { presenterAppearances: [
    {role:'hook',mode:'full',startMs:0,endMs:4300,status:'ready'},
    {role:'inset',mode:'circle',requestedMode:'bust',startMs:21000,endMs:28000,status:'recovered'},
    {role:'closing',mode:'full',startMs:115000,endMs:120000,status:'substituted',reason:'FLOW_UNUSUAL_ACTIVITY'},
  ] };
  vm.runInContext('renderPresenterSchedule(overview, [])',context);
  assert.equal(target.hidden,false);
  assert.match(target.innerHTML,/0:04.3/);
  assert.match(target.innerHTML,/Apertura/);
  assert.match(target.innerHTML,/Círculo.*sin recorte/);
  assert.match(target.innerHTML,/Recuperada/);
  assert.match(target.innerHTML,/Imágenes alternativas · Actividad inusual/);
  assert.match(target.innerHTML,/Sustituida/);
  assert.equal(vm.runInContext('presenterProgress(overview).finished',context),true);
  vm.runInContext('renderPresenterSchedule(null, [])',context);
  assert.equal(target.hidden,true);
});

test('Flow separa el acceso de las pausas y nunca marca en verde una configuración incompleta', () => {
  const { element, context } = loadUi();
  const show = (overrides) => {
    context.flow = {
      prepared: true, sessionStatus: 'ready', editorVerified: true, characterCiroVerified: true,
      lastVerifiedAt: '2026-12-13T18:00:00Z', ...overrides,
    };
    vm.runInContext('renderSettingsOverview({flow})', context);
  };
  const status = element('settings-flow-status');
  const login = element('settings-flow-login-btn');
  const inspect = element('settings-flow-inspect-btn');
  show({ cooldownActive: true, cooldown: { reason: 'frenada', until: '2026-12-13T18:30:00Z' } });
  assert.equal(status.textContent, 'Configurado');
  assert.equal(element('settings-flow-pause').hidden, false);
  assert.match(element('settings-flow-cooldown').textContent, /Límite de frecuencia · Pausa local/);
  for (const [reason, label] of [['cuota', 'Cuota agotada'], ['creditos', 'Créditos insuficientes'],
    ['servicio', 'Servicio temporalmente no disponible']]) {
    show({ cooldownActive: true, cooldown: { reason, source: 'provider', until: '2026-12-13T18:30:00Z' },
      bindingVerified: true, configurationVerified: true });
    assert.ok(element('settings-flow-cooldown').textContent.startsWith(label + ' · Plazo indicado por Google hasta el '));
    assert.match(status.className, /is-warn/);
    assert.equal(element('settings-flow-account').textContent, 'Verificada');
    assert.equal(login.hidden, true);
  }
  show({ cooldownActive: false, bindingVerified: true, configurationVerified: true });
  assert.equal(element('settings-flow-pause').hidden, true);
  assert.match(status.className, /is-ok/);
  for (const change of [{ editorVerified: false }, { lastVerifiedAt: null }, { prepared: false }]) {
    show(change);
    assert.doesNotMatch(status.className, /is-ok/);
    assert.equal(inspect.hidden, false);
    assert.equal(login.hidden, true);
  }
  show({ profileExists: false });
  assert.equal(status.textContent, 'Sin sesión');
  assert.equal(login.hidden, false);
  assert.equal(inspect.hidden, true);
  show({ chromeAvailable: false });
  assert.equal(status.textContent, 'Chrome no disponible');
  assert.equal(login.hidden, true);
  assert.equal(inspect.hidden, true);
});

test('Al vencer la pausa se actualiza una vez desde los datos locales sin iniciar sesión ni generar', async () => {
  const { element, context } = loadUi();
  const timers = [], requests = [];
  context.setTimeout = callback => timers.push(callback);
  context.flow = { sessionStatus: 'ready', lastVerifiedAt: new Date().toISOString(),
    cooldownActive: true, cooldown: { reason: 'actividad', until: new Date(Date.now() + 60000).toISOString() } };
  context.fetch = async (url, options) => {
    requests.push([url, options?.method || 'GET']);
    return { ok: true, json: async () => ({ flow: { ...context.flow, cooldown: null, cooldownActive: false } }) };
  };
  vm.runInContext('renderSettingsOverview({flow})', context);
  assert.equal(element('settings-flow-pause').hidden, false);
  await timers.shift()();
  assert.equal(timers.length, 0);
  assert.deepEqual(requests, [['/api/fabrica/settings/overview', 'GET']]);
  assert.equal(element('settings-flow-pause').hidden, true);
  assert.equal(element('settings-flow-account').textContent, 'Verificada');
});

test('Una pausa en otra cuenta se actualiza sin cambiar el perfil que se está gestionando', async () => {
  const { element, context } = loadUi();
  let refresh;
  context.setTimeout = callback => { refresh = callback; };
  const snapshot = paused => {
    const active = { id: 'primary', email: 'uno@example.org', backup: false, flow: { expectedEmail: 'uno@example.org' } };
    const other = { id: 'two', email: 'dos@example.org', backup: true, flow: {
      expectedEmail: 'dos@example.org', cooldownActive: paused,
      cooldown: paused ? { reason: 'actividad', until: new Date(Date.now() + 60000).toISOString() } : null,
    } };
    return { flow: active.flow, flowAccounts: { defaultId: active.id, accounts: [active, other] } };
  };
  context.fixture = snapshot(true);
  vm.runInContext('renderSettingsOverview(fixture)', context);
  const list = element('settings-flow-accounts');
  assert.match(list.innerHTML, /Envíos en pausa/);
  assert.equal(element('settings-flow-pause').hidden, true);
  assert.equal(typeof refresh, 'function');
  list.listeners.change({ target: { value: 'two' } });
  assert.match(element('settings-flow-cooldown').textContent, /Actividad inusual/);
  context.fetch = async url => ({ ok: url === '/api/fabrica/settings/overview', json: async () => snapshot(false) });
  await refresh();
  assert.doesNotMatch(list.innerHTML, /Envíos en pausa/);
  assert.equal(element('settings-flow-email').textContent, 'dos@example.org');
  assert.equal(element('settings-flow-pause').hidden, true);
});

test('Stage 1 Voice renders full continuous synchronized script feed, global timecode, and auto-advances scenes continuously', () => {
  const { ui, element, context } = loadUi();
  const multi = {
    ...project(),
    sessionMeta: null,
    blueprint: {
      escenas: [
        { escena: 1, duracion_seg: 6.5, copy: 'Hook inicial del episodio.', emocion_principal: 'normal', tiempos_voz_seg: { fin_voz: 6.27, pausa_final: 0.23 } },
        { escena: 2, duracion_seg: 7.5, copy: 'Segundo bloque con detalle técnico.', emocion_principal: 'alegre', tiempos_voz_seg: { fin_voz: 7.3, pausa_final: 0.2 } },
      ],
    },
    calibration: {
      status: 'ready',
      scenes: [
        { status: 'ready', url: '/history/sc1.wav', calibratedBlock: { bloque: 1, duracion_seg: 6.5, copy_bloque: 'Hook inicial del episodio.', fin_voz_seg: 6.27, pausa_final_seg: 0.23, emocion_principal: 'normal' } },
        { status: 'ready', url: '/history/sc2.wav', calibratedBlock: { bloque: 2, duracion_seg: 7.5, copy_bloque: 'Segundo bloque con detalle técnico.', fin_voz_seg: 7.3, pausa_final_seg: 0.2, emocion_principal: 'alegre' } },
      ],
    },
    sceneWavs: [
      { escena: 1, url: '/history/sc1.wav', duracion_seg: 6.5 },
      { escena: 2, url: '/history/sc2.wav', duracion_seg: 7.5 },
    ],
  };
  context.fixture = multi;
  vm.runInContext(`state.projects = [fixture]; state.activeProjectId = fixture.id; state.activeSection = 'textos';`, context);
  ui.renderPreparationSection(multi);
  ui.renderStudioMonitor(multi, { autoPlay: false });

  // Continuous script feed replaces empty stage area with all blocks + summary stats
  assert.equal(element('voice-continuous-script-panel').hidden, false);
  assert.match(element('voice-continuous-script-list').innerHTML, /Hook inicial del episodio\./);
  assert.match(element('voice-continuous-script-list').innerHTML, /Segundo bloque con detalle técnico\./);
  assert.match(element('voice-ready-summary-text').textContent, /2 bloques · 0:14/);
  assert.match(element('voice-ready-summary-text').textContent, /Cola máx 0\.23s ✓/);
  assert.equal(element('studio-bento-grid').getAttribute('data-has-inspector'), 'false');

  // Continuous playback mode shows global 0:14 timecode across both scenes
  const player = element('tts-output-player');
  player.duration = 6.5;
  player.currentTime = 2.0;
  player.paused = false;
  player.ended = false;
  player.listeners.timeupdate();
  assert.equal(element('timeline-transport-time').textContent, '0:02 / 0:14');
  assert.match(element('voice-play-all-btn').textContent, /⏸ Pausar · 0:02 \/ 0:14/);

  // Auto-advances from scene 1 to scene 2 on ended in continuous mode
  player.ended = true;
  player.listeners.ended();
  assert.equal(vm.runInContext('state.selectedSceneByProject.test', context), 2);
  assert.equal(player.getAttribute('src'), '/history/sc2.wav');

  // Switching to single-scene mode scopes transport time to scene 2 only
  vm.runInContext('state.continuousVoiceMode = false; syncTimelineTransportUi();', context);
  player.duration = 7.5;
  player.currentTime = 1.0;
  player.ended = false;
  player.listeners.timeupdate();
  assert.equal(element('timeline-transport-time').textContent, '0:01 / 0:08');
});

test('flow-int-4-15-v7 and storyPartition UI render 4–15s enteros, sourceBeatIds, Modo: visual · Sin Flow without tail warnings, and saved Flow seconds', () => {
  const { ui, context, element } = loadUi();
  const partProj = {
    ...project(),
    id: 'part_ui',
    name: 'Selective Flow UI',
    scriptText: 'Gancho inicial de cinco segundos. Tramo visual sin Flow. Cierre final en cámara.',
    masterWavFileName: 'tts_voz_ciro_1x_fiel_part.wav',
    jsonFileName: 'bp_part.json',
    jsonUrl: '/history/bp_part.json',
    calibration: {
      status: 'ready',
      calibrationPolicy: { policyVersion: 'flow-int-4-15-v7', packingMode: 'continuous-flow-int-4-15' },
      // Deliberately 4 stale Stage 1 calibration entries vs 3 partitioned blueprint scenes!
      scenes: [1, 2, 3, 4].map((n) => ({ status: 'ready', calibratedBlock: { bloque: n, duracion_seg: 4, pausa_final_seg: 0.9 } })),
    },
    blueprint: {
      storyPartition: {
        version: 'story-flow-partition-2',
        flowSceneCount: 2,
        visualSceneCount: 1,
        visualDurationSec: 22,
      },
      escenas: [
        { escena: 1, copy: 'Gancho inicial de cinco segundos.', duracion_seg: 5, flow_duracion_seg: 6, needsFlow: true, sourceBeatIds: ['B1'], tiempos_voz_seg: { inicio_voz: 0.08, fin_voz: 4.74, pausa_final: 0.26 } },
        { escena: 2, copy: 'Tramo visual sin Flow.', duracion_seg: 22, needsFlow: false, storyMode: 'visual', sourceBeatIds: ['B2', 'B3'], tiempos_voz_seg: { inicio_voz: 0.2, fin_voz: 21.1, pausa_final: 0.9 } },
        { escena: 3, copy: 'Cierre final en cámara.', duracion_seg: 6, flow_duracion_seg: 7, needsFlow: true, sourceBeatIds: ['B4'], tiempos_voz_seg: { inicio_voz: 0.1, fin_voz: 5.78, pausa_final: 0.22 } },
      ],
    },
    sceneWavs: [
      { escena: 1, url: '/history/sp_1.wav', duracion_seg: 5 },
      { escena: 2, url: '/history/sp_2.wav', duracion_seg: 22 },
      { escena: 3, url: '/history/sp_3.wav', duracion_seg: 6 },
    ],
    sessionMeta: {
      takesByScene: {
        '1': [{ takeId: 't1', label: 'Toma 1', syncedVideoUrl: '/history/t1.mp4', origVideoUrl: '/history/o1.mp4', fluidezPct: 98 }],
        '3': [{ takeId: 't3', label: 'Toma 1', syncedVideoUrl: '/history/t3.mp4', origVideoUrl: '/history/o3.mp4', fluidezPct: 99 }],
      },
      selectedTakeByScene: { '1': 't1', '3': 't3' },
      finalVideo: null,
    },
    stats: { sceneCount: 3, flowSceneCount: 2, visualSceneCount: 1, syncedSceneCount: 2 },
  };

  context.fixture = partProj;
  vm.runInContext(
    `state.projects = [fixture]; state.activeProjectId = fixture.id; state.activeSection = 'textos';
     state.fabricaStatus[fixture.id] = {
       stages: [{ id: 'voice', status: 'ready' }, { id: 'story', status: 'ready' }, { id: 'flow', status: 'ready' }],
       flow: { status: 'ready', scenes: [
         { scene: 1, duration: 5, flowDurationSec: 6, flowSpec: { durationSec: 6 }, sourceBeatIds: ['B1'], status: 'ready', file: 'projects/part_ui/02-flow/r/s1.mp4' },
         { scene: 3, duration: 6, flowDurationSec: 7, flowSpec: { durationSec: 7 }, sourceBeatIds: ['B4'], status: 'ready', file: 'projects/part_ui/02-flow/r/s3.mp4' },
       ]},
     };`,
    context,
  );

  assert.equal(vm.runInContext('getProjectBlockRangeLabel(fixture)', context), '4–15s enteros');
  ui.renderUnifiedProductionSection(partProj);
  ui.renderFabricaPanels();
  vm.runInContext('updateTopbarAndFlowStepper();', context);

  assert.equal(element('center-scenes-tab-label').textContent, '3 Escenas');
  // Max tail ignores visual scene 2 (0.9s) and reports 0.26s ✓ from Flow scenes!
  assert.match(element('voice-ready-summary-text').textContent, /Cola máx 0\.26s ✓/);
  assert.match(element('voice-continuous-script-list').innerHTML, /Modo: visual · Sin Flow/);
  assert.match(element('retime-ready-counter').textContent, /2\/2 clips Ciro listos · 1 en Cuerpo Visual \(sin Flow\) · -22s Flow/);
  assert.match(element('flow-stage-scenes').innerHTML, /Escena 1 \(B1\) · 5s voz → 6s Flow/);

  // Inspecting visual scene 2 shows Modo: visual · Sin Flow (no false tail warning)
  vm.runInContext('state.selectedSceneByProject.part_ui = 2; renderSceneDetailCard(fixture);', context);
  assert.equal(element('scene-detail-tail-badge').textContent, 'Modo: visual · Sin Flow');
  assert.doesNotMatch(element('preparation-scenes').innerHTML, /queue-item-tail-warn/);

  // Real schema tiempos_voz_seg.pausa_final > 0.50s on a Flow scene surfaces queue-item-tail-warn in preparation-scenes
  vm.runInContext(
    `fixture.blueprint.escenas[2].tiempos_voz_seg = { inicio_voz: 0.08, fin_voz: 5.15, pausa_final: 0.85 };
     state.selectedSceneByProject.part_ui = 3;
     ui.renderUnifiedProductionSection(fixture);`,
    context,
  );
  assert.match(element('preparation-scenes').innerHTML, /queue-item-tail-warn[^>]*>· cola 0\.85s/);
  assert.equal(element('scene-detail-tail-badge').textContent, 'Cola 0.85s > 0.50s');
});

test('El inicio sin proyectos permite crear una producción y limpia las tarjetas antiguas', () => {
  const { context, element } = loadUi();
  element('projects-grid').innerHTML = '<article></article>';
  vm.runInContext('state.projects = []; renderProjectsHome();', context);
  assert.equal(element('home-count-all').textContent, '0');
  assert.equal(element('projects-empty-state').hidden, false);
  assert.equal(element('btn-new-project-empty').hidden, false);
  assert.equal(element('projects-grid').innerHTML, '');
});

test('Configuración usa el predeterminado compartido, excluye borradores y conserva la elección si falla el cambio', async () => {
  const { context, element } = loadUi();
  const select = element('settings-default-style');
  const styles = [
    { id: 'dada', name: 'Dada · Collage Editorial', status: 'approved', hasThumbnail: true },
    { id: 'b', name: 'B', status: 'approved', hasThumbnail: false },
    { id: 'lupa', name: 'Lupa · Ciencia ilustrada', status: 'approved', hasThumbnail: true },
    { id: 'pliegue', name: 'Pliegue', status: 'approved', hasThumbnail: true },
    { id: 'x', name: 'Borrador', status: 'draft' },
  ];
  context.options = { styles, defaultStyle: 'dada' };
  vm.runInContext("state.selectedVisualStyleId = 'b'; renderSettingsOverview({visualStyles: options})", context);
  assert.match(select.innerHTML, /value="dada" checked/);
  assert.match(select.innerHTML, /style-thumbs\/dada\.webp/);
  assert.match(select.innerHTML, /style-thumbs\/lupa\.webp/);
  assert.match(select.innerHTML, /style-thumbs\/pliegue\.webp/);
  assert.match(select.innerHTML, /b\/preview\.mp4/);
  assert.doesNotMatch(select.innerHTML, /Borrador/);
  const requests = [];
  context.fetch = async (url, opts) => {
    requests.push([url, opts.method, JSON.parse(opts.body).styleId]);
    return { ok: true, json: async () => ({ styles, defaultStyle: 'b', activeStyle: 'b', styleSpec: {} }) };
  };
  await select.listeners.change({ target: { value: 'b' } });
  assert.deepEqual(requests, [['/api/fabrica/visual-system/active-style', 'PUT', 'b']]);
  assert.equal(vm.runInContext('state.visualSystemCatalog.defaultStyle', context), 'b');
  context.fetch = async () => ({ ok: false, json: async () => ({ error: { message: 'Estilo no disponible' } }) });
  await select.listeners.change({ target: { value: 'dada' } });
  assert.match(select.innerHTML, /value="b" checked/);
  assert.equal(element('settings-style-group').disabled, false);
  assert.match(element('settings-style-feedback').textContent, /Estilo no disponible/);
});

test('Estilos abre la guía sin muestras y conserva el visor si se añaden recursos', () => {
  const { context, element } = loadUi();
  context.style = {
    styles: [{ id: 'a', name: 'A' }], activeStyle: 'a', defaultStyle: 'a', name: 'A',
    styleSpec: { musicAllowed: true }, guideMarkdown: 'Dirección audiovisual', anchors: [], previews: [],
  };
  const render = () => {
    vm.runInContext('renderVisualSystemCatalog(style)', context);
    return element('style-content').innerHTML;
  };
  const withoutMedia = render();
  assert.match(withoutMedia, /<details open>.*Dirección audiovisual/);
  assert.doesNotMatch(withoutMedia, /<img|<video|<figure/);
  context.style.anchors.push({ imageUrl: '/a.png', file: 'a.png' });
  context.style.previews.push({ videoUrl: '/a.mp4' });
  const withMedia = render();
  assert.match(withMedia, /<video[^>]+src="\/a\.mp4"/);
  assert.match(withMedia, /<img[^>]+src="\/a\.png"/);
});

test('Estilos permite guardar la dirección del episodio y elegir una identidad',()=>{
  const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
  assert.match(html,/id="save-episode-style"/);
  assert.match(html,/id="visual-style-switcher-bar"/);
  assert.doesNotMatch(html,/visual-primitives-grid/);
});
test('Component 5 Studio sidebar telemetry card renders wall-clock time, alert pill, steps details, and trajectory bottlenecks without system-health UI', async () => {
  const { context, element } = loadUi();
  const studioHtml = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  assert.doesNotMatch(studioHtml, /settings-sec-health/, 'Salud del Sistema panel must not exist in index.html');
  assert.doesNotMatch(studioHtml, /ws-stage-health-alert/, 'Salud del Sistema banner must not exist in index.html');

  vm.runInContext(
    `state.fabricaStatus['p_obs'] = {
      telemetry: {
        totalDurationMs: 420000,
        wallClockDurationMs: 1200000,
        agentDurationMs: 780000,
        retryCount: 2,
        failureCount: 1,
        budgetViolationCount: 1,
        issueCount: 3,
        stageTotalsMs: { research: 60000, voice: 40000, story: 50000, flow: 120000, direction: 50000, render: 100000 },
        stageCounts: { render: 3 },
        bottleneck: { stage: 'flow', label: 'Flujo Flow', durationMs: 120000, sharePct: 29 },
        steps: [
          { id: 's1', stage: 'render', stepKey: 'render.preflight', label: 'Preflight', status: 'attention', durationMs: 80000 },
          { id: 's2', stage: 'render', stepKey: 'render.dom-check', label: 'dom-check sc_03', status: 'ok', durationMs: 20000 },
        ],
        trajectoryAudit: {
          ok: false,
          preflightRuns: 2,
          domCheckRuns: 4,
          renderEncodeRuns: 1,
          subagentsCount: 5,
          budgetViolations: [{ code: 'DOM_REPAIR_EXCEEDED', message: '2 repair passes' }],
          topBottlenecks: [
            { role: 'fabrica_creator_tsx', kind: 'creator', stage: 'render', durationMs: 360000, plannerTurns: 14 },
          ],
        },
      },
    };
    renderTelemetryPanel({ id: 'p_obs' });`,
    context,
  );

  assert.match(element('telemetry-total-badge').textContent, /20m 00s/, 'Primary badge must show wall-clock duration (20m 00s)');
  assert.match(element('telemetry-clock-summary').innerHTML, /CLI[\s\S]*7m 00s[\s\S]*Agentes[\s\S]*13m 00s[\s\S]*Reloj real:[\s\S]*20m 00s/);
  assert.equal(element('telemetry-alert-pill').hidden, false, 'Alert pill must be visible outside <details> when issues exist');
  assert.match(element('telemetry-alert-pill').textContent, /3 reintentos[\s\S]*1 exceso/);
  assert.equal(element('telemetry-steps-details').hidden, false, 'Steps details must un-hide when steps exist');
  assert.equal(element('telemetry-trajectory-details').hidden, false, 'Trajectory details must render when trajectoryAudit exists');
  assert.match(element('telemetry-trajectory-body').innerHTML, /fabrica_creator_tsx/);
  assert.match(element('telemetry-trajectory-body').innerHTML, /Preflights: <strong>2\/4<\/strong>/);
  assert.match(element('telemetry-trajectory-body').innerHTML, /dom-check: 4/);
});


test('Workflow telemetry shows phase and agent clocks without adding their overlap or idle time', () => {
  const { context, element } = loadUi();
  vm.runInContext(
    `Date.now = () => 100000;
     state.fabricaStatus['p_clock'] = {
       telemetry: {
         workflow: { runCount: 2, snapshotAtMs: 95000, idleDurationMs: 30000, agentActive: true,
           progress: { active: true, phaseKey: 'review' } },
         activeOp: { stage:'review', label:'Revisión audiovisual', startedAtMs: 80000 },
         stageTotalsMs: { direction:30000, animaticReview:10000, production:10000, review:15000 },
         wallClockDurationMs: 95000, agentDurationMs: 45000,
         retryCount:1, failureCount:1, issueCount:1,
       },
     };
     renderTelemetryPanel({id:'p_clock'});`,
    context,
  );
  assert.match(element('telemetry-total-badge').textContent, /1m 40s/);
  assert.match(element('telemetry-clock-summary').textContent, /Trabajo activo 1m 10s .*50s.*Pausas 30s/);
  assert.match(element('telemetry-clock-summary').textContent, /2 ejecuciones · 1 reintento/);
  const rows = element('telemetry-stages-list').innerHTML;
  assert.match(rows, /Dirección y animático · 30s/);
  assert.match(rows, /Revisión del animático · 10s/);
  assert.match(rows, /Acabado · 10s/);
  assert.match(rows, /Revisión final · 20s/);
});

test('Studio muestra el motor real y los consumos plegables sin sumar tareas simultáneas', () => {
  const {context, element} = loadUi();
  context.report = {
    activeMs: 81000, sessions: 1, callsWithoutUsage: 0, unfinishedCalls: 0,
    engine: {requested:'auto', selected:'python', used:'python', compositor:'python'},
    tokens: {totalTokens: 730, cachedInputTokens: 350, uncachedInputTokens: 300, outputTokens: 80},
    models: [{model:'astra', requested:'low', sent:'low'}],
    operationsMs: {generation: 65000, render: 41000},
    stages: {'4. <b>Montaje</b>': {totalTokens:730, instructionBytes:920, wallMs:81000, drawMs:2200, overlayMs:840, encodeMs:9600, mixMs:1800, checkMs:300, baseReused:1}},
  };
  vm.runInContext("state.fabricaStatus.test={workflowMetrics:report}; renderTelemetryPanel({id:'test'})", context);
  const details = element('workflow-metrics');
  const content = element('workflow-metrics-body');
  assert.equal(details.hidden, false);
  assert.equal(details.open, false);
  assert.equal(element('workflow-metrics-engine').textContent, 'Python · low enviado');
  assert.equal(element('workflow-metrics-count').textContent, '730 tokens');
  assert.match(content.innerHTML, /Nivel confirmado<\/dt><dd>Sin confirmar/);
  assert.match(content.innerHTML, /Entrada nueva<\/dt><dd>300/);
  assert.match(content.innerHTML, /Trabajo activo<\/dt><dd>1m 21s/);
  assert.match(content.innerHTML, /Dibujo<\/dt><dd>2.2s/);
  assert.match(content.innerHTML, /Capas<\/dt><dd>840 ms/);
  assert.match(content.innerHTML, /&lt;b&gt;Montaje&lt;\/b&gt;.*920 B de instrucciones/);
  details.open = true;
  context.report.callsWithoutUsage = 1;
  context.report.models[0].confirmed = 'low';
  vm.runInContext("renderTelemetryPanel({id:'test'})", context);
  assert.equal(details.open, true);
  assert.equal(element('workflow-metrics-count').textContent, '730 tokens parciales');
  assert.equal(element('workflow-metrics-engine').textContent, 'Python · low');
  vm.runInContext("renderTelemetryPanel({id:'earlier'})", context);
  assert.equal(details.hidden, true);
  assert.equal(details.open, false);
  assert.equal(content.innerHTML, '');
});

test('Sistema guarda el razonamiento y restaura el valor anterior si falla el cambio', async () => {
  const {context, element} = loadUi();
  vm.runInContext("renderSettingsOverview({reasoningEffort:'low'})", context);
  const select = element('settings-reasoning');
  assert.equal(select.value, 'low');
  context.fetch = async (url, options) => {
    assert.equal(url, '/api/fabrica/settings/reasoning');
    assert.equal(options.method, 'PUT');
    assert.equal(JSON.parse(options.body).effort, 'high');
    return {ok:true, json:async () => ({effort:'high'})};
  };
  select.value = 'high';
  await vm.runInContext('saveReasoningEffort()', context);
  assert.equal(select.value, 'high');
  context.fetch = async () => ({ok:false, json:async () => ({})});
  select.value = 'max';
  await vm.runInContext('saveReasoningEffort()', context);
  assert.equal(select.value, 'high');
  assert.equal(select.disabled, false);
  assert.match(element('settings-reasoning-feedback').textContent, /No se pudo/);
});
