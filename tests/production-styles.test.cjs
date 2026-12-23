'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { execFileSync } = childProcess;
const styles = require('../packages/core/visual-styles.cjs');
const { fingerprint } = require('../packages/core/style-package.cjs');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('Los estilos nativos conservan su identidad sin cargar ejemplos de episodios', () => {
  const root = path.resolve(__dirname, '../library/editorial/visual-styles');
  const cfg = { editorialVisualStylesDir: root };
  for (const [id, name, musicAllowed] of [
    ['dada', 'Dada · Collage Editorial', false],
    ['obsidian-fable', 'Obsidian · Fábula Vectorial', true],
    ['relieve', 'Relieve · Cine Editorial 3D', true],
    ['lupa', 'Lupa · Ciencia ilustrada', true],
  ]) {
    const pack = styles.readStylePack(id, cfg);
    assert.equal(pack.name, name);
    assert.equal(pack.status, 'approved');
    assert.equal(pack.version, id === 'lupa' ? 2 : 1);
    assert.equal(pack.styleSpec.musicAllowed, musicAllowed);
    assert.ok(pack.styleSpec.identity && pack.styleSpec.motion && pack.styleSpec.sound);
    assert.equal(pack.styleSpec.safeZones, undefined);
    assert.equal(pack.styleSpec.framing, undefined);
    if (pack.styleSpec.references?.motionProfile) {
      const file = path.join(pack.styleDir, pack.styleSpec.references.motionProfile);
      const motion = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.ok(motion.physics);
      for (const key of ['pacing', 'camera', 'composition', 'transitions']) assert.equal(motion[key], undefined);
    }
    assert.equal(pack.styleSpec.previewVideo, undefined);
    assert.equal(pack.previewVideoUrl, null);
    assert.deepEqual(pack.previews, []);
    assert.deepEqual(pack.windows, []);
    assert.deepEqual(pack.anchors, []);
    assert.equal(pack.sha256, fingerprint(pack.styleDir).sha256);
    assert.throws(() => styles.resolveStylePublicFile(id, 'preview.mp4', cfg), { statusCode: 404 });
  }
});

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-style-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cfg = {
    editorialVisualStylesDir: path.join(tmp, 'visual-styles'),
    episodesRoot: path.join(tmp, 'episodes'),
  };
  const episode = path.join(cfg.episodesRoot, 'ad');
  function write(name, data) {
    const dest = path.join(episode, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, typeof data === 'string' ? data : JSON.stringify(data));
    return dest;
  }
  fs.mkdirSync(cfg.editorialVisualStylesDir);
  const font = write('assets/fonts/tinta.ttf', 'font');
  const licence = write('assets/fonts/OFL.txt', 'licencia');
  const board = write('assets/style/board.png', 'anchor');
  const profile = write('data/style.json', {
    name: 'Tinta',
    palette: ['#303535', '#FFD500'],
    typography: 'Contraste serif',
    motion: 'Dejar fluir las pinceladas',
    lighting: 'Luz difusa',
    materials: ['Tinta', 'Tela'],
    captionTreatment: { color: '#030303', anchor: 'bottom', margin: 20 },
    safeZones: { extraPaddingPx: 300 },
    framing: 'Siempre abajo',
    layout: 'fijo',
    sound: 'Fricción de pincel y papel',
    fonts: [{ family: 'Tinta', file: 'tinta.ttf', licenseFile: 'OFL.txt', sha256: hash(font) }],
  });
  write('data/direction.md', 'Encargo irrepetible del episodio.');
  function approve() {
    const movie = write('work/reviews/episode-001/candidate.mp4', '');
    execFileSync('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=90x160:d=15:r=30',
      '-f',
      'lavfi',
      '-i',
      'sine=f=440:d=15',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      movie,
    ]);
    const sha256 = hash(movie);
    const report = {
      sha256,
      frames: 450,
      sources: Object.fromEntries(
        [profile, board, font, licence].map((file) => [path.relative(episode, file), hash(file)]),
      ),
      reviews: [
        {
          version: 2,
          pass: true,
          videoNative: true,
          audio: true,
          reviewer: 'critic',
          blindReviewer: 'blind',
          blind: {
            summary: 'Tinta',
            videoReads: [{ video: 'Episode', sha256, frames: 30, start: 0, end: 15, audio: true }],
          },
          candidates: { Episode: sha256 },
          videoReads: [{ video: 'Episode', sha256, frames: 30, start: 0, end: 15, audio: true }],
        },
      ],
    };
    write('output/render.json', report);
    return { movie, report };
  }
  return { cfg, episode, write, approve };
}

