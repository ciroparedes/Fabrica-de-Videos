'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const defaultCfg = require('./config.cjs');
const { nativeStyles, fingerprint, preparePackage } = require('./style-package.cjs');

const STYLE_ID_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;
const SAFE_BASENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const ALLOWED_PUBLIC_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.mp4',
  '.ttf',
  '.otf',
  '.woff2',
  '.woff',
]);
const ALLOWED_REFERENCE_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const STYLE_PUBLIC_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}

function atomicWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function getVisualStylesRoot(cfg = defaultCfg) {
  if (cfg?.editorialVisualStylesDir) return path.resolve(cfg.editorialVisualStylesDir);
  const libRoot = cfg?.libraryRoot || defaultCfg.libraryRoot;
  return path.resolve(libRoot, 'editorial', 'visual-styles');
}

function validateStyleId(styleId) {
  if (typeof styleId !== 'string' || !STYLE_ID_RE.test(styleId)) {
    fail(`Identificador de estilo visual inválido: "${String(styleId ?? '')}".`, 400);
  }
  return styleId;
}

function assertContainedPath(rootDir, candidatePath, label = 'ruta de estilo visual') {
  const absRoot = path.resolve(rootDir);
  const absCandidate = path.resolve(candidatePath);
  if (absCandidate !== absRoot && !absCandidate.startsWith(absRoot + path.sep)) {
    fail(`Acceso denegado fuera de ${label}.`, 400);
  }
  if (fs.existsSync(absRoot) && fs.existsSync(absCandidate)) {
    const realRoot = fs.realpathSync(absRoot);
    const realCandidate = fs.realpathSync(absCandidate);
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep)) {
      fail(`Enlace simbólico fuera de ${label}.`, 400);
    }
  }
  return absCandidate;
}

function readRegistry(cfg = defaultCfg) {
  const rootDir = getVisualStylesRoot(cfg);
  const registryFile = path.join(rootDir, 'registry.json');
  if (!fs.existsSync(registryFile)) {
    return {
      schemaVersion: 'visual-styles-registry-1',
      defaultStyle: 'dada',
      styles: [],
      rootDir,
      registryFile,
      exists: false,
    };
  }
  const parsed = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  const styles = Array.isArray(parsed.styles) ? parsed.styles : [];
  const defaultStyle =
    typeof parsed.defaultStyle === 'string' && STYLE_ID_RE.test(parsed.defaultStyle)
      ? parsed.defaultStyle
      : styles[0]?.id || 'dada';
  return {
    schemaVersion: parsed.schemaVersion || 'visual-styles-registry-1',
    defaultStyle,
    styles,
    rootDir,
    registryFile,
    exists: true,
  };
}

function getDefaultStyleId(cfg = defaultCfg) {
  const reg = readRegistry(cfg);
  return reg.defaultStyle;
}

function resolveStylePublicFile(styleId, rawFile, cfg = defaultCfg) {
  const validId = validateStyleId(styleId);
  const rootDir = getVisualStylesRoot(cfg);
  const styleDir = assertContainedPath(rootDir, path.join(rootDir, validId), 'visual-styles');
  if (!fs.existsSync(styleDir)) fail(`Estilo visual no encontrado: "${validId}".`, 404);

  const cleaned = String(rawFile || '').replace(/^\/+/, '');
  const normalized = path.posix.normalize(cleaned);
  if (!normalized || normalized === '.' || normalized.startsWith('..') || path.isAbsolute(normalized)) {
    fail('Archivo de estilo inválido.', 400);
  }
  const parts = normalized.split('/');
  let candidate;
  if (parts.length === 1 && SAFE_BASENAME_RE.test(parts[0])) {
    candidate = assertContainedPath(styleDir, path.join(styleDir, parts[0]), `estilo ${validId}`);
  } else if (parts.length === 2 && parts[0] === 'fonts' && SAFE_BASENAME_RE.test(parts[1])) {
    const fontsDir = assertContainedPath(styleDir, path.join(styleDir, 'fonts'), `fuentes de ${validId}`);
    candidate = assertContainedPath(fontsDir, path.join(fontsDir, parts[1]), `fuentes de ${validId}`);
  } else if (parts.length === 2 && parts[0] === 'references' && SAFE_BASENAME_RE.test(parts[1])) {
    const refExt = path.extname(parts[1]).toLowerCase();
    if (!ALLOWED_REFERENCE_IMAGE_EXTS.has(refExt)) {
      fail('Tipo de archivo de referencia de estilo no permitido.', 400);
    }
    const referencesDir = assertContainedPath(
      styleDir,
      path.join(styleDir, 'references'),
      `referencias de ${validId}`,
    );
    candidate = assertContainedPath(
      referencesDir,
      path.join(referencesDir, parts[1]),
      `referencias de ${validId}`,
    );
  } else {
    fail('Ruta de recurso de estilo no permitida.', 403);
  }

  const ext = path.extname(candidate).toLowerCase();
  if (!ALLOWED_PUBLIC_EXTS.has(ext)) {
    fail('Tipo de archivo de estilo no permitido.', 400);
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    fail(`Archivo de estilo no encontrado: ${validId}/${normalized}`, 404);
  }
  return {
    file: candidate,
    contentType: STYLE_PUBLIC_MIME[ext] || 'application/octet-stream',
  };
}

