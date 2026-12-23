import { access, constants, readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import config from '../../core/config.cjs';

const root = config.engineRoot;
const browserExecutable = path.join(root, 'scripts/render-browser.sh');
const [{bundle}, {renderFrames, renderMedia, selectComposition}] = await Promise.all([
  import('@remotion/bundler'), import('@remotion/renderer'),
]).catch(cause => {
  if (cause.code !== 'ERR_MODULE_NOT_FOUND' && cause.code !== 'MODULE_NOT_FOUND') throw cause;
  throw new Error('Este montaje TSX necesita Remotion. Instala el adaptador con npm ci --prefix packages/postproduccion --include=dev', {cause});
});
await access(config.flowChromeExecutable, constants.X_OK).catch(cause => {
  throw new Error('Este montaje TSX necesita Chrome. Configura STUDIO_CHROME con la ruta del ejecutable local.', {cause});
});

const [jobFile, output] = process.argv.slice(2);
const { entry, overlayEntry, assets, props, duration, range, scale = 1, frames } = JSON.parse(await readFile(jobFile, 'utf8'));
const defaultArt = path.join(root, 'src/PresenterArt.tsx');
const dir = await mkdtemp(path.join(os.tmpdir(), 'fabrica-composition-'));
try {
  const serveUrl = await bundle({
    entryPoint: path.join(root, 'src/index.tsx'),
    publicDir: assets,
    outDir: dir,
    webpackOverride: (config) => ({
      ...config,
      resolve: {
        ...config.resolve,
        alias: { ...config.resolve.alias, '@episode': entry,
          '@studio/shot3d': path.join(root, 'src/Shot3D.tsx'),
          '@presenter-art': overlayEntry || defaultArt, '@studio/presenter-art': defaultArt },
        modules: [path.join(root, 'node_modules'), ...(config.resolve.modules ?? [])],
      },
    }),
  });
  const options = {
    serveUrl,
    browserExecutable,
    inputProps: { ...props, duration },
    chromiumOptions: { gl: process.env.FABRICA_RENDER_GL === 'cpu' ? 'swangle' : 'angle' },
    timeoutInMilliseconds: 90000,
  };
  const composition = await selectComposition({ ...options, id: 'Episode' });
  const render = {
    ...options,
    composition,
    scale,
    muted: true,
    concurrency: Math.min(4, os.availableParallelism()),
  };
  if (frames === undefined) {
    await renderMedia({
      ...render, isProduction: scale === 1, codec: 'h264', crf: 15, frameRange: range, outputLocation: output,
    });
  } else {
    // Keep the absolute episode clock, including gaps between appearances.
    await renderFrames({
      ...render, ...(frames === null ? {frameRange: range} : {frames}),
      imageFormat: 'png', outputDir: null,
      onFrameBuffer: (buffer, frame) => writeFile(path.join(output, `${frame}.png`), buffer, {flag: 'wx'}),
    });
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
