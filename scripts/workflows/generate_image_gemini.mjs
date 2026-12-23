#!/usr/bin/env node
/**
 * Portable Gemini image-generation adapter for Fábrica de Videos.
 *
 * Stdin JSON contract:
 *   { "prompt": string, "role"?: string, "referenceImages"?: string[], "outputPath": string, "aspectRatio"?: string }
 *
 * Writes a verified PNG (\x89PNG\r\n\x1a\n) atomically to outputPath.
 * Exits 0 on success; non-zero with a single-line sanitized error on stderr.
 */

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DEFAULT_API_BASE = 'https://generativelanguage.googleapis.com';
const DEFAULT_MODEL_CHAIN = [
  (process.env.GEMINI_IMAGE_MODEL || 'example-image-model'),
  (process.env.FABRICA_IMAGE_MODEL_ALT || 'example-image-model-alt'),
  (process.env.FABRICA_IMAGE_MODEL_EXTRA || 'example-image-model-extra'),
];
const MAX_REF_BYTES = 15 * 1024 * 1024;
const ASPECT_RATIOS = new Set(['9:16', '16:9', '3:4', '1:1']);
const MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 120_000;
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function sanitizeErrorText(raw, apiKey = '') {
  let text = String(raw || '');
  if (apiKey) {
    text = text.split(apiKey).join('[REDACTED]');
  }
  text = text
    .replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, '[REDACTED]')
    .replace(/\bsk-[0-9A-Za-z_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s"',}]+/gi, '$1[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 360) {
    text = `${text.slice(0, 357)}...`;
  }
  return text || 'Error desconocido al generar imagen con Gemini.';
}

function loadGeminiApiKey() {
  const fromEnv = (process.env.GEMINI_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  if (process.env.VOZ_CIRO_DISABLE_DOTENV === '1') return '';
  const envFile = process.env.FABRICA_DOTENV_PATH || path.join(REPO_ROOT, '.env');
  if (!fs.existsSync(envFile)) return '';
  try {
    const content = fs.readFileSync(envFile, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (key !== 'GEMINI_API_KEY') continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val.trim()) return val.trim();
    }
  } catch {
    return '';
  }
  return '';
}

function inferAspectRatio(role, prompt) {
  const combined = `${role || ''}\n${prompt || ''}`;
  if (/(?:9\s*:\s*16|1080\s*[x×]\s*1920|\bportada\b|\bvertical\b)/i.test(combined)) {
    return '9:16';
  }
  if (/(?:16\s*:\s*9|\blandscape\b|\bprop\s*atlas\b|\bcolumns\s*[x×]\s*rows\b)/i.test(combined)) {
    return '16:9';
  }
  if (/(?:3\s*:\s*4)/i.test(combined)) {
    return '3:4';
  }
  if (/(?:1\s*:\s*1|\bsquare\b|\bcuadrad[oa]\b)/i.test(combined)) {
    return '1:1';
  }
  return '1:1';
}

function readReferenceParts(referenceImages) {
  if (!Array.isArray(referenceImages) || referenceImages.length === 0) return [];
  const parts = [];
  for (const ref of referenceImages) {
    if (typeof ref !== 'string' || !ref.trim()) {
      throw new Error('Ruta de imagen de referencia inválida.');
    }
    const resolved = path.resolve(ref);
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new Error(`No existe la imagen de referencia: ${path.basename(resolved)}`);
    }
    if (!stat.isFile()) {
      throw new Error(`La referencia no es un archivo regular: ${path.basename(resolved)}`);
    }
    if (stat.size <= 0 || stat.size > MAX_REF_BYTES) {
      throw new Error(`La referencia excede el límite de 15 MB o está vacía: ${path.basename(resolved)}`);
    }
    const ext = path.extname(resolved).toLowerCase();
    const mimeType = MIME_BY_EXT[ext];
    if (!mimeType) {
      throw new Error(`Formato de imagen de referencia no soportado (${ext || 'sin extensión'}).`);
    }
    const data = fs.readFileSync(resolved).toString('base64');
    parts.push({ inlineData: { mimeType, data } });
  }
  return parts;
}

