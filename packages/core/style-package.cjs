'use strict';
// A style is a portable set of visual and sound decisions. Episode prose, scripts and voices
// are intentionally excluded from its instructions. Only audited work copies may be sampled.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const nativeStyles = new Set(['dada', 'obsidian-fable', 'relieve', 'lupa']);
const image = /^[A-Za-z0-9][\w.-]*\.(?:png|jpe?g|webp)$/i;
const fontFile = /^[\w-][\w.-]*\.(?:ttf|otf|woff2?)$/i;
const licenseFile = /^[\w-][\w.-]*\.(?:txt|md)$/i;

function digest(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf))) hash.update(buf.subarray(0, n));
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}
function checkPath(root, file) {
  const resolved = path.resolve(root, file);
  if (
    !resolved.startsWith(path.resolve(root) + path.sep) ||
    fs.realpathSync(resolved) !== path.join(fs.realpathSync(root), file)
  )
    throw new Error('Recurso de estilo externo o enlazado');
  return resolved;
}
function fingerprint(dir) {
  const files = {};
  for (const prefix of ['', 'fonts', 'references']) {
    const folder = path.join(dir, prefix);
    if (!fs.existsSync(folder)) continue;
    if (fs.lstatSync(folder).isSymbolicLink()) throw new Error('Directorio de estilo enlazado');
    for (const file of fs.readdirSync(folder).sort()) {
      const include =
        prefix === 'fonts'
          ? fontFile.test(file) || licenseFile.test(file)
          : prefix === 'references'
            ? image.test(file) || file === 'motion-profile.json'
            : image.test(file) || /^(style\.json|guide\.md|preview(?:-middle|-end)?\.mp4)$/.test(file);
      if (include) {
        const relative = path.join(prefix, file);
        files[relative] = digest(checkPath(dir, relative));
      }
    }
  }
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return { files, sha256 };
}

function approvedCandidate(episode, source, sealed) {
  const report = fs.existsSync(path.join(episode, 'work/render.json')) ? 'work/render.json' : 'output/render.json';
  if (!fs.existsSync(path.join(episode, report))) return null;
  let delivery, proof;
  try {
    delivery = JSON.parse(fs.readFileSync(source(report), 'utf8'));
    if (!Object.entries(sealed).every(([key, sha]) => delivery?.sources?.[key] === sha)) return null;
    // The production verifier owns the entire review contract, including the animatic and blind reading.
    const director = path.resolve(__dirname, '../production/director.py');
    proof = JSON.parse(
      childProcess.execFileSync('python3', ['-B', director, '--verify-delivery', episode], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } catch (error) {
    if (error instanceof SyntaxError || error.status > 0) return null;
    throw error;
  }
  if (
    typeof proof?.file !== 'string' ||
    !path.isAbsolute(proof.file) ||
    !Number.isFinite(proof.duration) ||
    proof.duration <= 0 ||
    proof.sha256 !== delivery.sha256
  )
    return null;
  const relative = path.relative(fs.realpathSync(episode), proof.file);
  if (!/^work\/reviews\/episode-[\w-]+\/candidate\.mp4$/.test(relative)) return null;
  const file = source(relative);
  return digest(file) === proof.sha256 ? { ...proof, file } : null;
}

function samples(dir, approved) {
  const { file, duration } = approved;
  const spans =
    duration <= 12
      ? [['preview.mp4', 0, duration]]
      : [
          ['preview.mp4', 0, 4],
          ['preview-middle.mp4', duration / 2 - 2, 4],
          ['preview-end.mp4', duration - 4, 4],
        ];
  return spans.map(([name, start, length]) => {
    childProcess.execFileSync('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-ss',
      String(start),
      '-i',
      file,
      '-t',
      String(length),
      '-map',
      '0:v:0',
      '-map',
      '0:a:0',
      '-map_metadata',
      '-1',
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      path.join(dir, name),
    ]);
    return { file: name, start, end: start + length };
  });
}

// The director and the package writer share one definition. Older, signed style
// files stay intact. Only the new portable copy discards episode staging.
const { fields, stagingKeys, presenterTreatments } = require('../../contracts/style-identity.json');
function artisticValue(value) {
  if (Array.isArray(value)) return value.map(artisticValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !stagingKeys.includes(key))
      .map(([key, item]) => [key, artisticValue(item)]),
  );
}