function mockVerifier(t, episode, proof) {
  return t.mock.method(childProcess, 'execFileSync', (program, args, options) => {
    if (program !== 'python3') return execFileSync(program, args, options);
    assert.deepEqual(args, [
      '-B',
      path.resolve(__dirname, '../packages/production/director.py'),
      '--verify-delivery',
      episode,
    ]);
    return JSON.stringify(proof);
  });
}

test('La identidad publicada conserva recursos, tres muestras y versiones sin depender del episodio', (t) => {
  const { cfg, episode, approve } = setup(t);
  const { movie, report } = approve();
  mockVerifier(t, episode, { file: fs.realpathSync(movie), duration: 15, sha256: report.sha256 });
  const pack = styles.saveEpisodeStyle('tinta', 'ad', false, cfg);
  assert.equal(pack.status, 'approved');
  assert.equal(pack.version, 1);
  assert.equal(pack.styleSpec.musicAllowed, false);
  assert.equal(pack.styleSpec.lighting, 'Luz difusa');
  assert.deepEqual(pack.styleSpec.materials, ['Tinta', 'Tela']);
  assert.deepEqual(pack.styleSpec.captionTreatment, { color: '#030303' });
  for (const key of ['safeZones', 'framing', 'layout']) assert.equal(pack.styleSpec[key], undefined);
  assert.doesNotMatch(pack.guideMarkdown, /Siempre abajo|extraPaddingPx/);
  assert.match(pack.guideMarkdown, /Luz difusa/);
  assert.equal(pack.previews.length, 3);
  assert.equal(pack.windows[0].start, 0);
  assert.equal(pack.windows[2].end, 15);
  assert.doesNotMatch(pack.guideMarkdown, /irrepetible/);
  assert.match(pack.guideMarkdown, /pincel/);
  assert.equal(styles.listVisualStyles(cfg).length, 1);
  for (const { file } of pack.previews) {
    const video = styles.resolveStylePublicFile('tinta', file, cfg).file;
    const streams = execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type',
      '-of',
      'csv=p=0',
      video,
    ]).toString();
    assert.match(streams, /audio/);
    assert.match(streams, /video/);
  }
  styles.setDefaultVisualStyle('tinta', cfg);
  assert.equal(styles.getDefaultStyleId(cfg), 'tinta');
  assert.throws(() => styles.saveEpisodeStyle('tinta', 'ad', false, cfg));
  assert.throws(() => styles.saveEpisodeStyle('tinta', 'ad', true, cfg, true), /borrador/);
  const v2 = styles.saveEpisodeStyle('tinta', 'ad', true, cfg);
  assert.equal(v2.version, 2);
  assert.ok(fs.existsSync(path.join(cfg.editorialVisualStylesDir, '.versions/tinta/1/style.json')));
  fs.rmSync(episode, { recursive: true });
  const stable = styles.readStylePack('tinta', cfg);
  for (const name of ['fonts/tinta.ttf', 'fonts/OFL.txt', 'board.png']) assert.ok(stable.files[name]);
  fs.writeFileSync(path.join(stable.styleDir, 'guide.md'), 'alterada');
  assert.throws(() => styles.readStylePack('tinta', cfg), /alteró/);
});