function readStylePack(id, cfg = defaultCfg) {
  const reg = readRegistry(cfg);
  const entry = reg.styles.find((s) => s.id === validateStyleId(id));
  if (!entry) fail('Estilo no registrado', 404);
  const dir = assertContainedPath(reg.rootDir, path.join(reg.rootDir, id));
  const load = (name) => fs.readFileSync(assertContainedPath(dir, path.join(dir, name)), 'utf8');
  const styleSpec = JSON.parse(load('style.json'));
  if (styleSpec.id !== id || !styleSpec.name) fail('Identidad de estilo inválida');
  const guideMarkdown = load('guide.md');
  const native = nativeStyles.has(id);
  const { files, sha256 } = fingerprint(dir);
  if (entry.sha256 && entry.sha256 !== sha256) fail('Se alteró el paquete de estilo guardado', 409);
  const status = native || (entry.status === 'approved' && entry.sha256) ? 'approved' : 'draft';
  const asset = (file) => '/api/fabrica/visual-styles/' + id + '/' + file + '?v=' + sha256;
  const previews = ['preview.mp4', 'preview-middle.mp4', 'preview-end.mp4']
    .filter((file) => files[file])
    .map((file) => ({ file, videoUrl: asset(file) }));
  if (status === 'approved') {
    if (!native && !previews.length) fail('Falta la muestra aprobada');
    for (const font of styleSpec.fonts || []) {
      if (
        !font.licenseFile ||
        !files['fonts/' + font.licenseFile] ||
        !font.sha256 ||
        files['fonts/' + font.file] !== font.sha256
      )
        fail('Fuente o licencia de estilo inválida');
    }
  }
  return {
    id,
    name: styleSpec.name,
    status,
    version: entry.version || 1,
    issues: entry.issues || [],
    sha256,
    files,
    windows: entry.windows || [],
    styleSpec,
    styleDir: dir,
    guideMarkdown,
    previewVideoUrl: previews[0]?.videoUrl || null,
    previews,
    anchors: Object.keys(files)
      .filter((file) => /\.(?:png|jpe?g|webp)$/i.test(file))
      .map((file) => ({ file, imageUrl: asset(file) })),
  };
}
function listVisualStyles(cfg = defaultCfg) {
  return readRegistry(cfg).styles.map(({ id, name, version, status }) => ({
    id,
    name,
    version: version || 1,
    status: nativeStyles.has(id) ? 'approved' : status || 'draft',
  }));
}
function updateRegistry(reg, styles, defaultStyle) {
  atomicWriteJson(reg.registryFile, { schemaVersion: reg.schemaVersion, styles, defaultStyle });
}
function setDefaultVisualStyle(id, cfg = defaultCfg) {
  const reg = readRegistry(cfg);
  if (readStylePack(id, cfg).status !== 'approved') fail('Un borrador no se puede activar', 409);
  updateRegistry(reg, reg.styles, id);
}
function saveEpisodeStyle(id, episode, replace = false, cfg = defaultCfg, draft = false) {
  validateStyleId(id);
  if (
    ['free', 'reference'].includes(id) ||
    nativeStyles.has(id) ||
    typeof episode !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,79}$/.test(episode)
  )
    fail('Identificador reservado o inválido');
  const reg = readRegistry(cfg);
  const dest = assertContainedPath(reg.rootDir, path.join(reg.rootDir, id));
  const prior = reg.styles.find((s) => s.id === id);
  if ((prior || fs.existsSync(dest)) && !replace) fail('El estilo ya existe', 409);
  if (fs.existsSync(dest) && (!prior || fs.lstatSync(dest).isSymbolicLink())) fail('Destino no gestionado');
  const source = assertContainedPath(cfg.episodesRoot, path.join(cfg.episodesRoot, episode));
  const dir = fs.mkdtempSync(path.join(reg.rootDir, '.saving-'));
  try {
    const entry = preparePackage(id, source, dir, draft);
    entry.version = prior ? (prior.version || 1) + 1 : 1;
    if ((prior?.status === 'approved' || reg.defaultStyle === id) && entry.status !== 'approved')
      fail('No se puede sustituir un estilo aprobado por un borrador. ' + entry.issues.join('. '), 409);
    // Preserve the exact previous revision. Roll back both the folder and catalog if publication fails.
    const archive = path.join(reg.rootDir, '.versions', id, String(entry.version - 1));
    if (prior) {
      for (const name of ['.versions', path.join('.versions', id)]) {
        const folder = assertContainedPath(reg.rootDir, path.join(reg.rootDir, name));
        if (fs.existsSync(folder) && fs.lstatSync(folder).isSymbolicLink()) fail('Archivo enlazado');
        fs.mkdirSync(folder, { recursive: true });
      }
      if (fs.existsSync(archive)) fail('La revisión anterior ya está archivada', 409);
      fs.renameSync(dest, archive);
    }
    try {
      fs.renameSync(dir, dest);
      updateRegistry(reg, [...reg.styles.filter((s) => s.id !== id), entry], reg.defaultStyle);
      return readStylePack(id, cfg);
    } catch (e) {
      if (fs.existsSync(dest)) fs.renameSync(dest, dir);
      if (prior) fs.renameSync(archive, dest);
      updateRegistry(reg, reg.styles, reg.defaultStyle);
      throw e;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
module.exports = {
  getVisualStylesRoot,
  readRegistry,
  getDefaultStyleId,
  readStylePack,
  listVisualStyles,
  setDefaultVisualStyle,
  saveEpisodeStyle,
  resolveStylePublicFile,
};
