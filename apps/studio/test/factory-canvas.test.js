const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CANVAS_DIR = path.join(__dirname, '..', 'public', 'factory-canvas');

async function loadCanvasModule(name) {
  return import(pathToFileURL(path.join(CANVAS_DIR, name)).href);
}

test('factory-canvas: las ocho oficinas rodean Video y sus equipos llegan a sus puestos', async () => {
  const { ASSEMBLY_DOCK, CAMPUS_OUTLINE, OFFICES_CATALOG, PLAZA_REST_POINTS, TIMELINE_TRACKS, MATERIAL_SPECS, getDockPortForOffice } = await loadCanvasModule('catalog.js');
  const { getAssemblySiteBounds, getOfficeArtworkTransform, getOfficeEntrance, getOfficeFootprint, officeArtworkPoint, plazaWalkToOffice, pointInOfficeWorld, worldToIso } = await loadCanvasModule('iso-math.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { PLAZA_LANDMARKS } = await loadCanvasModule('plaza-landmarks.js');

  assert.equal(OFFICES_CATALOG.length, 8);
  const montage = OFFICES_CATALOG.find(office => office.id === 'montage_edit');
  assert.ok(OFFICES_CATALOG.every(office => office.gw === montage.gw && office.gh === montage.gh));
  assert.equal(TIMELINE_TRACKS.length, 5);
  assert.equal(Object.keys(MATERIAL_SPECS).length, 8);
  assert.equal(new Set(OFFICES_CATALOG.map(office => office.materialType)).size, 8);
  const centers = OFFICES_CATALOG.map(office => ({ office, ...worldToIso(office.cx, office.cy) }));
  const videoCenter = ASSEMBLY_DOCK.x + ASSEMBLY_DOCK.width / 2;
  const left = centers.filter(point => point.x < videoCenter);
  const right = centers.filter(point => point.x > videoCenter);
  assert.deepEqual(left.map(({ office }) => office.order), [1, 2, 3, 4]);
  assert.deepEqual(right.map(({ office }) => office.order), [5, 6, 7, 8]);
  assert.ok(left[0].x > left[1].x && left[3].x > left[2].x);
  for (const [index, point] of left.entries()) {
    assert.ok(Math.abs(point.y - right[index].y) < 1e-8);
    assert.ok(Math.abs(point.x + right[index].x - 2 * videoCenter) < 1e-8);
    if (index) assert.ok(point.y - left[index - 1].y >= 225);
  }
  for (const [side, row] of [['left', left], ['right', right]]) {
    const ports = row.map(({ office }) => getDockPortForOffice(office.id));
    assert.ok(ports.every(port => port.edge === side));
    assert.ok(ports.every((port, index) => !index || port.position > ports[index - 1].position));
  }
  assert.ok(ASSEMBLY_DOCK.y < left[0].y);
  assert.ok(ASSEMBLY_DOCK.y + ASSEMBLY_DOCK.width * 16 / 9 > left[1].y);

  const withinPlaza = ({ x, y }) => {
    let crossings = 0;
    for (const [index, [ax, ay]] of CAMPUS_OUTLINE.entries()) {
      const [bx, by] = CAMPUS_OUTLINE[(index + 1) % CAMPUS_OUTLINE.length];
      if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) crossings++;
    }
    return crossings % 2 === 1;
  };

  const clearanceFromEdge = ({ x, y }) => Math.min(...CAMPUS_OUTLINE.map(([ax, ay], index) => {
    const [bx, by] = CAMPUS_OUTLINE[(index + 1) % CAMPUS_OUTLINE.length];
    const dx = bx - ax;
    const dy = by - ay;
    const projection = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
    const along = Math.max(0, Math.min(1, projection));
    return Math.hypot(x - ax - dx * along, y - ay - dy * along);
  }));

  const tower = getAssemblySiteBounds();
  for (const [index, office] of OFFICES_CATALOG.entries()) {
    const [x, y] = PLAZA_REST_POINTS[index];
    const path = plazaWalkToOffice({ x, y }, office);
    const { approach, door, inside } = getOfficeEntrance(office);
    assert.deepEqual(path.slice(-3), [approach, door, inside]);
    const artwork = getOfficeArtworkTransform(office);
    const footing = [[241, 862], [388, 925], [777, 442], [1235, 640], [303, 662], [761, 860]];
    const leftBank = centers[index].x < videoCenter;
    for (const [x, y] of footing) {
      const point = officeArtworkPoint(artwork, x, y);
      const clearanceToTower = leftBank ? tower.x - point.x : point.x - tower.x - tower.width;
      assert.ok(clearanceToTower >= 85, `Oficina demasiado cerca de Video: ${office.id}`);
      assert.ok(withinPlaza(point), `Oficina fuera de la plaza: ${office.id}`);
      assert.ok(clearanceFromEdge(point) >= 50, `Oficina demasiado cerca del borde: ${office.id}`);
    }
    if (office.id === 'montage_edit') {
      const { getMontageDoorway } = await loadCanvasModule('iso-math.js');
      const { y, opening, end } = getMontageDoorway(office);
      assert.ok(approach.gy > y && door.gy === y && inside.gy < y);
      assert.ok(door.gx > opening + .16 && door.gx < end - .16);
    } else {
      const floor = getOfficeFootprint(office);
      assert.equal(door.gy, floor.maxY);
      assert.equal(inside.gx, door.gx);
      assert.ok(approach.gy > door.gy && inside.gy < door.gy);
    }
    assert.ok(office.shortName.length > 0);
    for (let i = 1; i < path.length; i++) {
      const from = path[i - 1];
      const to = path[i];
      for (let step = 1; step < 20; step++) {
        const gx = from.gx + (to.gx - from.gx) * step / 20;
        const gy = from.gy + (to.gy - from.gy) * step / 20;
        const blockers = OFFICES_CATALOG.filter(other => other !== office);
        assert.ok(withinPlaza(worldToIso(gx, gy)), `Ruta fuera de la plaza: ${office.id}`);
        assert.ok(blockers.every(other => !pointInOfficeWorld(gx, gy, other, -0.05)));
      }
    }
  }

  for (const landmark of PLAZA_LANDMARKS) {
    const { x, y, rx, ry } = landmark;
    for (const point of [{ x: x - rx, y }, { x: x + rx, y }, { x, y: y - ry }, { x, y: y + ry }]) {
      assert.ok(withinPlaza(point), `Adorno fuera de la plaza: ${x}, ${y}`);
    }
    for (const [index, office] of OFFICES_CATALOG.entries()) {
      const [restX, restY] = PLAZA_REST_POINTS[index];
      const starts = [
        { x: restX - 17, y: restY },
        { x: restX + 17, y: restY },
        { x: restX, y: restY + 17 },
        { x: 624, y: 628 },
      ];
      for (const start of starts) {
        const path = plazaWalkToOffice(start, office).map(({ gx, gy }) => worldToIso(gx, gy));
        for (let i = 1; i < path.length; i++) {
          const from = path[i - 1];
          const to = path[i];
          for (let step = 0; step <= 32; step++) {
            const dx = (from.x + (to.x - from.x) * step / 32 - x) / (rx + 9);
            const dy = (from.y + (to.y - from.y) * step / 32 - y) / (ry + 9);
            assert.ok(dx * dx + dy * dy > 1, `La ruta de ${office.id} cruza un adorno: ${x}, ${y}`);
          }
        }
      }
    }
  }

  const entities = new FactoryEntitySystem(new OrchestratorEngine());
  const crew = entities.crewFor(OFFICES_CATALOG[7]);
  assert.equal(entities.crewProgress(crew.workers[0]), 0);
  assert.equal(entities.officeDoorOpening(OFFICES_CATALOG[7], true), 0);
  entities.dispatchCrews();
  const first = crew.workers[0];
  entities.update(first.delay + first.entry * first.duration);
  assert.ok(entities.crewProgress(crew.workers[0]) > 0 && entities.crewProgress(crew.workers[0]) < 1);
  assert.equal(entities.officeDoorOpening(OFFICES_CATALOG[7], true), 1);
  assert.equal(entities.officeDoorOpening(OFFICES_CATALOG[7], false), 0);
  assert.equal(entities.crewProgress(crew.workers[0], false), 1);
  entities.update(8);
  assert.equal(entities.crewProgress(crew.workers[0]), 1);
  entities.reset();
  assert.equal(entities.crewProgress(crew.workers[0]), 0);
});

test('factory-canvas: las cuadrillas y los relevos rodean los obstáculos y usan las rampas', async () => {
  const { SUPERVISOR_CORRIDORS } = await loadCanvasModule('catalog.js');
  const { getOfficeEntrance, getOfficeWorktableBounds, isoToWorld, pointInOfficeWorld } = await loadCanvasModule('iso-math.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { sampleRobotRoute } = await loadCanvasModule('robot-route.js');
  const { PLAZA_OBSTACLES } = await loadCanvasModule('plaza-obstacles.js');
  const orchestrator = new OrchestratorEngine();
  const entities = new FactoryEntitySystem(orchestrator);
  const offices = [...orchestrator.offices.values()].map(node => node.spec);

  function inspectRoute(route, indoorAt) {
    const samples = Math.max(20, Math.ceil(route.length / 2));
    for (let i = 0; i <= samples; i++) {
      const progress = i / samples;
      const point = sampleRobotRoute(route, progress);
      const local = isoToWorld(point.x, point.y);
      const ownOffice = indoorAt(progress);
      for (const obstacle of PLAZA_OBSTACLES) {
        const x = (point.x - obstacle.x) / obstacle.rx;
        const y = (point.y - obstacle.y) / obstacle.ry;
        const hit = obstacle.shape === 'ellipse' ? x * x + y * y <= 1 : Math.abs(x) <= 1 && Math.abs(y) <= 1;
        assert.equal(hit, false, `Recorrido sobre ${obstacle.id}`);
      }
      assert.ok(offices.every(office => office === ownOffice || !pointInOfficeWorld(local.gx, local.gy, office, -.04)));
      if (ownOffice) {
        const table = getOfficeWorktableBounds(ownOffice);
        assert.ok(local.gx < table.minX || local.gx > table.maxX || local.gy < table.minY || local.gy > table.maxY,
          `Recorrido sobre el emisor de ${ownOffice.id}`);
      }
    }
  }

  for (const office of offices) {
    const crew = entities.crewFor(office);
    const { approach, door, inside } = getOfficeEntrance(office);
    for (const route of [...crew.workers, crew.supervisor]) {
      assert.equal(route.blocked, false);
      const index = route.waypoints.findIndex(point => Math.hypot(point.gx - door.gx, point.gy - door.gy) < 1e-8);
      assert.ok(index >= 1);
      assert.deepEqual(route.waypoints.slice(index - 1, index + 2), [approach, door, inside]);
      inspectRoute(route, t => t >= route.entry ? office : null);
    }
  }

  for (const { from, to } of SUPERVISOR_CORRIDORS) entities.spawnSupervisorHandoff(from, to);
  assert.equal(entities.supervisorWalks.length, SUPERVISOR_CORRIDORS.length);
  for (const walk of entities.supervisorWalks) {
    const from = orchestrator.offices.get(walk.fromOfficeId).spec;
    const to = orchestrator.offices.get(walk.toOfficeId).spec;
    inspectRoute(walk, t => t <= walk.fromExit ? from : t >= walk.toEntry ? to : null);
    const step = sampleRobotRoute(walk, .25);
    const returning = sampleRobotRoute(walk, .25, true);
    assert.equal(step.x, returning.x);
    assert.equal(step.y, returning.y);
    assert.equal(step.heading.x, -returning.heading.x);
    assert.ok(Math.abs(step.walkDistance + returning.walkDistance - walk.length) < 1e-7);
  }
});

test('factory-canvas: el estado de trabajo enciende la oficina y deja en penumbra las que esperan', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { getOfficeLighting } = await loadCanvasModule('office-module.js');

  const active = getOfficeLighting(OFFICE_STATES.ACTIVE);
  const waiting = getOfficeLighting(OFFICE_STATES.IDLE);
  const ready = getOfficeLighting(OFFICE_STATES.COMPLETED);
  const error = getOfficeLighting(OFFICE_STATES.ERROR);
  assert.equal(active.working, true);
  assert.deepEqual(getOfficeLighting(OFFICE_STATES.FINALIZING), active);
  for (const inactive of [waiting, ready, error]) {
    assert.equal(inactive.working, false);
    assert.ok(inactive.interior < active.interior);
    assert.ok(inactive.trim < active.trim * .5);
    assert.ok(inactive.structure <= active.structure * .8);
  }
  assert.ok(waiting.interior < ready.interior);
  assert.ok(waiting.trim < ready.trim);
});

