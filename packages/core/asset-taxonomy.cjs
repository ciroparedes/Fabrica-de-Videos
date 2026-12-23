'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VISUAL_ASSET_BUCKETS = Object.freeze(['png-front', 'png-back', 'brands', 'captures']);
const VIDEO_ASSET_BUCKETS = Object.freeze(['videos', 'video']);
const EPISODE_RENDERABLE_ASSET_DIRS = Object.freeze([
  'png-front',
  'png-back',
  'brands',
  'captures',
  'video',
  'videos',
]);
const ALL_ASSET_BUCKETS = Object.freeze([...VISUAL_ASSET_BUCKETS, ...VIDEO_ASSET_BUCKETS, 'fonts']);

const PLACEMENT_TO_DIR = Object.freeze({
  front: 'png-front',
  back: 'png-back',
  brands: 'brands',
  captures: 'captures',
  video: 'video',
  videos: 'videos',
  fonts: 'fonts',
});

const DIR_TO_PLACEMENT = Object.freeze({
  'png-front': 'front',
  'png-back': 'back',
  brands: 'brands',
  captures: 'captures',
  video: 'video',
  videos: 'video',
  fonts: 'fonts',
});

const RASTER_BRAND_RE = /\.(?:png|webp|jpe?g|gif)$/i;

function normalizeRelPath(relPath) {
  return String(relPath || '')
    .replaceAll('\\', '/')
    .replace(/^\.\//, '');
}

function resolveCutoutSegmentsManifestPath(episodeDir) {
  if (!episodeDir) {
    throw new Error('resolveCutoutSegmentsManifestPath requires episodeDir.');
  }
  return path.join(String(episodeDir), 'data', 'cutout-segments.json');
}

function normalizeCutoutSegmentAssetRelPath(filePath) {
  const norm = normalizeRelPath(filePath).trim();
  if (!norm) return '';
  if (norm.startsWith('assets/videos/assets/')) {
    return norm.slice('assets/videos/'.length);
  }
  if (norm.startsWith('assets/')) {
    return norm;
  }
  return `assets/videos/${path.posix.basename(norm)}`;
}

function classifyAssetRelPath(relPath) {
  const norm = normalizeRelPath(relPath);
  const lower = norm.toLowerCase();
  if (norm === 'work/cover-reference.png') return 'cover-reference';
  if (norm === 'output/portada-tiktok.png') return 'cover-tiktok';
  if (norm.startsWith('assets/brands/')) {
    if (lower.endsWith('.svg')) return 'brand-svg';
    if (RASTER_BRAND_RE.test(lower)) return 'brand-raster';
    return 'other';
  }
  if (norm.startsWith('assets/png-front/')) {
    return lower.endsWith('.svg') ? 'brand-svg' : 'png-front';
  }
  if (norm.startsWith('assets/png-back/')) return 'png-back';
  if (norm.startsWith('assets/captures/')) return 'captures';
  if (norm.startsWith('assets/videos/') || norm.startsWith('assets/video/')) return 'video';
  if (norm.startsWith('assets/fonts/')) return 'font';
  if (lower.endsWith('.svg')) return 'brand-svg';
  return 'other';
}

function isGate4AAuditedRelPath(relPath) {
  const norm = normalizeRelPath(relPath);
  return VISUAL_ASSET_BUCKETS.some((bucket) => norm.startsWith(`assets/${bucket}/`));
}

function buildAssetRelPathRegex({
  includeVideo = true,
  requireAssetsPrefix = false,
  includeFonts = false,
  flags = 'gi',
} = {}) {
  const buckets = [
    ...VISUAL_ASSET_BUCKETS,
    ...(includeVideo ? VIDEO_ASSET_BUCKETS : []),
    ...(includeFonts ? ['fonts'] : []),
  ];
  const exts = [
    'svg',
    'png',
    'webp',
    'jpg',
    'jpeg',
    'gif',
    ...(includeVideo ? ['mp4', 'webm', 'mov'] : []),
    ...(includeFonts ? ['woff2', 'woff', 'ttf', 'otf'] : []),
  ];
  const prefix = requireAssetsPrefix ? 'assets\\/' : '(?:assets\\/)?';
  const bucketAlt = buckets.join('|');
  const extAlt = exts.join('|');
  return new RegExp(
    `(?:^|[\\s([{"'«\`,;:])(${prefix}(${bucketAlt})\\/([A-Za-z0-9._/-]+\\.(?:${extAlt})))\\b`,
    flags,
  );
}

function defaultFileHash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function walkNonHiddenFiles(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const walk = (cur) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.DS_Store' || ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) out.push(full);
    }
  };
  walk(dir);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function walkEpisodeAssetBuckets(episodeDir, { includeVideos = false, fileHashFn = null } = {}) {
  const absEpisodeDir = path.resolve(episodeDir);
  const assetsDir = path.join(absEpisodeDir, 'assets');
  const pngFront = walkNonHiddenFiles(path.join(assetsDir, 'png-front'));
  const pngBack = walkNonHiddenFiles(path.join(assetsDir, 'png-back'));
  const brands = walkNonHiddenFiles(path.join(assetsDir, 'brands'));
  const captures = walkNonHiddenFiles(path.join(assetsDir, 'captures'));
  const videos = includeVideos
    ? VIDEO_ASSET_BUCKETS.flatMap((bucket) => walkNonHiddenFiles(path.join(assetsDir, bucket))).sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      )
    : [];
  const auditedFiles = [...pngFront, ...pngBack, ...brands, ...captures].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const hashFile = typeof fileHashFn === 'function' ? fileHashFn : defaultFileHash;
  const relHashPairs = auditedFiles
    .map((filePath) => [path.relative(absEpisodeDir, filePath).replaceAll(path.sep, '/'), hashFile(filePath)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const assetsTreeSha256 = crypto.createHash('sha256').update(JSON.stringify(relHashPairs)).digest('hex');

  return {
    pngFront,
    pngBack,
    brands,
    captures,
    videos,
    auditedFiles,
    assetsTreeSha256,
  };
}

module.exports = {
  VISUAL_ASSET_BUCKETS,
  VIDEO_ASSET_BUCKETS,
  EPISODE_RENDERABLE_ASSET_DIRS,
  ALL_ASSET_BUCKETS,
  PLACEMENT_TO_DIR,
  DIR_TO_PLACEMENT,
  resolveCutoutSegmentsManifestPath,
  normalizeCutoutSegmentAssetRelPath,
  classifyAssetRelPath,
  isGate4AAuditedRelPath,
  buildAssetRelPathRegex,
  walkEpisodeAssetBuckets,
};