function extractImageBuffer(payload) {
  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : [];
  for (const candidate of candidates) {
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    for (const part of parts) {
      const inline = part?.inlineData || part?.inline_data;
      if (!inline || typeof inline.data !== 'string' || !inline.data.trim()) continue;
      const mime = String(inline.mimeType || inline.mime_type || 'image/png').toLowerCase();
      if (!mime.startsWith('image/')) continue;
      return {
        bytes: Buffer.from(inline.data, 'base64'),
        mimeType: mime,
      };
    }
  }
  return null;
}

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= PNG_SIGNATURE.length && buf.subarray(0, 8).equals(PNG_SIGNATURE);
}

function convertToPngFile(rawBytes, mimeType, pendingPngPath) {
  const ext = mimeType.includes('webp') ? '.webp' : mimeType.includes('jpeg') || mimeType.includes('jpg') ? '.jpg' : '.img';
  const srcPath = `${pendingPngPath}.src${ext}`;
  fs.writeFileSync(srcPath, rawBytes);
  const errors = [];
  try {
    // 1. macOS native /usr/bin/sips
    if (fs.existsSync('/usr/bin/sips')) {
      try {
        execFileSync('/usr/bin/sips', ['-s', 'format', 'png', srcPath, '--out', pendingPngPath], {
          stdio: ['ignore', 'ignore', 'pipe'],
          timeout: 30_000,
        });
        if (fs.existsSync(pendingPngPath) && isPngBuffer(fs.readFileSync(pendingPngPath))) {
          return;
        }
      } catch (err) {
        errors.push(`sips: ${err.message}`);
      }
    }

    // 2. ffmpeg fallback
    try {
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', srcPath, '-frames:v', '1', '-f', 'image2', '-c:v', 'png', pendingPngPath], {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 30_000,
      });
      if (fs.existsSync(pendingPngPath) && isPngBuffer(fs.readFileSync(pendingPngPath))) {
        return;
      }
    } catch (err) {
      errors.push(`ffmpeg: ${err.message}`);
    }

    // 3. Pillow fallback (.runtime/segmentation/bin/python or python3)
    const pyCandidates = [
      path.join(REPO_ROOT, '.runtime', 'segmentation', 'bin', 'python'),
      'python3',
    ];
    for (const pyBin of pyCandidates) {
      if (pyBin.startsWith('/') && !fs.existsSync(pyBin)) continue;
      try {
        execFileSync(
          pyBin,
          ['-c', 'import sys; from PIL import Image; Image.open(sys.argv[1]).save(sys.argv[2], format="PNG")', srcPath, pendingPngPath],
          { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000 },
        );
        if (fs.existsSync(pendingPngPath) && isPngBuffer(fs.readFileSync(pendingPngPath))) {
          return;
        }
      } catch (err) {
        errors.push(`${path.basename(pyBin)}: ${err.message}`);
      }
    }

    throw new Error(`No se pudo convertir la imagen (${mimeType}) a PNG (${errors.join('; ') || 'sin convertidor disponible'}).`);
  } finally {
    try {
      fs.unlinkSync(srcPath);
    } catch {}
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function requestModelImage({ baseUrl, model, apiKey, body, timeoutMs, retryBaseMs }) {
  const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let lastError = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastError = new Error(`Error de red/timeout en Gemini (${model}): ${err?.message || err}`);
      if (attempt + 1 < MAX_ATTEMPTS) {
        await sleep(retryBaseMs * (2 ** attempt));
        continue;
      }
      throw lastError;
    }

    if (response.status === 404) {
      return { notFound: true };
    }

    if (response.status === 429 || response.status >= 500) {
      const errBody = await response.text().catch(() => '');
      lastError = new Error(`Gemini HTTP ${response.status} (${model}): ${errBody.slice(0, 200)}`);
      if (attempt + 1 < MAX_ATTEMPTS) {
        await sleep(retryBaseMs * (2 ** attempt));
        continue;
      }
      throw lastError;
    }

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`Gemini HTTP ${response.status} (${model}): ${errBody.slice(0, 200)}`);
    }

    let json;
    try {
      json = await response.json();
    } catch (err) {
      throw new Error(`Respuesta JSON inválida de Gemini (${model}): ${err?.message || err}`);
    }

    const extracted = extractImageBuffer(json);
    if (!extracted) {
      throw new Error(`Gemini (${model}) no devolvió ninguna imagen inlineData en candidates.`);
    }
    return { notFound: false, ...extracted };
  }

  throw lastError || new Error(`Gemini (${model}) falló tras ${MAX_ATTEMPTS} intentos.`);
}