test('factory-canvas: el detalle de cada oficina aumenta en capas solapadas al acercar la cámara', async () => {
  const { OFFICES_CATALOG } = await loadCanvasModule('catalog.js');
  const { getOfficeDetail } = await loadCanvasModule('office-detail.js');
  for (const office of OFFICES_CATALOG) {
    const referenceScale = 8.14 / (office.gw + office.gh);
    const far = getOfficeDetail(office, .45 * referenceScale);
    const entering = getOfficeDetail(office, .77 * referenceScale);
    const working = getOfficeDetail(office, 1.32 * referenceScale);
    const close = getOfficeDetail(office, 2.4 * referenceScale);
    assert.deepEqual([far.desk, far.equipment, far.activity, far.fine], [0, 0, 0, 0]);
    assert.ok(entering.desk > 0 && entering.desk < 1 && entering.equipment === 0);
    assert.ok(working.desk === 1 && working.equipment === 1 && working.activity > 0 && working.activity < 1);
    assert.deepEqual([close.desk, close.equipment, close.activity, close.fine], [1, 1, 1, 1]);
    const moved = getOfficeDetail(office, 1.33 * referenceScale);
    assert.ok(moved.activity >= working.activity && moved.activity - working.activity < .04);
  }
});

test('factory-canvas: OrchestratorEngine soporta DAG paralelo (fan-out / fan-in), 5 estados y registro dinámico', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');

  const orch = new OrchestratorEngine();
  orch.resetProject();

  // No permite activar render_qa si direction y assets_remotion no están completadas
  assert.equal(orch.areDependenciesSatisfied('render_qa'), false);
  assert.equal(orch.activateStage('render_qa'), null);

  // Completar cadena hasta montage_edit y activar bifurcación paralela (direction + assets_remotion)
  orch.completeStage('story_script', { autoActivateDependents: true });
  orch.completeStage('voice_audio', { autoActivateDependents: true });
  orch.completeStage('visual_story', { autoActivateDependents: true });
  orch.completeStage('flow_gen', { autoActivateDependents: true });
  orch.completeStage('montage_edit', { autoActivateDependents: true });

  assert.equal(orch.offices.get('direction').state, OFFICE_STATES.ACTIVE);
  assert.equal(orch.offices.get('assets_remotion').state, OFFICE_STATES.ACTIVE);
  assert.equal(orch.offices.get('render_qa').state, OFFICE_STATES.IDLE);

  // Fan-in: completar solo una de las dos dependencias NO activa render_qa
  orch.completeStage('direction', { autoActivateDependents: true });
  assert.equal(orch.offices.get('render_qa').state, OFFICE_STATES.IDLE);

  // Completar la segunda dependencia SÍ activa render_qa
  orch.completeStage('assets_remotion', { autoActivateDependents: true });
  assert.equal(orch.offices.get('render_qa').state, OFFICE_STATES.ACTIVE);

  // Estados finalizing y error
  orch.updateProgress('render_qa', { progress01: 0.9, finalizing: true });
  assert.equal(orch.offices.get('render_qa').state, OFFICE_STATES.FINALIZING);
  orch.failStage('render_qa', { message: 'Fallo QA de prueba', retryAction: 'render' });
  assert.equal(orch.offices.get('render_qa').state, OFFICE_STATES.ERROR);

  // Extensibilidad modular en caliente
  orch.registerOffice({ id: 'social_publish', name: 'Publicación Social', cx: 30, cy: 10, dependsOn: ['render_qa'] });
  assert.ok(orch.offices.has('social_publish'));
});

test('factory-canvas: LivePipelineAdapter nunca inventa progreso y refleja fielmente estados reales y errores QA', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');

  const orch = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orch);

  // 1. Proyecto completamente vacío
  adapter.ingest({
    project: { id: 'p_empty', name: 'Nuevo borrador', scriptText: '', stats: {} },
    fabricaStatus: { stages: [], telemetry: {} },
  });
  const emptySummary = orch.getSummary();
  assert.equal(emptySummary.overallProgressPct, 0);
  assert.equal(emptySummary.completedOffices, 0);
  assert.equal(orch.previewState.kind, 'empty');
  assert.equal(orch.completedDeliverable, null);

  // 2. Proyecto a mitad de Flow con hallazgo QA bloqueante simulado
  adapter.ingest({
    project: {
      id: 'p_mid',
      name: 'Proyecto en curso',
      scriptText: 'Guion real con varias palabras para probar la fábrica',
      masterWavFileName: 'master.wav',
      stats: { wordCount: 9, sceneCount: 6, syncedSceneCount: 3, durationSec: 42 },
    },
    fabricaStatus: {
      stages: [
        { key: 'voice', status: 'ready' },
        { key: 'story', status: 'ready' },
        { key: 'flow', status: 'active' },
      ],
      telemetry: { activeOp: { stage: 'flow', label: 'Generando escena 4 en Flow' } },
      flow: { scenes: [{ status: 'ready' }, { status: 'ready' }, { status: 'ready' }] },
      episodeOverview: {
        opening:'B',style:'Dada',presenter:true,
        review:'Ajustar contraste',
      },
      render: { status:'failed',message:'Ajustar contraste' },
    },
  });

  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.COMPLETED);
  assert.equal(orch.offices.get('voice_audio').state, OFFICE_STATES.COMPLETED);
  assert.equal(orch.offices.get('visual_story').state, OFFICE_STATES.COMPLETED);
  assert.equal(orch.offices.get('flow_gen').state, OFFICE_STATES.ACTIVE);
  assert.equal(orch.offices.get('render_qa').state, OFFICE_STATES.ERROR);
  assert.equal(orch.offices.get('render_qa').retryAction, 'render');
  assert.equal(orch.completedDeliverable, null, 'Nunca debe mostrar video entregado si finalVideoExists es false');

  // 3. Proyecto completamente renderizado con payload real de servidor (stages[].id + render.url + status 'stale')
  adapter.ingest({
    project: {
      id: 'p_done',
      name: 'Insultar a ChatGPT no sirve',
      scriptText: 'Guion completo de producción',
      masterWavFileName: 'master.wav',
      sessionMeta: { finalVideo: { fileName: 'raw.mp4' } },
      stats: { wordCount: 213, sceneCount: 8, syncedSceneCount: 8, durationSec: 72.79, previewVideoUrl: '/api/audio/raw.mp4' },
    },
    fabricaStatus: {
      stages: [
        { id: 'voice', number: 1, status: 'ready' },
        { id: 'story', number: 2, status: 'ready' },
        { id: 'flow', number: 3, status: 'ready' },
        { id: 'montage', number: 4, status: 'ready' },
        { id: 'production', number: 5, status: 'ready' },
        { id: 'render', number: 6, status: 'ready' },
      ],
      render: {
        status: 'ready',
        url: '/api/fabrica/projects/p_done/file?kind=final',
      },
      episodeOverview: {
        opening:'A',style:'Dada',presenter:true,sequences:[{startMs:0,endMs:72790,intent:'Historia'}],
        assetItems: [{ name: 'a1.png' }, { name: 'a2.png' }],
        sceneFiles: ['MainWorld.tsx'],
        editorialSummary: { durationSec: 72.79, cuts: [{ mode: 'presenter' }], audioSummary: { sfxCount: 12 } },
        stillAudit: { visualAuditStatus: 'clean', checkedFrames: 41, blockingFindingsCount: 0 },
        deliverables: {
          coverAvailable: true,
          coverUrl: '/api/fabrica/projects/p_done/file?kind=cover',
          tiktokMdAvailable: true,
          tiktokMdUrl: '/api/fabrica/projects/p_done/file?kind=tiktok-md',
        },
      },
    },
  });

  const doneSummary = orch.getSummary();
  assert.equal(doneSummary.completedOffices, 8);
  assert.equal(doneSummary.overallProgressPct, 100);
  assert.equal(doneSummary.isCompleted, true);
  assert.equal(orch.completedDeliverable.coverUrl, '/api/fabrica/projects/p_done/file?kind=cover');
  assert.equal(orch.previewState.kind, 'final');

  // Al abrir un proyecto vacío no se heredan imágenes, escenas ni descargas.
  adapter.ingest({ project: { id: 'p_next', stats: {} } });
  assert.equal(orch.previewState.kind, 'empty');
  assert.equal(orch.previewState.videoUrl, null);
  assert.equal(orch.previewState.coverUrl, null);
  assert.equal(orch.completedDeliverable, null);
  assert.deepEqual(orch.projectMeta.scenes, []);
});

test('factory-canvas: el corte creativo se puede reproducir sin anunciar la entrega', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const orch = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orch);
  const project={id:'creative',name:'Episodio',scriptText:'Una historia.',masterWavFileName:'master.wav'};
  const preview={status:'ready',url:'/api/fabrica/projects/creative/file?kind=preview&sha=123',label:'Video terminado'};
  const fabricaStatus={delivery:'creative',preview,render:{status:'pending'},research:{present:true,status:'ready'},
    episodeOverview:{style:'Relieve',hasTimeline:true,presenter:false},
    stages:['voice','production','preview'].map(id=>({id,status:'ready'}))};
  adapter.ingest({project,fabricaStatus});
  assert.equal(orch.previewState.kind,'preview');
  assert.equal(orch.previewState.videoUrl,preview.url);
  assert.equal(orch.previewState.subtitle,preview.label);
  assert.equal(orch.completedDeliverable,null);
  assert.equal(orch.getSummary().erroredOffices,0);
  assert.equal(orch.getSummary().phaseLabel,'Video terminado');
  assert.equal(orch.getSummary().overallProgressPct,100);
  assert.doesNotMatch(orch.offices.get('story_script').statusDetail,/Gate 0/);
  fabricaStatus.preview={status:'stale'};
  adapter.ingest({project,fabricaStatus});
  assert.notEqual(orch.previewState.videoUrl,preview.url);
});

test('factory-canvas: una toma rechazada queda en revisión cuando Flow ya no está trabajando', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const orchestrator = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orchestrator);
  const project = { id: 'flujo-parcial', stats: { sceneCount: 3 }, scriptText: 'Guion' };
  const flow = { scenes: [
    { scene: 1, status: 'ready' },
    { scene: 2, status: 'missing_video', missingReason: 'Rechazado en Google Flow: políticas' },
    { scene: 3, status: 'ready' },
  ] };
  const fabricaStatus = { flow, stages: [{ id: 'flow', status: 'pending' }],
    telemetry: { activeOp: { stage: 'flow', label: 'Revisando tomas' } } };
  adapter.ingest({ project, fabricaStatus });
  assert.equal(orchestrator.offices.get('flow_gen').state, OFFICE_STATES.ACTIVE);
  fabricaStatus.telemetry.activeOp = { stage: 'montage', label: 'Montaje base' };
  adapter.ingest({ project, fabricaStatus });
  assert.equal(orchestrator.offices.get('flow_gen').state, OFFICE_STATES.ERROR);
  assert.match(orchestrator.offices.get('flow_gen').statusDetail, /Escena 2: Rechazado/);
  assert.equal(orchestrator.offices.get('montage_edit').state, OFFICE_STATES.ACTIVE);
});