// Resolve legacy appearances before replacing the source id. Only the portable
// copy gets new fields. A technique is a suggestion, never a script to run.
function portableTreatments(profile, data, source, episode, sealed) {
  if (profile.presenterTreatment == null) {
    if (data.id === 'dada' || data.captionTreatment === 'dada-cutout') profile.presenterTreatment = 'paper';
    else if (data.id === 'relieve') profile.presenterTreatment = 'metal';
  } else if (!presenterTreatments.includes(profile.presenterTreatment)) {
    throw new Error('Tratamiento de presentador desconocido');
  }
  if (profile.techniqueHints == null && data.id === 'lupa' && data.captionTreatment === 'lupa') {
    const key = 'data/style-pack/manifest.json';
    if (fs.existsSync(path.join(episode, key))) {
      const file = source(key);
      sealed[key] = digest(file);
      const pinned = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (pinned.id === 'lupa' && [1, 2].includes(pinned.version)) {
        profile.techniqueHints = [{ id: 'tinta-lupa', version: pinned.version }];
      }
    }
  }
  if (profile.techniqueHints != null) {
    if (!Array.isArray(profile.techniqueHints)) throw new Error('Lista de técnicas inválida');
    profile.techniqueHints = profile.techniqueHints.map((hint) => {
      if (typeof hint?.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,48}$/.test(hint.id)
          || !Number.isSafeInteger(hint.version) || hint.version < 1) {
        throw new Error('Se necesita un identificador de técnica y una versión válida');
      }
      return { id: hint.id, version: hint.version };
    });
  }
}
const readable = (item) => {
  if (typeof item === 'string') return item.trim();
  if (Array.isArray(item)) return item.map(readable).filter(Boolean).join(' · ');
  if (item && typeof item === 'object')
    return Object.entries(item)
      .filter(([, v]) => readable(v))
      .map(([k, v]) => k + ' ' + readable(v))
      .join(' · ');
  return '';
};

function preparePackage(id, episode, dir, draft) {
  if (fs.lstatSync(episode).isSymbolicLink()) throw new Error('Episodio enlazado');
  const source = (file) => checkPath(episode, file);
  const original = source('data/style.json');
  const sealed = { 'data/style.json': digest(original) };
  const capture = (key, name) => {
    const file = source(key);
    const dest = path.join(dir, name);
    fs.copyFileSync(file, dest);
    sealed[key] = digest(dest);
  };
  const data = JSON.parse(fs.readFileSync(original, 'utf8'));
  if (typeof data.name !== 'string' || !data.name.trim()) throw new Error('Falta nombre de estilo');
  const profile = { id };
  for (const key of [...fields, 'presenterBackdrop']) {
    if (data[key] != null) profile[key] = artisticValue(data[key]);
  }
  portableTreatments(profile, data, source, episode, sealed);
  profile.musicAllowed = data.musicAllowed === true;
  const issues = [];
  const sections = {
    identity: 'Identidad',
    palette: 'Paleta',
    typography: 'Tipografía',
    motion: 'Movimiento',
    materials: 'Materiales',
    texture: 'Textura',
    lighting: 'Iluminación',
    sound: 'Sonido',
    variations: 'Variaciones posibles',
  };
  const guide = ['# ' + profile.name];
  for (const [key, label] of Object.entries(sections)) {
    const value = readable(profile[key]);
    if (value) guide.push('## ' + label, value);
    else if (['palette', 'typography', 'motion', 'sound'].includes(key))
      issues.push('Falta ' + label.toLowerCase());
  }
  if (Array.isArray(data.fonts)) {
    profile.fonts = [];
    for (const font of data.fonts) {
      if (!fontFile.test(font.file) || !licenseFile.test(font.licenseFile)) {
        issues.push('Falta fuente o licencia local');
        continue;
      }
      const prefix = ['data/style-pack/fonts/', 'assets/fonts/'].find((p) =>
        [font.file, font.licenseFile].every((f) => fs.existsSync(path.join(episode, p + f))),
      );
      if (!prefix) {
        issues.push('Falta fuente o licencia de ' + font.file);
        continue;
      }
      const hash = digest(source(prefix + font.file));
      if (font.sha256 && font.sha256 !== hash) throw new Error('Fuente alterada ' + font.file);
      fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
      for (const name of [font.file, font.licenseFile]) {
        capture(prefix + name, path.join('fonts', name));
      }
      const { sourceUrl, ...info } = font;
      profile.fonts.push({ ...info, sha256: hash });
    }
  }
  for (const prefix of ['data/style-pack', 'data/style-pack/references', 'assets/style']) {
    if (!fs.existsSync(path.join(episode, prefix))) continue;
    for (const name of fs.readdirSync(source(prefix))) {
      if (!image.test(name)) continue;
      capture(prefix + '/' + name, name);
    }
  }
  const approved = !draft && approvedCandidate(episode, source, sealed);
  if (!approved)
    issues.push(
      draft ? 'Borrador solicitado' : 'Falta un corte aprobado con crítica independiente y huella vigente',
    );
  const windows = issues.length ? [] : samples(dir, approved);
  if (windows.length) profile.previewVideo = windows[0].file;
  fs.writeFileSync(path.join(dir, 'guide.md'), guide.join('\n\n') + '\n');
  fs.writeFileSync(path.join(dir, 'style.json'), JSON.stringify(profile, null, 2) + '\n');
  return {
    id,
    name: profile.name,
    issues,
    status: issues.length ? 'draft' : 'approved',
    windows,
    sourceHash: approved?.sha256 || null,
    sha256: fingerprint(dir).sha256,
  };
}
module.exports = { nativeStyles, fingerprint, preparePackage };