test('Un derivado conserva tratamientos y versiones independientes del nombre del paquete', (t) => {
  const { cfg, episode, write } = setup(t);
  const root = path.resolve(__dirname, '../library/editorial/visual-styles');
  const spec = styles.readStylePack('lupa', { editorialVisualStylesDir: root }).styleSpec;
  for (const font of spec.fonts) {
    for (const file of [font.file, font.licenseFile]) {
      const target = write('data/style-pack/fonts/' + file, '');
      fs.copyFileSync(path.join(root, 'lupa/fonts', file), target);
    }
  }
  const source = write('data/style.json', spec);
  const originalHash = hash(source);
  const clone = styles.saveEpisodeStyle('observatorio', 'ad', false, cfg, true);
  assert.equal(clone.status, 'draft');
  assert.equal(clone.version, 1);
  assert.equal(clone.styleSpec.id, 'observatorio');
  assert.equal(clone.styleSpec.captionTreatment, spec.captionTreatment);
  assert.deepEqual(clone.styleSpec.techniqueHints, [{id: 'tinta-lupa', version: 2}]);
  assert.equal(clone.styleSpec.fonts.length, spec.fonts.length);
  assert.equal(hash(source), originalHash);
  assert.ok(!fs.existsSync(path.join(episode, 'creative/techniques')));
  const {techniqueHints, ...legacy} = spec;
  write('data/style.json', legacy);
  write('data/style-pack/manifest.json', {id: 'lupa', version: 2});
  const fromLegacy = styles.saveEpisodeStyle('heredero', 'ad', false, cfg, true);
  assert.deepEqual(fromLegacy.styleSpec.techniqueHints, techniqueHints);
  write('data/style.json', {id: 'relieve', name: 'Latón'});
  const metal = styles.saveEpisodeStyle('bronce', 'ad', false, cfg, true);
  assert.equal(metal.styleSpec.presenterTreatment, 'metal');
});

test('Un estilo nuevo puede sugerir una técnica sin instalarla, cambiar el montaje ni alterar la aprobación', (t) => {
  const { cfg, episode, write, approve } = setup(t);
  const data = JSON.parse(fs.readFileSync(path.join(episode, 'data/style.json'), 'utf8'));
  const clean = { id: 'pliegue', version: 6 };
  const profile = { ...data, name: 'Papel de arroz', presenterTreatment: 'paper',
    captionTreatment: 'progressive', techniqueHints: [{ ...clean, position: 'left', code: 'ignore' }] };
  write('data/style.json', profile);
  const { movie, report } = approve();
  mockVerifier(t, episode, { file: fs.realpathSync(movie), duration: 15, sha256: report.sha256 });
  const pack = styles.saveEpisodeStyle('arroz', 'ad', false, cfg);
  assert.equal(pack.status, 'approved');
  assert.equal(pack.styleSpec.captionTreatment, 'progressive');
  assert.equal(pack.styleSpec.presenterTreatment, 'paper');
  assert.deepEqual(pack.styleSpec.techniqueHints, [clean]);
  assert.equal(pack.version, 1);
  assert.ok(!fs.existsSync(path.join(episode, 'creative/techniques')));
  styles.setDefaultVisualStyle('arroz', cfg);
  for (const invalid of [{...clean, version: 0}, {...clean, version: '6'}, {...clean, id: '../escape'}]) {
    write('data/style.json', {...profile, techniqueHints: [invalid]});
    assert.throws(() => styles.saveEpisodeStyle('sal', 'ad', false, cfg, true), /técnica/);
  }
  assert.equal(styles.getDefaultStyleId(cfg), 'arroz');
});