test('factory-canvas: sincronizar el montaje no reduce las tomas ya registradas por Flow', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const { EVENT_TYPES } = await loadCanvasModule('events.js');
  const orchestrator = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orchestrator);
  const project = { id: 'montaje-real', scriptText: 'Guion', stats: { sceneCount: 3, syncedSceneCount: 0 } };
  const fabricaStatus = {
    stages: [{ id: 'flow', status: 'ready' }],
    flow: { scenes: [1, 2, 3].map(scene => ({ scene, status: 'ready' })) },
    telemetry: { activeOp: { stage: 'montage', label: 'Montaje base' } },
  };
  const emissions = [];
  orchestrator.eventBus.on(EVENT_TYPES.ASSET_CREATED, event => emissions.push(event));
  adapter.ingest({ project, fabricaStatus });
  for (const syncedSceneCount of [1, 2, 3]) {
    project.stats.syncedSceneCount = syncedSceneCount;
    adapter.ingest({ project, fabricaStatus });
    const office = orchestrator.offices.get('flow_gen');
    assert.equal(office.state, OFFICE_STATES.COMPLETED);
    assert.match(office.statusDetail, /^3\/3/);
  }
  assert.deepEqual(emissions, []);
});

test('factory-canvas: un render fallido conserva su error hasta que comienza otro intento', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const orchestrator = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orchestrator);
  const project = { id: 'render-real', scriptText: 'Guion' };
  const fabricaStatus = {
    stages: [{ id: 'render', status: 'failed' }],
    render: { status: 'failed', message: 'El codificador terminó con un error.' },
    episodeOverview: { stillAudit: { visualAuditStatus: 'clean', checkedFrames: 32 } },
    telemetry: { steps: [{ stage: 'render', stepKey: 'render.run', status: 'failed' }] },
  };
  adapter.ingest({ project, fabricaStatus });
  const office = orchestrator.offices.get('render_qa');
  assert.equal(office.state, OFFICE_STATES.ERROR);
  assert.equal(office.statusDetail, fabricaStatus.render.message);
  assert.equal(office.tasks[0].status, 'error');

  fabricaStatus.stages[0].status = 'running';
  fabricaStatus.render.status = 'running';
  fabricaStatus.telemetry.activeOp = { stage: 'render', detail: 'Codificando video en Remotion...' };
  adapter.ingest({ project, fabricaStatus });
  assert.equal(office.state, OFFICE_STATES.ACTIVE);
  assert.equal(office.statusDetail, fabricaStatus.telemetry.activeOp.detail);
  assert.equal(office.progress, 0);

  fabricaStatus.stages[0].status = 'ready';
  fabricaStatus.render = { status: 'ready', url: '/api/fabrica/projects/render-real/file?kind=final' };
  fabricaStatus.telemetry.activeOp = null;
  fabricaStatus.flow = { scenes: [{ scene: 1, status: 'missing_video' }] };
  adapter.ingest({ project, fabricaStatus });
  assert.equal(orchestrator.offices.get('flow_gen').state, OFFICE_STATES.ERROR);
  assert.equal(orchestrator.previewState.kind, 'final');
  assert.equal(orchestrator.getSummary().overallProgressPct, 100);
});

test('factory-canvas: Pipeline Real anima solamente materiales nuevos observados durante una etapa', async () => {
  const { OFFICE_STATES, isOfficeWorking } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { EVENT_TYPES } = await loadCanvasModule('events.js');
  const orchestrator = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orchestrator);
  const entities = new FactoryEntitySystem(orchestrator);
  const counts = [];
  const statesWhenEmitting = [];
  orchestrator.eventBus.on(EVENT_TYPES.ASSET_CREATED, (event) => {
    counts.push(event.payload.count);
    statesWhenEmitting.push(orchestrator.offices.get(event.officeId).state);
  });

  const payload = {
    project: {
      id: 'flow', masterWavFileName: 'master.wav', scriptText: 'Guion de prueba',
      stats: { wordCount: 3, sceneCount: 4, syncedSceneCount: 1 },
    },
    fabricaStatus: {
      stages: [{ key: 'flow', status: 'active' }],
      telemetry: { activeOp: { stage: 'flow', label: 'Generando toma' } },
      flow: { scenes: [{ status: 'ready' }] },
    },
  };

  adapter.ingest(payload);
  assert.deepEqual(counts, [], 'Abrir el proyecto no vuelve a emitir su inventario');
  for (let i = 0; i < 100; i++) entities.update(0.04);
  assert.equal(entities.materials.length, 0, 'Una oficina activa no emite piezas por el solo paso del tiempo');

  payload.project.stats.syncedSceneCount = 2;
  payload.fabricaStatus.flow.scenes.push({ status: 'ready' });
  adapter.ingest(payload);
  adapter.ingest(payload);
  assert.deepEqual(counts, [1], 'Una toma nueva se emite una sola vez');

  payload.project.stats.syncedSceneCount = 4;
  payload.fabricaStatus.flow.scenes.push({ status: 'ready' }, { status: 'ready' });
  payload.fabricaStatus.stages[0].status = 'ready';
  delete payload.fabricaStatus.telemetry.activeOp;
  adapter.ingest(payload);
  adapter.ingest(payload);
  assert.deepEqual(counts, [1, 2], 'La última entrega sale una vez antes de cerrar la oficina');
  assert.ok(statesWhenEmitting.every(isOfficeWorking), 'Cada pieza se publica en un estado de trabajo');
  assert.equal(orchestrator.offices.get('flow_gen').state, OFFICE_STATES.COMPLETED);

  payload.fabricaStatus.stages[0].status = 'active';
  payload.fabricaStatus.telemetry.activeOp = { stage: 'flow', label: 'Regenerando toma' };
  adapter.ingest(payload);
  assert.equal(orchestrator.offices.get('flow_gen').state, OFFICE_STATES.ACTIVE);
  assert.deepEqual(counts, [1, 2], 'Reactivar no reemite el inventario');
});

test('factory-canvas: el montaje provisional y el estado listo por sí solos no desbloquean el video final', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const orchestrator = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orchestrator);
  adapter.ingest({
    project: { id: 'only-montage', stats: { previewVideoUrl: '/api/audio/raw.mp4' } },
    fabricaStatus: { render: { status: 'stale', file: 'output/final.mp4', url: null } },
  });
  assert.equal(orchestrator.previewState.kind, 'montage');
  assert.equal(orchestrator.completedDeliverable, null);
});

test('factory-canvas: los paquetes inalámbricos conservan separación entre emisiones de una oficina', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');

  // Verificar espaciado anti-choque en ráfagas consecutivas sobre el mismo carril
  const orch = new OrchestratorEngine();
  const entities = new FactoryEntitySystem(orch);
  orch.activateStage('story_script');
  const [firstWorker] = entities.crewFor(orch.offices.get('story_script').spec).workers;
  entities.dispatchCrews();
  entities.update(firstWorker.delay + firstWorker.duration);
  entities.spawnMaterialBurst('story_script', { count: 5 });
  entities.update(0.1);
  entities.spawnMaterialBurst('story_script', { count: 4 });
  assert.ok(entities.materials.some(material => material.t < 0));
  for (let i = 0; i < 650 && entities.visibleMaterials().length < 2; i++) entities.update(.04);

  const visible = entities.materials.filter((m) => m.officeId === 'story_script' && m.t >= 0 && m.t <= 1);
  assert.ok(visible.length >= 2, 'Deben existir varios paquetes visibles en tránsito simultáneo');
  for (let i = 0; i < visible.length; i++) {
    for (let j = i + 1; j < visible.length; j++) {
      const dist = Math.hypot(visible[i].x - visible[j].x, visible[i].y - visible[j].y);
      assert.ok(dist >= 28, `Paquetes del mismo carril no deben chocar (distancia=${dist.toFixed(1)}px)`);
    }
  }

  const visibleFlights = entities.visibleMaterials();
  assert.ok(visibleFlights.length > 0 && visibleFlights.length <= 3);
});

test('factory-canvas: el cierre conserva las piezas en cola y una oficina cerrada deja de emitir', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { getOfficeLighting, getOfficePresentation } = await loadCanvasModule('office-module.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  const { AssemblyInputs } = await loadCanvasModule('assembly-inputs.js');
  const orchestrator = new OrchestratorEngine();
  const landed = [];
  const entities = new FactoryEntitySystem(orchestrator, { onMaterialLanded: item => landed.push(item) });
  const renderer = Object.assign(Object.create(FactoryVisualEngine.prototype), {
    orchestrator,
    entities,
    inputs: new AssemblyInputs(),
    _unsubs: [],
  });
  renderer._bindOrchestratorEvents();

  const officeId = 'story_script';
  const office = orchestrator.offices.get(officeId);
  const display = () => getOfficePresentation(office, entities.localDispatchOfficeIds().has(officeId));
  assert.equal(display().state, OFFICE_STATES.IDLE);
  assert.equal(orchestrator.emitAsset(officeId, { count: 2 }), null);
  entities.spawnMaterialBurst(officeId, { count: 2 });
  assert.equal(entities.materials.length, 0);

  orchestrator.activateStage(officeId);
  assert.ok(orchestrator.emitAsset(officeId, { count: 5 }));
  assert.ok(entities.materials.every(material => material.t <= 0), 'Las piezas esperan su turno de salida');
  orchestrator.completeStage(officeId);
  assert.equal(office.state, OFFICE_STATES.COMPLETED);
  assert.equal(display().state, OFFICE_STATES.FINALIZING);
  assert.equal(getOfficeLighting(display().state).working, true);
  assert.equal(orchestrator.emitAsset(officeId, { count: 2 }), null);
  entities.spawnMaterialBurst(officeId, { count: 2 });
  orchestrator.completeVideoRender({ videoUrl: '/final.mp4' });

  assert.equal(entities.materials.length, 5, 'Se conservan las piezas aceptadas por el emisor');
  for (let tick = 0; tick < 850 && entities.hasPendingDeliveries; tick++) {
    if (entities.localDispatchOfficeIds().has(officeId)) assert.equal(display().delivering, true);
    entities.update(.04);
  }
  assert.equal(entities.materials.length, 0);
  assert.equal(getOfficeLighting(display().state).working, false);
  assert.equal(landed.length, 5);
  assert.ok(landed.every(item => item.officeId === officeId));

  orchestrator.resetProject();
  orchestrator.activateStage(officeId);
  orchestrator.emitAsset(officeId, { count: 2 });
  orchestrator.failStage(officeId);
  assert.equal(entities.hasPendingDeliveries, false);
  orchestrator.activateStage(officeId);
  assert.equal(entities.hasPendingDeliveries, false, 'Un reintento no recupera envíos invalidados');
  orchestrator.emitAsset(officeId, { count: 1 });
  for (let tick = 0; tick < 850 && entities.hasPendingDeliveries; tick++) entities.update(.04);
  assert.equal(landed.length, 6);
});

