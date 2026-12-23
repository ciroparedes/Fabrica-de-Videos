import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fabrica-media-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return name => path.join(dir, name);
}

test('base assets use local FFmpeg and rasterize a checked SVG without Remotion, Chrome or a segmentation model', async t => {
  const unexpected = [];
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (/^(?:@remotion\/|remotion$|react(?:-dom)?(?:\/|$))/.test(specifier)) {
        unexpected.push(specifier);
        throw new Error('Unexpected TSX dependency: ' + specifier);
      }
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const original = {...process.env};
  t.after(() => {
    for (const key of ['STUDIO_CHROME', 'STUDIO_SEGMENTATION_PYTHON', 'VOZ_CIRO_DISABLE_VISION']) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  });
  const file = await fixture(t);
  process.env.STUDIO_CHROME = file('no-browser');
  process.env.STUDIO_SEGMENTATION_PYTHON = file('no-model');
  process.env.VOZ_CIRO_DISABLE_VISION = '1';
  const {run, ffmpeg, ffprobe, probe} = await import('../scripts/runtime.mjs');
  for (const binary of [ffmpeg, ffprobe]) {
    assert.ok(path.isAbsolute(binary));
    assert.doesNotMatch(binary, /@remotion/);
  }
  await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.1', file('tone.wav')]);
  assert.equal((await probe(file('tone.wav'))).streams[0].codec_type, 'audio');
  await import('../scripts/cutout-video.mjs');
  await import('../scripts/fetch-video.mjs');
  await import('../scripts/capture-web.mjs');
  const {fetchPublicImage} = await import('../scripts/fetch-image.mjs');
  const {inspectBrandAsset} = await import('../scripts/brand-transparency.mjs');
  const svg = file('brand.svg');
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="20" fill="red"/></svg>');
  const result = await fetchPublicImage({file: svg, outFile: file('brand.png')});
  assert.equal(result.format, 'png');
  const {smartCutoutAsset} = await import('../scripts/person-cutout.mjs');
  const alpha = await smartCutoutAsset(file('brand.png'), file('cut.png'));
  assert.equal(alpha.mode, 'alpha');
  await smartCutoutAsset(file('brand.png'), file('drawing.png'), {mode: 'illustration'});
  assert.ok(existsSync(file('drawing.png')));
  const {slicePropAtlas} = await import('../scripts/slice-atlas.mjs');
  const atlas = await slicePropAtlas({inputFile: file('brand.png'), cols: 1, rows: 1, names: 'circle', outDir: file('atlas')});
  assert.equal(atlas.count, 1);
  assert.ok(existsSync(file('atlas/circle.png')));
  for (const format of ['svg', 'png']) {
    const info = await inspectBrandAsset(file('brand.' + format), {representation: 'brand', format, id: 'demo'});
    assert.equal(info.alphaMin, 0);
    assert.equal(info.alphaMax, 255);
    assert.equal(info.perimeterTransparent, true);
  }
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.org/x"/></svg>');
  await assert.rejects(inspectBrandAsset(svg, {representation: 'brand', format: 'svg', id: 'demo'}), /external reference/);
  assert.deepEqual(unexpected, []);
});

test('local captures keep their profile isolated and block remote dependencies', async () => {
  const {openCapturePage} = await import('../scripts/local-browser.mjs');
  const settings = {url: 'file:///tmp/fixture.html', width: 800, height: 600, deviceScaleFactor: 1};
  let intercept, profile, closed = false;
  const commands = [];
  const page = {
    sessionId: 'page',
    conn: {on: (name, handler) => { if (name === 'Fetch.requestPaused') intercept = handler; }},
    waitFor: async () => {},
    async send(name) { commands.push(name); return {}; },
  };
  const launch = async options => {
    profile = options.profileDir;
    return {
      conn: {send: async () => ({bounds: {width: 1920, height: 2160}})},
      attachPage: async () => page,
      close: async () => { closed = true; },
    };
  };
  const capture = await openCapturePage(settings, launch);
  try {
    assert.ok(existsSync(profile));
    intercept({request: {url: 'http://localhost/img.png'}}, 'page');
    intercept({request: {url: 'https://example.org/img.png'}}, 'page');
    assert.ok(commands.includes('Fetch.continueRequest'));
    assert.ok(commands.includes('Fetch.failRequest'));
    await assert.rejects(capture.screenshot(0, 0), /Remote asset/);
  } finally {
    await capture.close();
  }
  assert.ok(closed);
  assert.ok(!existsSync(profile));
});