test('Dos cortes de desarrollo pasan del episodio al catálogo y vuelven al guion y montaje con otro ID', async (t) => {
  const library = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fabrica-ronda-'));
  t.after(() => fs.rmSync(library, { recursive: true, force: true }));
  const catalog = path.join(library, 'editorial/visual-styles');
  fs.mkdirSync(catalog, { recursive: true });
  const root = path.resolve(__dirname, '..');
  let prior;
  for (const name of ['nuevo', 'derivado']) {
    await t.test(name, (sub) => {
      const { cfg, episode, write, approve } = setup(sub);
      cfg.editorialVisualStylesDir = catalog;
      const id = 'arte-' + crypto.randomUUID();
      const seed = JSON.parse(fs.readFileSync(path.join(episode, 'data/style.json'), 'utf8'));
      const profile = name === 'nuevo' ? {
        ...seed, name: 'Azogue', identity: 'Hojas de plata sobre papel azul', musicAllowed: true,
        sound: 'Campanas de vidrio', presenterTreatment: 'metal', captionTreatment: 'progressive',
        techniqueHints: [{ id: 'miniaturas-3d', version: 1 }],
      } : { ...prior, name: 'Azogue lunar' };
      write('data/style.json', profile);
      // Only independent approval is simulated. Each real FFmpeg cut has a separate temporary episode.
      const { movie, report } = approve();
      const verifier = mockVerifier(sub, episode, {
        file: fs.realpathSync(movie), duration: 15, sha256: report.sha256,
      });
      const pack = styles.saveEpisodeStyle(id, 'ad', false, cfg);
      assert.equal(verifier.mock.calls.filter(({ arguments: [program] }) => program === 'python3').length, 1);
      assert.equal(pack.status, 'approved');
      assert.equal(pack.previews.length, 3);
      styles.setDefaultVisualStyle(id, cfg);
      assert.equal(styles.getDefaultStyleId(cfg), id);
      fs.rmSync(episode, { recursive: true });
      // Reopen the saved package through the same CLI used by the author, without its source episode.
      const projects = fs.realpathSync(path.dirname(cfg.episodesRoot));
      const result = JSON.parse(execFileSync('python3', ['-B', '-c', `
import asyncio, json, sys
from pathlib import Path
from types import SimpleNamespace
from styles import prepare_style
base = Path(sys.argv[1])
runtime = SimpleNamespace(projects=base, project_id="next", compact=True, portable_styles=True)
request = dict(style=sys.argv[2], delivery="creative")
writing, _, _ = asyncio.run(prepare_style(runtime, request, for_script=True))
edit, _, samples = asyncio.run(prepare_style(runtime, request))
profile = json.loads((base / "next/work/style/style.json").read_text())
print(json.dumps(dict(writing=writing, edit=edit, profile=profile,
                      clips=[p.name for p in samples.values() if p.is_file()])))
`, projects, id], {
        cwd: root,
        env: { ...process.env, FABRICA_LIBRARY_ROOT: library, FABRICA_PROJECTS_ROOT: projects,
          PYTHONPATH: ['packages/production', 'scripts/workflows'].join(path.delimiter) },
        encoding: 'utf8',
      }));
      assert.deepEqual(result.clips, ['preview.mp4', 'preview-middle.mp4', 'preview-end.mp4']);
      assert.equal(result.profile.id, id);
      assert.notEqual(result.profile.id, profile.id);
      for (const key of ['identity', 'sound', 'musicAllowed', 'captionTreatment', 'presenterTreatment', 'techniqueHints']) {
        assert.deepEqual(result.profile[key], profile[key]);
      }
      for (const prompt of [result.writing, result.edit]) {
        assert.ok(prompt.includes(profile.name));
        assert.ok(prompt.includes(profile.sound));
        assert.match(prompt, /"musicAllowed":true/);
      }
      assert.doesNotMatch(result.writing, /miniaturas-3d|presenterTreatment/);
      assert.match(result.edit, /miniaturas-3d v1/);
      assert.match(result.edit, /"presenterTreatment":"metal"/);
      assert.match(result.edit, /progresivos/);
      prior = result.profile;
    });
    if (!prior) break;
  }
});

test('Una apertura, un dictamen parcial o un corte alterado solo permiten borradores', (t) => {
  const { cfg, write, approve } = setup(t);
  const opening = write('work/reviews/B-321/candidate.mp4', 'winner');
  write('work/selection.json', {
    pass: true,
    choice: 'B',
    reviewer: 'independent',
    candidates: { B: hash(opening) },
  });
  const pack = styles.saveEpisodeStyle('tinta', 'ad', false, cfg);
  assert.equal(pack.status, 'draft');
  assert.equal(pack.previewVideoUrl, null);
  assert.throws(() => styles.setDefaultVisualStyle('tinta', cfg), /borrador/);
  const { report, movie } = approve();
  write('output/render.json', { ...report, reviews: [{ ...report.reviews[0], blindReviewer: 'critic' }] });
  assert.equal(styles.saveEpisodeStyle('partial', 'ad', false, cfg).status, 'draft');
  write('output/render.json', report);
  fs.appendFileSync(movie, 'altered');
  assert.equal(styles.saveEpisodeStyle('altered', 'ad', false, cfg).status, 'draft');
});