test('factory-canvas: los ocho vuelos despegan del emisor de su oficina y llegan a su ranura', async () => {
  const { DOCK_PORTS, OFFICES_CATALOG } = await loadCanvasModule('catalog.js');
  const { buildWirelessFlight, getAssemblyPanelBounds, getAssemblyChassis, getCampusIsoBounds, getOfficeTransmitter, getOfficeDispatchModule, getOfficeWorktableBounds, isoToWorld, sample2DPolyline, worldToIso } =
    await loadCanvasModule('iso-math.js');
  const frame = getAssemblyPanelBounds();
  const campus = getCampusIsoBounds();
  const chassis = getAssemblyChassis();
  const endpoints = new Set();
  assert.ok(chassis.x < frame.x && chassis.width > frame.width && chassis.height > frame.height);
  assert.equal(frame.width / frame.height, 9 / 16);
  assert.equal(chassis.slots.length, DOCK_PORTS.length);
  for (const edge of ['left', 'right']) {
    const slots = chassis.slots.filter(slot => slot.edge === edge);
    assert.equal(slots.length, 4);
    assert.equal(new Set(slots.map(slot => slot.inletX)).size, 1);
    const screenEdge = edge === 'left' ? frame.x : frame.x + frame.width;
    for (const slot of slots) {
      assert.ok(slot.inletX >= chassis.x && slot.inletX <= chassis.x + chassis.width);
      assert.equal(slot.screenX, screenEdge);
      assert.ok((screenEdge - slot.outletX) * slot.direction > 0);
      assert.equal(slot.y, frame.y + frame.height * slot.position);
    }
  }
  for (const port of DOCK_PORTS) {
    const office = OFFICES_CATALOG.find(item => item.id === port.officeId);
    const flight = buildWirelessFlight(office);
    const { points } = flight;
    const worktop = getOfficeTransmitter(office);
    const bay = getOfficeDispatchModule(office);
    assert.ok(bay);
    assert.deepEqual(worktop, worldToIso(bay.x + bay.w - .05, bay.y + bay.d / 2, bay.height));
    assert.deepEqual({ x: points[0].x, y: points[0].y }, worktop);
    assert.ok(points[1].y < points[0].y && points[1].altitude > points[0].altitude);
    const table = getOfficeWorktableBounds(office);
    const tableRight = worldToIso(table.maxX, table.minY).x;
    const firstClimb = points.find(point => point.altitude > points[0].altitude + 30);
    assert.ok(firstClimb.x > tableRight + 12, `El ascenso debe quedar fuera de la mesa en ${office.id}`);
    for (let index = 0; index <= 1000; index++) {
      const point = sample2DPolyline(points, index / 1000, flight);
      const { gx, gy } = isoToWorld(point.x, point.y + point.altitude);
      assert.ok(gx > table.maxX || gy > table.maxY || gx < table.minX || gy < table.minY,
        `El despegue cruza la mesa en ${office.id}`);
    }
    const target = points.at(-1);
    endpoints.add(JSON.stringify(target));
    assert.equal(port.edge, worktop.x < frame.x ? 'left' : 'right');
    const slot = chassis.slots.find(item => item.officeId === office.id);
    assert.equal(target.x, slot.inletX);
    assert.equal(target.y, slot.y);
    assert.ok(points.slice(0, -1).every(point => (slot.inletX - point.x) * slot.direction > 0),
      `El vuelo de ${office.id} cruza la pantalla antes de llegar`);
    assert.ok(points.slice(-8).every((point, index, approach) =>
      point.y === slot.y && (index === 0 || (point.x - approach[index - 1].x) * slot.direction > 0)));
    for (const point of points) {
      assert.ok(point.x >= campus.minX && point.x <= campus.maxX && point.y >= campus.minY && point.y <= campus.maxY);
    }
  }
  assert.equal(endpoints.size, DOCK_PORTS.length);
});

