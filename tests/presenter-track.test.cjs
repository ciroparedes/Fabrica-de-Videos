const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

test('Ciro recorta el seguimiento a la miniatura y conserva el tiempo global al perder una detección', async t => {
  const {trackHeads} = await import('../packages/postproduccion/scripts/presenter-track.mjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ciro-track-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const window = {startMs: 31990, endMs: 34260};
  const extract = (binary, args) => {
    assert.equal(binary, 'ffmpeg');
    assert.equal(args[args.indexOf('-ss') + 1], '31.99');
    assert.equal(args[args.indexOf('-t') + 1], '2.27');
    assert.equal(args[args.indexOf('-frames:v') + 1], '4');
    for (let i = 0; i < 4; i++) fs.writeFileSync(args.at(-1).replace('%d', i), 'fixture');
  };
  const detect = ({frames, segments, durationMs}) => {
    assert.equal(durationMs, 2270);
    assert.equal(frames.length, 4);
    return {shots: segments.map((segment, i) => ({
      ...segment, regions: i === 1 ? {} : {head: {x: i / 10, y: .1, w: .24, h: .17}},
    }))};
  };
  const heads = await trackHeads('fixture', directory, window, detect, extract);
  assert.deepEqual(heads.map(h => h.x), [0, .2, .3]);
  assert.deepEqual(heads.map(h => h.atMs), [32274, 33409, 33976]);
});