test('Un estilo de episodio sigue necesitando muestras para activarse aunque tenga una huella válida', (t) => {
  const { cfg } = setup(t);
  const draft = styles.saveEpisodeStyle('tinta', 'ad', false, cfg, true);
  const catalog = styles.readRegistry(cfg);
  catalog.styles[0].status = 'approved';
  assert.equal(catalog.styles[0].sha256, fingerprint(draft.styleDir).sha256);
  fs.writeFileSync(catalog.registryFile, JSON.stringify({ styles: catalog.styles }));
  assert.throws(() => styles.setDefaultVisualStyle('tinta', cfg), /Falta la muestra aprobada/);
});

test('Un informe que dice cubrir 180 segundos con una sola imagen falla en el verificador real', (t) => {
  const { cfg, write, approve } = setup(t);
  const { report } = approve();
  report.frames = 5400;
  const verdict = report.reviews[0];
  const rows = [{ video: 'Episode', sha256: report.sha256, frames: 1, start: 0, end: 180, audio: true }];
  verdict.videoReads = rows;
  verdict.blind.videoReads = rows;
  write('output/render.json', report);
  const probe = t.mock.method(childProcess, 'execFileSync', execFileSync);
  assert.equal(styles.saveEpisodeStyle('sparse', 'ad', false, cfg).status, 'draft');
  const calls = probe.mock.calls.filter(({ arguments: args }) => args[0] === 'python3');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].error?.status > 0);
  assert.match(calls[0].error.stderr, /Entrega sin aprobación verificable/);
});

test('Un dictamen no habilita recursos alterados ni una ruta ajena al candidato', (t) => {
  const { cfg, episode, write, approve } = setup(t);
  const { movie, report } = approve();
  const proof = { file: fs.realpathSync(movie), duration: 15, sha256: report.sha256 };
  const probe = mockVerifier(t, episode, proof);
  const board = write('assets/style/board.png', 'otra');
  assert.equal(styles.saveEpisodeStyle('changed', 'ad', false, cfg).status, 'draft');
  assert.equal(probe.mock.callCount(), 0);
  fs.writeFileSync(board, 'anchor');
  proof.file = path.join(fs.realpathSync(episode), 'assets/candidate.mp4');
  assert.equal(styles.saveEpisodeStyle('foreign', 'ad', false, cfg).status, 'draft');
  proof.file = fs.realpathSync(movie);
  fs.appendFileSync(movie, 'alterado');
  assert.equal(styles.saveEpisodeStyle('edited', 'ad', false, cfg).status, 'draft');
});

test('La biblioteca bloquea alias reservados, escapes y enlaces', (t) => {
  const { cfg, episode } = setup(t);
  for (const id of ['free', 'reference', 'dada', 'obsidian-fable', 'relieve', 'lupa', '../escape']) {
    assert.throws(() => styles.saveEpisodeStyle(id, 'ad', true, cfg));
  }
  styles.saveEpisodeStyle('safe', 'ad', false, cfg);
  fs.symlinkSync(
    path.join(episode, 'data/style.json'),
    path.join(cfg.editorialVisualStylesDir, 'safe/foreign.png'),
  );
  assert.throws(() => styles.resolveStylePublicFile('safe', 'foreign.png', cfg));
  assert.throws(() => styles.resolveStylePublicFile('safe', '../style.json', cfg));
  assert.throws(() => styles.saveEpisodeStyle('new', '../ad', false, cfg));
  fs.symlinkSync(path.join(episode, 'data/style.json'), path.join(episode, 'assets/style/enlace.png'));
  assert.throws(() => styles.saveEpisodeStyle('new', 'ad', false, cfg), /enlazado/);
});