test('factory-canvas: cada despacho dibuja un grupo y registra una sola recepción', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const orchestrator = new OrchestratorEngine();
  const arrivals = [];
  const entities = new FactoryEntitySystem(orchestrator, { onMaterialLanded: item => arrivals.push(item) });
  orchestrator.activateStage('story_script');
  entities.spawnMaterialBurst('story_script', { count: 1 });
  orchestrator.completeStage('story_script');
  const [item] = entities.materials;
  const advanceTo = target => {
    for (let i = 0; i < 1100 && item.t < target; i++) entities.update(.02);
    assert.ok(item.t >= target);
  };
  let depth = 0;
  const origins = [];
  const canvas = {
    save() { depth++; },
    restore() { depth--; },
    translate(x, y) { if (depth === 1) origins.push([x, y]); },
    rotate() {}, scale() {}, beginPath() {}, arc() {}, fill() {}, fillRect() {}, strokeRect() {},
    moveTo() {}, quadraticCurveTo() {}, lineTo() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
  };
  advanceTo(.01);
  entities.drawFlyingMaterials(canvas, 1, 0);
  assert.equal(origins.length, 1, 'El grupo empieza en la bandeja con la primera miniatura');
  origins.length = 0;
  advanceTo(.215);
  entities.drawFlyingMaterials(canvas, 1, 0);
  assert.ok(origins.some(([x]) => x < item.flight.clearX), 'Todavía hay miniaturas junto al emisor');
  assert.ok(entities.localDispatchOfficeIds().has('story_script'), 'La oficina sigue en despacho hasta que salga la última miniatura');
  origins.length = 0;
  advanceTo(.55);
  entities.drawFlyingMaterials(canvas, 1, 0);
  assert.equal(origins.length, 9);
  assert.equal(new Set(origins.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`)).size, 9);
  assert.ok(origins.every(([x]) => x > item.flight.clearX && x < item.points.at(-1).x));
  assert.equal(entities.localDispatchOfficeIds().has('story_script'), false);
  assert.ok(entities.pendingDeliveryOfficeIds().has('story_script'), 'El vuelo sigue activo después de liberar el emisor');
  advanceTo(1);
  assert.equal(arrivals.length, 1);
});

test('factory-canvas: la cámara acerca la oficina gradualmente y permite interrumpir el recorrido', async () => {
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const renderer = Object.assign(Object.create(FactoryVisualEngine.prototype), {
    orchestrator: new OrchestratorEngine(),
    entities: { clearFollowMaterial() {} },
    camera: { x: 850, y: 540, zoom: .5 },
    viewW: 900, viewH: 580,
    _motionQuery: { matches: false },
  });
  const start = { ...renderer.camera };
  assert.equal(renderer.focusOffice('visual_story'), true);
  assert.deepEqual(renderer.camera, start);
  const target = { ...renderer.targetCamera };
  const offsetX = () => Math.abs(target.x - renderer.camera.x) * renderer.camera.zoom;
  const startOffset = offsetX();

  renderer._advanceCamera(.05);
  assert.ok(offsetX() < startOffset && offsetX() > startOffset * .95);
  assert.ok(renderer.camera.zoom > start.zoom && renderer.camera.zoom < start.zoom * 1.05);
  for (let i = 0; i < 76; i++) {
    const before = offsetX();
    renderer._advanceCamera(1 / 60);
    assert.ok(offsetX() >= 0 && offsetX() <= before);
  }
  assert.deepEqual(renderer.camera, target);

  renderer.focusOffice('visual_story');
  assert.ok(renderer.targetCamera.zoom > target.zoom);
  renderer._advanceCamera(.3);
  const midFlight = { ...renderer.camera };
  renderer.focusOffice('voice_audio');
  assert.deepEqual(renderer.camera, midFlight);
  renderer.zoomBy(1.18);
  assert.equal(renderer._cameraFocusMove, null);
  assert.equal(renderer.targetCamera.x, midFlight.x);
  assert.equal(renderer.targetCamera.zoom, midFlight.zoom * 1.18);

  renderer._motionQuery.matches = true;
  renderer.focusOffice('montage_edit');
  assert.equal(renderer.selectedOfficeId, 'montage_edit');
  assert.deepEqual(renderer.camera, renderer.targetCamera);
});

test('factory-canvas: el archivo de entrega se encuadra con la consola al acercarlo', async () => {
  const { ASSEMBLY_CONSOLE, DELIVERY_VIDEO_FILE } = await loadCanvasModule('catalog.js');
  const { isoToScreen } = await loadCanvasModule('iso-math.js');
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  for (const [viewW, viewH] of [[913, 581], [390, 575]]) {
    const renderer = Object.assign(Object.create(FactoryVisualEngine.prototype), {
      entities: { clearFollowMaterial() {} },
      camera: { x: 850, y: 530, zoom: .48 },
      viewW, viewH,
      _motionQuery: { matches: false },
    });
    renderer.focusDeliveryConsole();
    assert.equal(renderer._cameraPreset, 'delivery');
    assert.ok(renderer._cameraFocusMove);
    assert.equal(renderer.isDeliveryFocused, false);
    for (let i = 0; i < 75; i++) renderer._advanceCamera(1 / 60);
    assert.deepEqual(renderer.camera, renderer.targetCamera);
    assert.equal(renderer.isDeliveryFocused, true);
    assert.ok(renderer.camera.zoom > 1.3);
    const { x, y } = ASSEMBLY_CONSOLE;
    const { offsetX, offsetY, width } = DELIVERY_VIDEO_FILE;
    const file = isoToScreen(x + offsetX, y + offsetY, renderer.camera, viewW, viewH);
    const desk = isoToScreen(x, y, renderer.camera, viewW, viewH);
    assert.ok(file.x > 0 && file.x + width * renderer.camera.zoom < viewW);
    assert.ok(file.y > 0 && desk.y + 50 < viewH);
    renderer.zoomBy(.82);
    assert.equal(renderer.isDeliveryFocused, false);
  }
});

test('factory-canvas: los operadores celebran la entrega y repiten el salto con pausas', async () => {
  const { DELIVERY_CELEBRATION_DURATION } = await loadCanvasModule('catalog.js');
  const { getCheerPose } = await loadCanvasModule('robot-art.js');
  assert.deepEqual(getCheerPose(0), { arms: 0, jump: 0 });
  assert.ok(getCheerPose(.405).jump > 7.9);
  assert.equal(getCheerPose(.78).jump, 0);
  assert.ok(getCheerPose(1.27).jump > 8.6);
  assert.equal(getCheerPose(1.27).arms, 1);
  assert.deepEqual(getCheerPose(DELIVERY_CELEBRATION_DURATION), { arms: 0, jump: 0 });
  assert.ok(getCheerPose(5.51).jump > 7.7);
  assert.equal(getCheerPose(5.51).arms, 1);
  assert.deepEqual(getCheerPose(8), { arms: 0, jump: 0 });
  assert.ok(getCheerPose(10.71).jump > 7.7);
  assert.deepEqual(getCheerPose(13.2), { arms: 0, jump: 0 });
});

test('factory-canvas: el vuelo queda recortado en el plano de la boca de la torre', async () => {
  const { DOCK_PORTS } = await loadCanvasModule('catalog.js');
  const { getAssemblySlot } = await loadCanvasModule('iso-math.js');
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  const { inletX: leftInlet } = getAssemblySlot(DOCK_PORTS.find(port => port.edge === 'left'));
  const { inletX: rightInlet } = getAssemblySlot(DOCK_PORTS.find(port => port.edge === 'right'));
  const calls = [];
  const ctx = {
    save: () => calls.push('save'), restore: () => calls.push('restore'),
    beginPath: () => calls.push('beginPath'), clip: () => calls.push('clip'),
    rect: (...bounds) => calls.push(bounds),
  };
  const renderer = Object.assign(Object.create(FactoryVisualEngine.prototype), {
    camera: { x: (leftInlet + rightInlet) / 2, y: 300, zoom: 2 }, viewW: 800, viewH: 600, _timeSec: 0,
    entities: { drawFlyingMaterials: () => calls.push('packets') },
  });
  renderer._drawWirelessAirspace(ctx, 2, 0);
  const wing = (400 - (rightInlet - leftInlet)) / 2;
  assert.deepEqual(calls, [
    'save', 'beginPath', [leftInlet - wing, 150, wing, 300], [rightInlet, 150, wing, 300],
    'clip', 'packets', 'restore',
  ]);

  calls.length = 0;
  renderer.camera.zoom = 3;
  renderer._drawWirelessAirspace(ctx, 2, 0);
  assert.deepEqual(calls, [], 'El encuadre limitado a la pantalla no dibuja el aire de los costados');
});

test('factory-canvas: cada paquete conserva su dibujo al cruzar la boca de su receptor', async () => {
  const { getDockPortForOffice } = await loadCanvasModule('catalog.js');
  const { getAssemblySlot } = await loadCanvasModule('iso-math.js');
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  const { getTowerReceiverAperture } = await loadCanvasModule('office-blueprints.js');
  const { RECEIVER_CAPTURE_SEC } = await loadCanvasModule('receiver-packet.js');
  const slot = getAssemblySlot(getDockPortForOffice('voice_audio'));
  assert.ok(slot.inletX < slot.outletX && slot.outletX < slot.screenX);
  assert.ok(slot.screenX - slot.inletX <= 40);
  const audio = {
    officeId: slot.officeId, kind: 'audio_wave', color: '#fbbf24', visible: true,
    points: [{ x: slot.inletX, y: slot.y }], x: slot.inletX - 2, y: slot.y, t: .998,
  };
  const clips = [];
  const origins = [];
  let path = [];
  let bars = 0;
  const ctx = {
    globalAlpha: 1,
    save() {}, restore() {}, scale() {}, closePath() {},
    beginPath() { path = []; },
    rect(...bounds) { path.push(bounds); },
    moveTo(...point) { path.push(point); },
    lineTo(...point) { path.push(point); },
    clip() { clips.push(path); },
    translate(...point) { origins.push(point); },
    fillRect() { bars++; }, strokeRect() {},
  };
  const renderer = Object.create(FactoryVisualEngine.prototype);
  const towerState = { slots: new Map(), approaching: new Map([[slot.officeId, 1]]) };
  renderer._drawReceiverCaptures(ctx, [audio], towerState);
  assert.deepEqual(origins, [[slot.inletX - 2, slot.y]]);
  assert.deepEqual(clips[0].slice(1), getTowerReceiverAperture(slot, { approach: 1 }).map(({ x, y }) => [x, y]));
  assert.equal(bars, 14);
  assert.ok(clips[0].slice(1).every(([x]) => x < slot.outletX));

  const transfer = { material: audio, age: 0 };
  towerState.slots.set(slot.officeId, [transfer]);
  renderer._drawReceiverCaptures(ctx, [], towerState);
  assert.deepEqual(origins.at(-1), [slot.inletX, slot.y]);
  assert.equal(bars, 28);
  transfer.age = RECEIVER_CAPTURE_SEC / 2;
  renderer._drawReceiverCaptures(ctx, [], towerState);
  assert.ok(origins.at(-1)[0] > slot.inletX && origins.at(-1)[0] < slot.outletX);
  transfer.age = RECEIVER_CAPTURE_SEC * .99;
  renderer._drawReceiverCaptures(ctx, [], towerState);
  assert.ok(origins.at(-1)[0] < Math.max(...clips.at(-1).slice(1).map(([x]) => x)));
  transfer.age = RECEIVER_CAPTURE_SEC;
  renderer._drawReceiverCaptures(ctx, [], towerState);
  assert.equal(origins.length, 4);
  towerState.slots.set(slot.officeId, [{ material: { ...audio, visible: false }, age: 0 }]);
  renderer._drawReceiverCaptures(ctx, [], towerState);
  assert.equal(origins.length, 4);

  const right = getAssemblySlot(getDockPortForOffice('montage_edit'));
  const video = {
    ...audio, officeId: right.officeId, kind: 'montage_segment',
    points: [{ x: right.inletX, y: right.y }], x: right.inletX + 2, y: right.y,
  };
  towerState.approaching.set(right.officeId, 1);
  renderer._drawReceiverCaptures(ctx, [video], towerState);
  assert.deepEqual(origins.at(-1), [right.inletX + 2, right.y]);
  assert.deepEqual(clips.at(-1)[0], [right.inletX, right.y - 24, 46, 48]);
  const aperture = getTowerReceiverAperture(right, { approach: 1 });
  assert.ok(aperture.every(({ x }) => x > right.outletX && x <= right.inletX));
  towerState.slots.set(right.officeId, [{ material: video, age: RECEIVER_CAPTURE_SEC / 2 }]);
  renderer._drawReceiverCaptures(ctx, [], towerState);
  assert.ok(origins.at(-1)[0] < right.inletX && origins.at(-1)[0] > right.outletX);
});

test('factory-canvas: cada ranura proyecta después de recibir y durante la pausa conserva su estado', async () => {
  const { AssemblyInputs, INPUT_PROJECTION_SEC } = await loadCanvasModule('assembly-inputs.js');
  const signals = [];
  const inputs = new AssemblyInputs(material => signals.push(material));
  const material = { officeId: 'voice_audio', sceneId: '1', color: '#ffe49b', kind: 'audio_wave', seed: 3.4 };
  inputs.receive(material);
  assert.equal(inputs.slots.get('voice_audio').length, 1);
  assert.equal(inputs.hasTransfers, true);
  assert.equal(inputs.slots.get('flow_gen').length, 0);
  inputs.step(INPUT_PROJECTION_SEC - .02);
  assert.deepEqual(signals, []);
  inputs.step(0);
  assert.deepEqual(signals, []);
  inputs.step(.03);
  assert.deepEqual(signals, [material]);
  inputs.step(1);
  assert.deepEqual(signals, [material]);
  assert.deepEqual(inputs.slots.get('voice_audio'), []);
  assert.equal(inputs.hasTransfers, false);
  inputs.receive(material);
  inputs.reset();
  inputs.step(1);
  assert.deepEqual(signals, [material]);
});

test('factory-canvas: el paquete emerge a la misma altura y solo su escena integra las piezas', async () => {
  const { getDockPortForOffice } = await loadCanvasModule('catalog.js');
  const { getAssemblySlot, getAssemblyPanelBounds } = await loadCanvasModule('iso-math.js');
  const { EncodingPreview } = await loadCanvasModule('encoding-preview.js');
  const { AssemblyPanelEngine } = await loadCanvasModule('assembly-panel.js');
  const canvas = { parentElement: {}, getContext: () => null };
  const encoder = new EncodingPreview(canvas, {}, {});
  encoder.setMoment('escena-2', null);
  const panel = Object.assign(Object.create(AssemblyPanelEngine.prototype), {
    _encoder: encoder,
    _reducedMotion: { matches: false },
    navigator: { receiveMaterial() {} },
    previewStage: { inert: false },
    renderLegend() {},
  });
  const audio = { officeId: 'voice_audio', trackId: 'audio', kind: 'audio_wave', sceneId: 'escena-1', seed: 3.4 };
  const video = { officeId: 'flow_gen', trackId: 'video', kind: 'flow_clip', sceneId: 'escena-2', seed: 1.1 };
  panel.handleInputSignal(audio);
  assert.equal(encoder.bursts[0].scoped, false);
  assert.ok(encoder.bursts[0].fragments.every(fragment => !fragment.contour));
  assert.equal(encoder._presenterProgress(encoder.bursts), 0);
  panel.handleInputSignal(video);
  assert.equal(encoder.bursts[1].scoped, true);
  assert.ok(encoder.bursts[1].fragments.some(fragment => fragment.contour));

  const frame = getAssemblyPanelBounds();
  for (const burst of encoder.bursts) {
    const slot = getAssemblySlot(getDockPortForOffice(burst.portId));
    const right = slot.edge === 'right';
    assert.equal(slot.screenX, right ? frame.x + frame.width : frame.x);
    assert.ok(Math.abs(slot.y - (frame.y + frame.height * burst.portY / canvas.height)) < 1e-9);
    assert.ok(burst.fragments.every(({ originX, arcX }) =>
      right ? originX > canvas.width - 20 && arcX < 0 : originX < 20 && arcX > 0));
  }
  const count = encoder.bursts.length;
  panel._reducedMotion.matches = true;
  panel.handleInputSignal({ ...video, officeId: 'story_script', trackId: 'text', kind: 'script_sheet' });
  assert.equal(encoder.bursts.length, count);
});

test('factory-canvas: el pie muestra las estaciones activas, la siguiente y la que requiere revisión', async () => {
  const { AssemblyPanelEngine } = await loadCanvasModule('assembly-panel.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const orchestrator = new OrchestratorEngine();
  const panel = Object.assign(Object.create(AssemblyPanelEngine.prototype), {
    orchestrator,
    phaseLabel: { textContent: '' },
    progressPct: { dataset: {} },
    progressBar: {},
  });

  panel.renderHeader();
  assert.equal(panel.phaseLabel.textContent, 'Siguiente · Investigación');
  orchestrator.activateStage('story_script');
  panel.renderHeader();
  assert.equal(panel.phaseLabel.textContent, 'Investigación');
  orchestrator.completeStage('story_script');
  orchestrator.activateStage('voice_audio');
  orchestrator.activateStage('visual_story', { force: true });
  panel.renderHeader();
  assert.equal(panel.phaseLabel.textContent, 'Voz y Audio + Narrativa');
  orchestrator.failStage('visual_story');
  panel.renderHeader();
  assert.equal(panel.phaseLabel.textContent, 'Revisar · Narrativa');
  assert.equal(panel.phaseLabel.title, 'Revisar · Narrativa');
});

test('factory-canvas: la torre trabaja desde la primera etapa hasta que se entrega el video', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { AssemblyPanelEngine } = await loadCanvasModule('assembly-panel.js');
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  const orchestrator = new OrchestratorEngine();
  const panel = Object.assign(Object.create(AssemblyPanelEngine.prototype), { orchestrator });
  const entities = { hasPendingDeliveries: false };
  const inputs = { hasTransfers: false };
  const renderer = Object.assign(Object.create(FactoryVisualEngine.prototype), {
    orchestrator, inputs, entities, _towerStarted: false, _motionQuery: { matches: false },
    isAssemblyDelivering: () => panel.isDeliveringVideo,
  });
  const working = () => renderer.isTowerWorking([...orchestrator.offices.values()]);

  orchestrator.completeStage('story_script');
  assert.equal(working(), false, 'Un avance histórico cargado no enciende el puesto');
  orchestrator.resetProject();
  assert.equal(working(), false);
  orchestrator.activateStage('story_script');
  assert.equal(working(), true);
  orchestrator.completeStage('story_script');
  assert.equal(working(), true, 'El puesto sigue en marcha entre dos etapas');
  entities.hasPendingDeliveries = true;
  orchestrator.completeVideoRender();
  assert.equal(working(), true);
  entities.hasPendingDeliveries = false;
  inputs.hasTransfers = true;
  assert.equal(working(), true);
  inputs.hasTransfers = false;
  panel._observedRender = true;
  panel._encoder = {};
  assert.equal(working(), true, 'La composición visible sigue en curso');
  panel._encoder = null;
  assert.equal(working(), false);
});

test('factory-canvas: la entrega sin URL termina al cerrar el mosaico, sin cargar un video', async () => {
  const { AssemblyPanelEngine } = await loadCanvasModule('assembly-panel.js');
  const panel = Object.create(AssemblyPanelEngine.prototype);
  let packetsInFlight = true;
  const encoder = {
    bursts: [],
    deliveryTime: null,
    ready: false,
    sync(phase) { this.phase = phase; },
    beginDelivery() { this.deliveryTime ??= 0; },
    step() { return this.ready; },
  };
  Object.assign(panel, {
    _encoder: encoder,
    _observedRender: true,
    _trackPulses: new Map(),
    _reducedMotion: { matches: false },
    previewStage: { inert: false, innerHTML: '', querySelector: () => null },
    navigator: { sync() {} },
    orchestrator: {
      previewState: { kind: 'final', videoUrl: null },
      getSummary: () => ({}),
    },
    hasDeliveryPackets: () => packetsInFlight,
    renderHeader() {},
    renderLegend() {},
  });
  panel.renderPreview();
  assert.equal(encoder.phase, 'settle');
  assert.equal(panel.previewStage.innerHTML, '');

  packetsInFlight = false;
  encoder.bursts.push({ age: .4 });
  panel.step(.1);
  assert.equal(encoder.deliveryTime, null);
  encoder.bursts.length = 0;
  panel.step(.1);
  assert.equal(encoder.deliveryTime, 0);
  assert.equal(panel.previewStage.innerHTML, '');

  encoder.ready = true;
  panel.step(.1);
  assert.match(panel.previewStage.innerHTML, /Video procesado/);
  assert.doesNotMatch(panel.previewStage.innerHTML, /<video/);
});

test('factory-canvas: las capas se acoplan a la escena a la que pertenecen', async () => {
  const { EncodingPreview } = await loadCanvasModule('encoding-preview.js');
  const preview = new EncodingPreview({
    getContext: () => null,
    parentElement: { querySelectorAll: () => [] },
  }, {}, {});

  preview.setMoment('cut:2', null);
  assert.equal(preview.recordSignal({ trackId: 'graphics' }), true);
  assert.equal(preview.receivedTracks.size, 1);
  assert.equal(preview.recordSignal({ sceneId: 'cut:1', trackId: 'graphics' }), true);
  assert.equal(preview.recordSignal({ sceneId: 'cut:1', trackId: 'graphics' }), false);
  assert.equal(preview.sceneTracks.get('cut:2'), undefined);
  assert.ok(preview.sceneTracks.get('cut:1').has('graphics'));

  const storyboard = { sceneId: 'cut:2', officeId: 'visual_story', trackId: 'video' };
  const flow = { ...storyboard, officeId: 'flow_gen' };
  assert.equal(preview.recordSignal(storyboard), true);
  assert.equal(preview.recordSignal(flow), true);
  assert.equal(preview.recordSignal(flow), false);
  assert.deepEqual([...preview.sceneTracks.get('cut:2')], ['visual_story', 'flow_gen']);

  preview.feed({ ...flow, portId: 'flow_gen', color: '#a78bfa', position: .44, kind: 'flow_clip', seed: 4.2, first: true });
  preview.feed({ portId: 'voice_audio', color: '#fbbf24', position: .32, kind: 'audio_wave', seed: 8.4 });
  assert.deepEqual(preview.bursts.map(({ kind, seed, scoped }) => ({ kind, seed, scoped })), [
    { kind: 'flow_clip', seed: 4.2, scoped: true },
    { kind: 'audio_wave', seed: 8.4, scoped: false },
  ]);
  preview.setMoment('cut:3', null);
  assert.deepEqual(preview.bursts.map(({ kind }) => kind), ['audio_wave']);

  preview.sync('sync', 60);
  preview.step(.1, true);
  const earlyBuild = preview.buildLevel;
  assert.ok(earlyBuild > 0 && earlyBuild < .198);
  preview.step(.1, true);
  assert.ok(preview.buildLevel > earlyBuild);
  const animatedPose = preview.poseTime;
  preview.step(.1, false);
  assert.equal(preview.poseTime, animatedPose);
});

test('factory-canvas: navegación de escenas usa los cortes reales y representa tramos cortos en videos largos', async () => {
  const { buildAssemblyScenes, findSceneAt, layerSegments, timecode } = await loadCanvasModule('scene-navigation.js');
  const scenes = buildAssemblyScenes({
    cuts: [{ id: 'cut_a', startSec: 0, endSec: 79.4 }, { id: 'cut_b', startSec: 79.4, endSec: 80.8 },
      { id: 'cut_c', startSec: 212, endSec: 271 }],
    beats: [{ index: 0, title: '01 · Inicio', startSec: 0, endSec: 200 }],
  });
  assert.equal(scenes.length, 3);
  assert.equal(scenes[0].title, 'Inicio');
  assert.equal(findSceneAt(scenes, 79.4).id, 'cut:cut_b');
  assert.equal(findSceneAt(scenes, 100), null);
  assert.equal(findSceneAt(scenes, 271).id, 'cut:cut_c');
  const tiny = layerSegments(scenes, 'video', 271)[1];
  assert.ok(tiny.widthPct < 1);
  assert.equal(tiny.meta.startSec, 79.4);
  assert.equal(timecode(scenes.at(-1).endSec), '4:31');
});

test('factory-canvas: index.html monta el lienzo y conserva el modo script clásico compatible con app.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="factory-canvas-workspace"/);
  assert.match(html, /id="factory-iso-canvas"/);
  assert.match(html, /<figure id="fc-preview-stage"/);
  assert.match(html, /id="fc-layer-legend"/);
  assert.match(html, /id="fc-station-track"/);
  assert.match(html, /class="fc-footer-hud"/);
  assert.match(html, /id="fc-office-actions"/);
  assert.doesNotMatch(html, /id="fc-office-inspector"/);
  assert.doesNotMatch(html, /id="fc-timeline-tracks"/);
  assert.doesNotMatch(html, /class="fc-menu-group fc-menu-project"/);
  const fcCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'factory-canvas', 'factory-canvas.css'), 'utf8');
  assert.doesNotMatch(fcCss, />\s*\.workspace-topbar\s*\{\s*display:\s*none;/);
  assert.match(html, /id="workspace-view-mode-switch"/);
  assert.match(html, /src="\/factory-canvas\/index\.js"/);
  assert.match(html, /href="\/factory-canvas\/factory-canvas\.css"/);
});

test('factory-canvas: Montaje transporta, encaja, inspecciona y devuelve los clips por rutas libres', async () => {
  const { getMontageRoutes, getMontageWork } = await loadCanvasModule('montage-workbench.js');
  const { OFFICES_CATALOG, OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { isoToWorld, getOfficeTransmitter, worldToIso, getMontageObstacles } = await loadCanvasModule('iso-math.js');
  const { sampleRobotRoute } = await loadCanvasModule('robot-route.js');
  const spec = OFFICES_CATALOG.find(office => office.id === 'montage_edit');
  const layout = getMontageRoutes(spec);
  const { routes, dock } = layout;
  for (const route of routes) {
    assert.ok(route.length > 20);
    for (let i = 0; i <= 100; i++) {
      const { x, y } = sampleRobotRoute(route, i / 100);
      const { gx, gy } = isoToWorld(x, y);
      for (const box of getMontageObstacles(layout)) {
        assert.ok(gx < box.x - .16 || gx > box.x + box.w + .16 || gy < box.y - .16 || gy > box.y + box.d + .16);
      }
    }
  }
  const node = { spec, state: OFFICE_STATES.ACTIVE };
  const pose = t => getMontageWork(node, 1, t, true);
  const crewPose = elapsed => getMontageWork(node, 1, elapsed, true, elapsed, true);
  const waiting = getMontageWork({ spec, state: OFFICE_STATES.IDLE }, 1, 2, true, 2, true);
  assert.equal(waiting.operators[0].mood, 'sleep');
  assert.equal(waiting.inspector.mood, 'sleep');
  assert.deepEqual(crewPose(0).operators[0].x, waiting.operators[0].x);
  assert.ok(crewPose(1.25).operators[0].walking);
  for (let t = 0; t <= 3.05; t += .03) {
    const work = crewPose(t);
    const actors = [...work.operators, work.inspector];
    for (const [i, a] of actors.entries()) {
      for (const b of actors.slice(i + 1)) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 12);
      const { gx, gy } = isoToWorld(a.x, a.y);
      for (const box of getMontageObstacles(layout)) {
        assert.ok(gx < box.x - .16 || gx > box.x + box.w + .16 || gy < box.y - .16 || gy > box.y + box.d + .16);
      }
    }
  }
  assert.deepEqual(pose(22), pose(0));
  // Sample two turns, including the seam and all cabinet/hand/deck transfers.
  let previous = pose(0);
  for (let tick = 1; tick <= 2200; tick++) {
    const current = pose(tick / 100);
    for (const [index, clip] of current.clips.entries()) {
      const last = previous.clips[index].point;
      if (clip.spool === 0) continue; // The consumed reel is replaced by an unseen fresh input.
      assert.ok(Math.hypot(clip.point.x - last.x, clip.point.y - last.y) < 2,
        `Salto del carrete ${index + 1} en ${tick / 100} s`);
    }
    previous = current;
  }
  assert.equal(pose(7).inspector.walking, true);
  assert.equal(pose(7).reviewCut, 1);
  for (const [index, t] of [[0, 1.6], [1, 2.4]]) {
    const work = pose(t);
    const actor = work.operators[index];
    assert.ok(actor.walking && actor.carry);
    assert.deepEqual(work.clips[index], {
      owner: index, point: { x: actor.x + actor.direction * 6.4, y: actor.y - 8.8 },
    });
  }
  for (const t of [8.65, 9.25]) {
    assert.ok(pose(t).operators.some(actor => actor.walking));
    assert.ok(pose(t).operators.every(actor => !actor.carry));
    assert.ok(pose(t).clips.every(clip => clip.owner === null));
  }
  assert.equal(pose(5.5).batch.place, 'table');
  assert.equal(pose(7).batch.place, 'hands');
  assert.equal(pose(7).inspector.carry, true);
  assert.equal(pose(8.8).batch.place, 'dock');
  for (const boundary of [6.33, 6.50, 7.65, 8.08]) {
    const before = pose(boundary - .0001).batch.point;
    const after = pose(boundary + .0001).batch.point;
    assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < .5);
  }
  assert.ok(pose(8.8).batch.encoded > .7);
  assert.ok(pose(3.85).clips[1].point.x - pose(3.85).clips[0].point.x >
    pose(5.2).clips[1].point.x - pose(5.2).clips[0].point.x);
  assert.ok(pose(.44).drawers[0] > .9);
  assert.equal(pose(2.2).drawers[0], 0);
  const splice = pose(4.49);
  assert.equal(splice.closed, 1);
  assert.deepEqual(splice.operators[1].handTarget, { ...splice.lever, grip: 1 });
  assert.equal(splice.film, 1);
  const reviewed = pose(5.2);
  assert.deepEqual(reviewed.inspector.handTarget, { ...reviewed.crank, grip: 1 });
  assert.notDeepEqual(pose(5.5).crank, reviewed.crank);
  assert.ok(pose(4.1).inspector.walking);
  assert.ok(pose(5.2).scan > 0);
  assert.equal(pose(5.2).inspector.walking, false);
  for (let t = 0; t < 11; t += .035) {
    const work = pose(t);
    const actors = [...work.operators, work.inspector];
    for (const [i, a] of actors.entries()) {
      for (const b of actors.slice(i + 1)) {
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 12);
      }
    }
  }
  assert.deepEqual(getOfficeTransmitter(spec), worldToIso(dock.x + dock.w - .05, dock.y + dock.d / 2, dock.height));
  assert.equal(getMontageWork(node, 0, 5.2, false).inspector.walking, false);
  const complete = getMontageWork({ spec, state: OFFICE_STATES.COMPLETED }, 1, 5.2, true);
  assert.equal(complete.mood, 'happy');
  assert.equal(complete.scan, null);
});

test('factory-canvas: el despacho prepara cada envío de Montaje y conserva su separación', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const orchestrator = new OrchestratorEngine();
  const entities = new FactoryEntitySystem(orchestrator);
  orchestrator.activateStage('montage_edit', { force: true });
  assert.equal(entities.dispatchPreparation('montage_edit'), 0);
  entities.spawnMaterialBurst('montage_edit', { count: 2 });
  const [first, second] = entities.materials;
  assert.ok(first.t < 0);
  assert.ok((first.t - second.t) / first.speed >= .65);
  assert.ok(entities.dispatchPreparation('montage_edit') < .01);
  assert.equal(first.released, false);
  first.released = true;
  first.t = -first.speed * .2;
  assert.ok(entities.dispatchPreparation('montage_edit') > .5);
  assert.equal(entities.preparingPacket('montage_edit').item, first);
});

test('factory-canvas: los siete pabellones mantienen libres sus rutas de descanso y trabajo', async () => {
  const { OFFICE_ARCHITECTURE, themedFurnitureFootprints, themedRestStations } = await loadCanvasModule('office-layout.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { getOfficeFootprint, getOfficeWorktableBounds, isoToWorld, worldToIso } = await loadCanvasModule('iso-math.js');
  const orchestrator = new OrchestratorEngine();
  const entities = new FactoryEntitySystem(orchestrator);
  assert.equal(Object.keys(OFFICE_ARCHITECTURE).length, 7);
  assert.equal(new Set(Object.values(OFFICE_ARCHITECTURE).map(theme => theme.heights.join(','))).size, 7);
  assert.equal(new Set(Object.values(OFFICE_ARCHITECTURE).map(theme => JSON.stringify(theme.side))).size, 7);
  for (const { spec } of orchestrator.offices.values()) {
    if (!OFFICE_ARCHITECTURE[spec.id]) continue;
    const crew = entities.crewFor(spec);
    assert.ok([...crew.workRoutes, ...crew.taskRoutes].every(route => route.length > 0));
    const arrival = [crew.supervisor, ...crew.workers];
    for (const [index, route] of arrival.entries()) {
      if (index === 0) continue;
      const previous = arrival[index - 1];
      assert.ok(route.delay + route.duration * route.entry >= previous.delay + previous.duration + .15);
    }
    const floor = getOfficeFootprint(spec);
    const table = getOfficeWorktableBounds(spec);
    const rest = themedRestStations(spec).supervisor;
    const supervisor = worldToIso(floor.minX + rest.u * spec.gw, floor.minY + rest.v * spec.gh);
    assert.equal(entities.pavilionCrewPose(crew, 0, 0, true, false).mood, 'sleep');
    for (let tick = 0; tick < 310; tick++) {
      const time = tick * .035;
      const pair = [0, 1].map(i => entities.pavilionCrewPose(crew, i, time, true, tick < 230));
      assert.ok(Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) > 11);
      for (const pos of pair) {
        const { gx, gy } = isoToWorld(pos.x, pos.y);
        assert.ok(Math.hypot(supervisor.x - pos.x, supervisor.y - pos.y) > 11);
        assert.ok(gx < table.minX - .15 || gx > table.maxX + .15 || gy < table.minY - .15 || gy > table.maxY + .15);
        for (const box of themedFurnitureFootprints(spec.id)) {
          const x = gx - floor.minX, y = gy - floor.minY;
          assert.ok(x < box.x - .15 || x > box.x + box.w + .15 || y < box.y - .15 || y > box.y + box.d + .15);
        }
      }
    }
    assert.equal(entities.pavilionCrewPose(crew, 0, 11, true, false).mood, 'sleep');
    assert.equal(entities.pavilionMaterial(crew, 12), null);
    entities.pavilionCrewPose(crew, 0, 20, true, true);
    const materialAt = phase => entities.pavilionMaterial(crew, 21.55 + phase);
    assert.equal(materialAt(.1).place, 'input');
    assert.equal(materialAt(1.2).owner, 0);
    assert.equal(materialAt(2.7).processing, true);
    assert.equal(materialAt(4.2).kind, spec.materialType);
    assert.equal(materialAt(5.6).owner, 1);
    assert.equal(materialAt(7.48).place, 'emitter');
    for (const boundary of [.30, .70, 1.96, 2.36, 3.64, 4.78, 5.24, 6.63, 7.12]) {
      const before = materialAt(boundary - .0001).point;
      const after = materialAt(boundary + .0001).point;
      assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < .5);
    }
  }
});


test('factory-canvas: ninguna de las ocho oficinas despega antes del depósito y la conversión', async () => {
  const { OFFICES_CATALOG } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { getOfficePresentation } = await loadCanvasModule('office-module.js');
  for (const spec of OFFICES_CATALOG) {
    const orchestrator = new OrchestratorEngine();
    const landed = [];
    const entities = new FactoryEntitySystem(orchestrator, { onMaterialLanded: item => landed.push(item) });
    orchestrator.activateStage(spec.id, { force: true });
    // A real confirmed result can arrive before the crew reaches the table.
    entities.spawnMaterialBurst(spec.id, { count: 1 });
    orchestrator.completeStage(spec.id);
    let depositedAt = null;
    let seenConversion = false;
    let launchAt = null;
    let previousOperators = null;
    for (let tick = 1; tick <= 1550 && !landed.length; tick++) {
      entities.update(.025);
      const item = entities.materials[0];
      if (!item) break;
      if (!item.released) {
        assert.equal(entities.dispatchPreparation(spec.id), 0);
        assert.equal(entities.visibleMaterials().length, 0);
        continue;
      }
      depositedAt ??= tick;
      const currentCrew = entities.crewFor(spec);
      const dispatching = entities.localDispatchOfficeIds().has(spec.id);
      const presentation = getOfficePresentation(orchestrator.offices.get(spec.id), dispatching);
      const currentOperators = spec.id === 'montage_edit'
        ? entities.montageVisualWork(presentation, 1, entities.operationTime, true).operators
        : currentCrew.workPoses;
      if (previousOperators) {
        for (let index = 0; index < currentOperators.length; index++) {
          const before = previousOperators[index], after = currentOperators[index];
          assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 3,
            `Salto al cerrar el despacho de ${spec.id}`);
        }
      }
      previousOperators = currentOperators;
      if (entities.dispatchPreparation(spec.id) > 0) {
        seenConversion = true;
        assert.equal(entities.visibleMaterials().length, 0);
      }
      if (entities.visibleMaterials().length) launchAt ??= tick;
      if (dispatching) {
        const crew = entities.crewFor(spec);
        if (spec.id === 'montage_edit') {
          assert.ok(entities.montageElapsed(crew) > 0);
        } else {
          assert.ok(crew.workPoses.every(pose => pose && pose.mood !== 'sleep'));
        }
      }
    }
    assert.ok(depositedAt !== null && seenConversion && launchAt !== null);
    assert.ok((launchAt - depositedAt) * .025 >= .47);
    assert.equal(landed.length, 1);
    if (spec.id !== 'montage_edit') {
      for (let i = 0; i < 90; i++) entities.update(.025);
      assert.ok(entities.crewFor(spec).workPoses.every(pose => pose?.mood === 'sleep'));
    }
  }
});

test('factory-canvas: cada depósito libera una sola tanda y el descanso empieza tras el último despegue', async () => {
  const { OFFICES_CATALOG } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem, DISPATCH_BATCH_SIZE } = await loadCanvasModule('entities.js');
  for (const { id } of OFFICES_CATALOG) {
    const orchestrator = new OrchestratorEngine();
    const entities = new FactoryEntitySystem(orchestrator);
    orchestrator.activateStage(id, { force: true });
    entities.spawnMaterialBurst(id, { count: DISPATCH_BATCH_SIZE + 2 });
    const items = [...entities.materials];
    orchestrator.completeStage(id);
    let sawFirstBatch = false;
    let sawReturnWithFlights = false;
    for (let tick = 0; tick < 2500 && entities.hasPendingDeliveries; tick++) {
      entities.update(.025);
      assert.ok(entities.visibleMaterials().length <= 3, `El carril se saturó en ${id}`);
      const released = items.filter(item => item.released).length;
      if (released === DISPATCH_BATCH_SIZE) sawFirstBatch = true;
      if (entities.localDispatchOfficeIds().has(id)) continue;
      assert.ok(items.every(item => item.released && item.t > 0), `Despacho incompleto en ${id}`);
      sawReturnWithFlights ||= entities.pendingDeliveryOfficeIds().has(id);
    }
    assert.ok(sawFirstBatch, `Faltó el primer depósito en ${id}`);
    assert.ok(sawReturnWithFlights, `El regreso esperó a la llegada en ${id}`);
    assert.ok(items.every(item => item.visible), `Hubo un paquete que salió sin verse en ${id}`);
    assert.equal(new Set(items.slice(0, DISPATCH_BATCH_SIZE).map(item => item.depositCycle)).size, 1);
    assert.ok(items.at(-1).depositCycle > items[0].depositCycle, `Faltó el segundo depósito en ${id}`);
    assert.equal(entities.hasPendingDeliveries, false);
  }
});

function dispatchFromAllOffices(orchestrator, count = 1) {
  orchestrator.resetProject();
  for (const { id } of orchestrator.catalog) {
    assert.ok(orchestrator.activateStage(id));
    assert.ok(orchestrator.emitAsset(id, { count }));
    orchestrator.completeStage(id);
  }
  orchestrator.completeVideoRender();
}

test('factory-canvas: las ocho oficinas despachan sin saltos ni cruces interiores', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { EVENT_TYPES } = await loadCanvasModule('events.js');
  const { getOfficePresentation } = await loadCanvasModule('office-module.js');
  const { getMontageLayout, getMontageObstacles, getOfficeFootprint, getOfficeWorktableBounds, isoToWorld } =
    await loadCanvasModule('iso-math.js');
  const { themedFurnitureFootprints } = await loadCanvasModule('office-layout.js');
  const orchestrator = new OrchestratorEngine();
  const landed = new Map();
  const entities = new FactoryEntitySystem(orchestrator, {
    onMaterialLanded: item => landed.set(item.officeId, (landed.get(item.officeId) ?? 0) + 1),
  });
  orchestrator.eventBus.on(EVENT_TYPES.STATE_RESET, () => entities.reset());
  orchestrator.eventBus.on(EVENT_TYPES.STAGE_ACTIVATED, event => {
    entities.dispatchCrews();
    if (event.payload?.fromOfficeId) entities.spawnSupervisorHandoff(event.payload.fromOfficeId, event.officeId);
  });
  orchestrator.eventBus.on(EVENT_TYPES.ASSET_CREATED, event => entities.spawnMaterialBurst(event.officeId, event.payload));

  dispatchFromAllOffices(orchestrator);
  const footprints = new Map();
  for (const { spec } of orchestrator.offices.values()) {
    if (spec.id === 'montage_edit') {
      footprints.set(spec.id, getMontageObstacles(getMontageLayout(spec)));
      continue;
    }
    const floor = getOfficeFootprint(spec);
    const table = getOfficeWorktableBounds(spec);
    footprints.set(spec.id, [
      { x: table.minX, y: table.minY, w: table.maxX - table.minX, d: table.maxY - table.minY },
      ...themedFurnitureFootprints(spec.id).map(box => ({ ...box, x: box.x + floor.minX, y: box.y + floor.minY })),
    ]);
  }

  const previous = new Map();
  for (let tick = 0; tick < 3200; tick++) {
    entities.update(.025);
    const pending = entities.localDispatchOfficeIds();
    // Al llegar un resultado temprano, el equipo se despierta antes del primer despacho.
    const released = new Set(entities.materials.filter(m => m.released).map(m => m.officeId));
    for (const node of orchestrator.offices.values()) {
      const crew = entities.crewFor(node.spec);
      if (![...crew.workers, crew.supervisor].every(route => entities.crewProgress(route) >= 1)) continue;
      const montage = node.id === 'montage_edit'
        ? entities.montageVisualWork(getOfficePresentation(node, pending.has(node.id)), 1, entities.operationTime, true) : null;
      const poses = montage ? [...montage.operators, montage.inspector] : crew.workPoses;
      for (const [index, pose] of (poses ?? []).entries()) {
        if (!pose) continue;
        const key = node.id + index;
        const before = previous.get(key);
        if (before) assert.ok(Math.hypot(before.x - pose.x, before.y - pose.y) < 5.25, `Salto en ${key}, fotograma ${tick}`);
        previous.set(key, pose);
        if (pending.has(node.id) && released.has(node.id)) assert.notEqual(pose.mood, 'sleep', `${key} duerme durante el despacho`);
        const { gx, gy } = isoToWorld(pose.x, pose.y);
        assert.ok(!footprints.get(node.id).some(box =>
          gx > box.x && gx < box.x + box.w && gy > box.y && gy < box.y + box.d),
        `${key} cruza un mueble, fotograma ${tick}`);
      }
    }
  }
  assert.equal(landed.size, 8);
  assert.equal(entities.hasPendingDeliveries, false);
  assert.ok(orchestrator.completedDeliverable);
});

test('factory-canvas: las ocho oficinas mantienen la luz durante el último despegue', async t => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { FactoryEntitySystem } = await loadCanvasModule('entities.js');
  const { FactoryVisualEngine } = await loadCanvasModule('factory-renderer.js');
  const { AssemblyInputs } = await loadCanvasModule('assembly-inputs.js');
  const { getOfficeLighting, getOfficePresentation } = await loadCanvasModule('office-module.js');

  const orchestrator = new OrchestratorEngine();
  const entities = new FactoryEntitySystem(orchestrator);
  const renderer = Object.assign(Object.create(FactoryVisualEngine.prototype), {
    orchestrator, entities, inputs: new AssemblyInputs(), _unsubs: [],
  });
  renderer._bindOrchestratorEvents();

  // Record the actual drawn miniature centers. Each group draws its tail first.
  const origins = [];
  let depth = 0;
  const canvas = new Proxy({
    save() { depth++; },
    restore() { depth--; },
    translate(x) { if (depth === 1) origins.push(x); },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
  }, { get: (target, key) => target[key] ?? (() => {}) });
  const shipment = Object.create(FactoryEntitySystem.prototype);

  for (const count of [1, 2, 4]) {
    dispatchFromAllOffices(orchestrator, count);
    const departed = new Set();
    const closingFrames = new Map();
    const dimmedInTransit = new Set();
    for (let tick = 0; tick < 6000; tick++) {
      entities.update(1 / 60);
      const local = entities.localDispatchOfficeIds();
      const atTray = new Set();
      const airborne = new Set();
      for (const item of entities.visibleMaterials()) {
        if (!departed.has(item.id)) {
          origins.length = 0;
          shipment.visibleMaterials = () => [item];
          shipment.drawFlyingMaterials(canvas, 1, entities.operationTime);
          if (origins.length === 9 && origins[0] >= item.flight.clearX) departed.add(item.id);
          else if (origins.length && origins[0] < item.flight.clearX) atTray.add(item.officeId);
        }
        if (departed.has(item.id)) airborne.add(item.officeId);
      }

      for (const office of orchestrator.offices.values()) {
        const working = getOfficeLighting(getOfficePresentation(office, local.has(office.id)).state).working;
        if (atTray.has(office.id)) {
          assert.ok(working, `${office.id} se atenúa con miniaturas junto a la bandeja a lote de ${count}, fotograma ${tick}`);
          if (office.state === OFFICE_STATES.COMPLETED) {
            closingFrames.set(office.id, (closingFrames.get(office.id) ?? 0) + 1);
          }
        }
        if (airborne.has(office.id) && !atTray.has(office.id) && !working) dimmedInTransit.add(office.id);
      }
      if (orchestrator.completedDeliverable && !entities.hasPendingDeliveries) break;
    }
    assert.ok(orchestrator.completedDeliverable);
    assert.equal(entities.hasPendingDeliveries, false);
    for (const office of orchestrator.offices.values()) {
      assert.ok(closingFrames.has(office.id), `Faltó observar el último despacho de ${office.id} a lote de ${count}`);
      assert.ok(dimmedInTransit.has(office.id), `Faltó observar el vuelo después del cierre de ${office.id} a lote de ${count}`);
      t.diagnostic(`lote de ${count} ${office.spec.shortName ?? office.id}: ${closingFrames.get(office.id)} fotogramas de salida tras completar la etapa`);
    }
  }
});

test('factory-canvas: las secuencias conservan el reloj real y el estado obsoleto bloquea la entrega',async()=>{
  const {deriveOfficeSnapshots}=await loadCanvasModule('live-adapter.js');
  const result=deriveOfficeSnapshots({project:{id:'short'},fabricaStatus:{
    stages:[{id:'production',status:'ready'}],
    render:{status:'stale',url:'old.mp4'},
    episodeOverview:{animaticUrl:'?kind=animatic',style:'Libre',presenter:false,tracks:4,
      sequences:[{startMs:0,endMs:8530,intent:'Movimiento desde abajo'}]}
  }});
  assert.equal(result.meta.scenes[0].endSec,8.53);
  assert.equal(result.offices.visual_story.detail,'Animático aprobado · Libre');
  assert.equal(result.meta.sfxCount,4);
  assert.equal(result.derived.renderReady,false);
  assert.equal(result.offices.flow_gen.detail,'Sin presentador');
});
test('factory-canvas: oficina story_script refleja investigación activa, borrador y sellado de Etapa 0', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const { OFFICE_STATES, OFFICES_CATALOG } = await loadCanvasModule('catalog.js');
  const firstOffice = OFFICES_CATALOG[0];
  assert.equal(firstOffice.id, 'story_script');
  assert.equal(firstOffice.shortName, 'Investigación');
  assert.equal(firstOffice.bentoStage, 'investigacion');

  const orch = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orch);

  // 1. Etapa 0 drafting sin scriptText promovido aún -> ACTIVE con fuentes
  adapter.ingest({
    project: { id: 'p_s0', name: 'RAG real', scriptText: '' },
    fabricaStatus: {
      stages: [{ id: 'voice', status: 'pending' }],
      research: { present: true, status: 'drafting', pillar: 'dev-automatizacion', sourcesCount: 3, wordCount: 540 },
      telemetry: {},
    },
  });
  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.ACTIVE);
  assert.match(orch.offices.get('story_script').statusDetail, /3 fuentes/);

  // 2. Etapa 0 promovida -> COMPLETED con Tema inédito, conteo de fuentes y previewState.research poblado
  adapter.ingest({
    project: { id: 'p_s0', name: 'RAG real', scriptText: 'Guion sellado de prueba con varias palabras listas.' },
    fabricaStatus: {
      stages: [{ id: 'voice', status: 'pending' }],
      research: {
        present: true,
        status: 'ready',
        title: 'Ladybird Alpha',
        pillar: 'dev-automatizacion',
        thesis: 'Motor independiente desde cero.',
        sourcesCount: 4,
        estimatedDurationSec: 59.7,
        dedupVerdict: 'clear',
        wordCount: 177,
      },
      telemetry: {},
    },
  });
  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.COMPLETED);
  assert.match(orch.offices.get('story_script').statusDetail, /Tema inédito.*4 fuentes/);
  assert.equal(orch.previewState.research?.present, true);
  assert.equal(orch.previewState.research?.sourcesCount, 4);
  assert.equal(orch.previewState.title, 'Ladybird Alpha');
});

test('factory-canvas: LivePipelineAdapter enciende en tiempo real cada oficina según telemetry.activeOp (incluye research y assets) y despacha dossiers al sellar', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { EVENT_TYPES } = await loadCanvasModule('events.js');

  const orch = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orch);
  const emissions = [];
  orch.eventBus.on(EVENT_TYPES.ASSET_CREATED, (evt) => emissions.push(evt));

  // 1. Lease activo en research enciende story_script incluso sin scriptText aún
  adapter.ingest({
    project: { id: 'p_live_anim', name: 'Archivos con IA', scriptText: '' },
    fabricaStatus: {
      stages: [{ id: 'voice', status: 'pending' }],
      telemetry: { activeOp: { mode: 'lease', stage: 'research', label: 'Investigando (Etapa 0)', detail: 'Consultando docs MCP' } },
    },
  });
  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.ACTIVE);
  assert.equal(orch.offices.get('story_script').statusDetail, 'Consultando docs MCP');
  assert.equal(orch.getSummary().phaseLabel, 'Investigación');

  // 2. Al sellar Etapa 0 (activeOp=null + research.ready), story_script emite script_sheet y completa
  adapter.ingest({
    project: { id: 'p_live_anim', name: 'Archivos con IA', scriptText: 'Guion calibrado de prueba para un minuto.' },
    fabricaStatus: {
      stages: [{ id: 'voice', status: 'pending' }],
      research: { present: true, status: 'ready', title: 'Archivos con IA', pillar: 'ia-vida-trabajo', sourcesCount: 3, estimatedDurationSec: 59.8, dedupVerdict: 'clear', wordCount: 173 },
      telemetry: { activeOp: null },
    },
  });
  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.COMPLETED);
  assert.equal(emissions.some((e) => e.officeId === 'story_script'), true, 'Debe emitir dossiers al cerrar Etapa 0 tras observar trabajo activo');

  // 3. Lease activo en assets enciende la oficina RECURSOS (assets_remotion)
  adapter.ingest({
    project: { id: 'p_live_anim', name: 'Archivos con IA', scriptText: 'Guion calibrado de prueba para un minuto.' },
    fabricaStatus: {
      stages: [{ id: 'voice', status: 'ready' }],
      telemetry: { activeOp: { mode: 'lease', stage: 'assets', label: 'Preparando activos', detail: 'Recortando iconos y escenas TSX' } },
    },
  });
  assert.equal(orch.offices.get('assets_remotion').state, OFFICE_STATES.ACTIVE);
  assert.equal(orch.offices.get('assets_remotion').statusDetail, 'Recortando iconos y escenas TSX');
  assert.equal(orch.getSummary().phaseLabel, 'Recursos');
});

test('factory-canvas: getRecommendedNextOfficeId, telemetría real en meta y tarjeta flotante/tooltips preservan invariantes', async () => {
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { getRecommendedNextOfficeId, STATION_ORDER, STATION_STEP_NUMBER } = await loadCanvasModule('plaza-conduits.js');

  assert.equal(STATION_ORDER.length, 8);
  assert.equal(STATION_STEP_NUMBER.story_script, '01');
  assert.equal(STATION_STEP_NUMBER.voice_audio, '02');
  assert.equal(STATION_STEP_NUMBER.render_qa, '08');

  const orch = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orch);

  // 1. Proyecto vacío -> recomienda 01 Investigación sin mutar estado ni inventar progreso
  adapter.ingest({
    project: { id: 'p_hint', name: 'Vacío', scriptText: '', stats: {} },
    fabricaStatus: { stages: [], telemetry: {} },
  });
  assert.equal(getRecommendedNextOfficeId(orch), 'story_script');
  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.IDLE);
  assert.equal(orch.offices.get('story_script').progress, 0);

  // 2. Etapa 0 sellada -> recomienda 02 Voz y Audio y expone wordCount real en projectMeta
  adapter.ingest({
    project: {
      id: 'p_hint',
      name: 'Tus archivos con IA vs manual',
      scriptText: 'Mover archivos uno por uno ya no tiene sentido cuando puedes automatizar carpetas reales.',
      stats: { wordCount: 173 },
    },
    fabricaStatus: {
      stages: [{ id: 'voice', status: 'pending' }],
      research: {
        present: true,
        status: 'ready',
        title: 'Tus archivos con IA vs manual',
        pillar: 'ia-vida-trabajo',
        sourcesCount: 3,
        estimatedDurationSec: 59.8,
        dedupVerdict: 'clear',
        wordCount: 173,
      },
      telemetry: {},
    },
  });
  assert.equal(orch.offices.get('story_script').state, OFFICE_STATES.COMPLETED);
  assert.equal(orch.offices.get('voice_audio').state, OFFICE_STATES.IDLE);
  assert.equal(orch.offices.get('voice_audio').progress, 0);
  assert.equal(getRecommendedNextOfficeId(orch), 'voice_audio');
  assert.equal(orch.projectMeta.wordCount, 173);

  // 3. Con una estación activa o en error no sugiere otra estación
  orch.activateStage('voice_audio', { force: true });
  assert.equal(getRecommendedNextOfficeId(orch), null);

  // 4. Markup del panel de estación acoplable/desacoplable presente en index.html
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(html, /id="fc-office-popover"/);
  assert.match(html, /data-layout="docked"/);
  assert.match(html, /id="fc-office-pop-dock-btn"/);
  assert.match(html, /id="fc-office-pop-bento-btn"/);
  assert.match(html, /id="fc-office-pop-close"/);
});

test('factory-canvas: Generación Flow usa flowRequiredCount (6/6 con 4 visual ahorrados) y completa limpio en episodios 0-Flow (100% Modo: visual)', async () => {
  const { OFFICE_STATES } = await loadCanvasModule('catalog.js');
  const { OrchestratorEngine } = await loadCanvasModule('orchestrator.js');
  const { LivePipelineAdapter } = await loadCanvasModule('live-adapter.js');

  const orch = new OrchestratorEngine();
  const adapter = new LivePipelineAdapter(orch);

  // 1. 10 escenas totales: 6 clips Flow + 4 escenas Modo: visual -> 6/6 COMPLETED (no queda colgado en 6/10)
  adapter.ingest({
    project: {
      id: 'selective-6-of-10',
      scriptText: 'Guion completo',
      masterWavFileName: 'master.wav',
      stats: { sceneCount: 10, flowSceneCount: 6, visualSceneCount: 4, syncedSceneCount: 6 },
    },
    fabricaStatus: {
      stages: [
        { id: 'voice', status: 'ready' },
        { id: 'story', status: 'ready' },
        { id: 'flow', status: 'ready' },
      ],
      flow: {
        status: 'ready',
        scenes: [1, 3, 5, 7, 9, 10].map((scene) => ({ scene, status: 'ready' })),
      },
    },
  });
  const flowOffice = orch.offices.get('flow_gen');
  assert.equal(flowOffice.state, OFFICE_STATES.COMPLETED);
  assert.match(flowOffice.statusDetail, /^6\/6 clips de Ciro validados con wav2vec2 \(4 visual ahorrados\)/);

  // 2. Episodio 0-Flow (100% Modo: visual, 0 clips requeridos en Flow)
  const orchZero = new OrchestratorEngine();
  const adapterZero = new LivePipelineAdapter(orchZero);
  adapterZero.ingest({
    project: {
      id: 'zero-flow-ep',
      scriptText: 'Guion 100% visual',
      masterWavFileName: 'master.wav',
      stats: { sceneCount: 3, flowSceneCount: 0, visualSceneCount: 3, syncedSceneCount: 0 },
    },
    fabricaStatus: {
      stages: [
        { id: 'voice', status: 'ready' },
        { id: 'story', status: 'ready' },
        { id: 'flow', status: 'ready' },
      ],
      flow: { status: 'ready', scenes: [] },
    },
  });
  const zeroFlowOffice = orchZero.offices.get('flow_gen');
  assert.equal(zeroFlowOffice.state, OFFICE_STATES.COMPLETED);
  assert.match(zeroFlowOffice.statusDetail, /0\/0 clips Flow requeridos/);
});
