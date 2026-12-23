'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '../..');
if (!process.env.NODE_TEST_CONTEXT) {
  const envFile = path.join(root, '.env');
  if (fs.existsSync(envFile)) {
    try {
      for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (val) process.env[key] = val;
      }
    } catch {}
  }
}
const defaultProjectsRoot = path.join(root, 'projects');
const projectsRoot = process.env.FABRICA_PROJECTS_ROOT || defaultProjectsRoot;
const deliveryDir = process.env.FABRICA_DELIVERY_DIR || (
  projectsRoot === defaultProjectsRoot
    ? path.join(os.homedir(), 'Documents', 'Videos IA')
    : path.join(projectsRoot, 'videos-ia')
);
const studioRoot = path.join(root, 'apps/studio');
const engineRoot = path.join(root, 'packages/postproduccion');
const libraryRoot = process.env.FABRICA_LIBRARY_ROOT || path.join(process.env.FABRICA_WORKSPACE_ROOT || root, 'library');
const editorialRoot = path.join(libraryRoot, 'editorial');

// Match the Python renderer's PATH. Swift's Process also needs an absolute URL.
function resolveMediaBinary(name) {
  if (!['ffmpeg', 'ffprobe'].includes(name)) throw new Error('Unsupported media executable');
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  }
  const studio = createRequire(path.join(studioRoot, 'package.json'));
  return name === 'ffmpeg' ? studio('ffmpeg-static') : studio('ffprobe-static').path;
}

function resolveFastFfprobe() {
  return { binary: resolveMediaBinary('ffprobe'), env: process.env, timeout: 45000 };
}

module.exports = {
  root,
  studioRoot,
  engineRoot,
  resolveMediaBinary,
  resolveFastFfprobe,
  projectsRoot,
  deliveryDir,
  studioData: process.env.VOZ_CIRO_DATA_DIR || path.join(projectsRoot, 'studio-data'),
  episodesRoot: path.join(projectsRoot, 'episodes'),
  libraryRoot,
  editorialRoot,
  editorialStyleFile: path.join(editorialRoot, 'style-profile.md'),
  editorialVoiceSamplesDir: path.join(editorialRoot, 'voice-samples'),
  editorialPillarsFile: path.join(editorialRoot, 'pillars.json'),
  editorialRegistryFile: path.join(editorialRoot, 'topics-registry.json'),
  editorialVisualStylesDir: path.join(editorialRoot, 'visual-styles'),
  editorialRadarSourcesFile: path.join(editorialRoot, 'radar-sources.json'),
  editorialRadarCacheFile: path.join(editorialRoot, 'radar-cache.json'),
  voiceRoot: process.env.VOZ_CIRO_VOICE_DIR || path.join(root, 'library/voices'),
  contractsRoot: path.join(root, 'contracts'),
  alignmentRoot: process.env.VOZ_CIRO_ALIGNMENT_ROOT || path.join(root, 'models/alignment'),
  alignmentPython: process.env.VOZ_CIRO_ALIGNMENT_PYTHON || path.join(root, '.runtime/alignment/bin/python'),
  python: process.env.STUDIO_PYTHON || path.join(root, '.runtime/python/bin/python'),
  segmentationPython: process.env.STUDIO_SEGMENTATION_PYTHON || path.join(root, '.runtime/segmentation/bin/python'),
  exportsRoot: process.env.VOZ_CIRO_EXPORT_DIR || path.join(projectsRoot, 'exports'),
  tiktokRuntimeRoot: path.join(process.env.FABRICA_WORKSPACE_ROOT ||
    (projectsRoot === defaultProjectsRoot ? root : projectsRoot), '.runtime/tiktok'),
  flowRuntimeRoot: process.env.FABRICA_FLOW_RUNTIME_DIR || (
    process.env.FABRICA_WORKSPACE_ROOT
      ? path.join(process.env.FABRICA_WORKSPACE_ROOT, '.runtime/flow')
      : projectsRoot !== defaultProjectsRoot
        ? path.join(projectsRoot, '.flow-runtime')
        : path.join(root, '.runtime/flow')
  ),
  ciroCacheDir: process.env.VOZ_CIRO_CIRO_CACHE_DIR || (
    process.env.FABRICA_WORKSPACE_ROOT
      ? path.join(process.env.FABRICA_WORKSPACE_ROOT, '.runtime/alignment/ciro-cache')
      : projectsRoot !== defaultProjectsRoot
        ? path.join(projectsRoot, '.ciro-cache')
        : path.join(root, '.runtime/alignment/ciro-cache')
  ),
  montageRuntimeRoot: process.env.FABRICA_MONTAGE_RUNTIME_DIR || (
    process.env.FABRICA_WORKSPACE_ROOT
      ? path.join(process.env.FABRICA_WORKSPACE_ROOT, '.runtime/montage')
      : projectsRoot !== defaultProjectsRoot
        ? path.join(projectsRoot, '.montage-runtime')
        : path.join(root, '.runtime/montage')
  ),
  flowChromeExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  flowDefaultEmail: process.env.FABRICA_FLOW_EMAIL || 'demo1@example.com',
};