async function main() {
  let apiKey = '';
  let pendingPath = null;
  try {
    const rawInput = await readStdinText();
    let req;
    try {
      req = JSON.parse(rawInput || '{}');
    } catch {
      throw new Error('Entrada stdin JSON inválida.');
    }

    const prompt = typeof req.prompt === 'string' ? req.prompt.trim() : '';
    const role = typeof req.role === 'string' ? req.role.trim() : '';
    const outputPath = typeof req.outputPath === 'string' ? req.outputPath.trim() : '';
    const referenceImages = Array.isArray(req.referenceImages) ? req.referenceImages : [];

    if (!prompt) throw new Error('Falta el campo prompt.');
    if (!outputPath) throw new Error('Falta el campo outputPath.');
    const aspectRatio = req.aspectRatio === undefined ? inferAspectRatio(role, prompt) : req.aspectRatio;
    if (!ASPECT_RATIOS.has(aspectRatio)) throw new Error('Formato aspectRatio inválido.');

    apiKey = loadGeminiApiKey();
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY no configurada en el entorno ni en .env.');
    }

    const baseUrl = (process.env.FABRICA_GEMINI_API_BASE || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
    const explicitModel = (process.env.FABRICA_GEMINI_IMAGE_MODEL || '').trim();
    const modelChain = explicitModel ? [explicitModel] : DEFAULT_MODEL_CHAIN;
    const timeoutMs = Math.max(1000, Number(process.env.FABRICA_GEMINI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS);
    const retryBaseMs = Math.max(0, Number(process.env.FABRICA_GEMINI_RETRY_DELAY_MS ?? 1000));

    const refParts = readReferenceParts(referenceImages);
    const requestBody = {
      contents: [
        {
          role: 'user',
          parts: [...refParts, { text: prompt }],
        },
      ],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: { aspectRatio },
      },
    };

    let imageResult = null;
    for (const model of modelChain) {
      const outcome = await requestModelImage({
        baseUrl,
        model,
        apiKey,
        body: requestBody,
        timeoutMs,
        retryBaseMs,
      });
      if (outcome.notFound) {
        continue;
      }
      imageResult = outcome;
      break;
    }

    if (!imageResult) {
      throw new Error(`Ningún modelo de imagen Gemini estuvo disponible (404 en: ${modelChain.join(', ')}).`);
    }

    const resolvedOut = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    pendingPath = `${resolvedOut}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.pending.png`;

    if (isPngBuffer(imageResult.bytes)) {
      fs.writeFileSync(pendingPath, imageResult.bytes);
    } else {
      convertToPngFile(imageResult.bytes, imageResult.mimeType, pendingPath);
    }

    const fd = fs.openSync(pendingPath, 'r');
    const header = Buffer.alloc(8);
    try {
      const bytesRead = fs.readSync(fd, header, 0, 8, 0);
      if (bytesRead !== 8 || !header.equals(PNG_SIGNATURE)) {
        throw new Error('El archivo generado no tiene una firma PNG válida.');
      }
    } finally {
      fs.closeSync(fd);
    }

    fs.renameSync(pendingPath, resolvedOut);
    pendingPath = null;
  } catch (err) {
    process.stderr.write(`${sanitizeErrorText(err?.message || err, apiKey)}\n`);
    process.exitCode = 1;
  } finally {
    if (pendingPath) {
      try {
        fs.unlinkSync(pendingPath);
      } catch {}
    }
  }
}

await main();
