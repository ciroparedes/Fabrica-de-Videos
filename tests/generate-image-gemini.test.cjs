'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');

const REPO_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts/workflows/generate_image_gemini.mjs');
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeTinyPng() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.from([
    0, 211, 38, 28, 22, 19, 15,
    0, 243, 236, 221, 217, 167, 43,
  ]);
  return Buffer.concat([
    PNG_SIG,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeTinyJpeg(tmpDir) {
  const pngPath = path.join(tmpDir, 'src.png');
  const jpgPath = path.join(tmpDir, 'src.jpg');
  fs.writeFileSync(pngPath, makeTinyPng());
  if (fs.existsSync('/usr/bin/sips')) {
    execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', pngPath, '--out', jpgPath], { stdio: 'ignore' });
  } else {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', pngPath, jpgPath], { stdio: 'ignore' });
  }
  const buf = fs.readFileSync(jpgPath);
  assert.equal(buf[0], 0xff);
  assert.equal(buf[1], 0xd8);
  return buf;
}

function runScript(payload, env = {}) {
  return new Promise(resolve => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.GEMINI_API_KEY;
    delete cleanEnv.FABRICA_GEMINI_API_BASE;
    delete cleanEnv.FABRICA_GEMINI_IMAGE_MODEL;
    delete cleanEnv.FABRICA_DOTENV_PATH;
    cleanEnv.VOZ_CIRO_DISABLE_DOTENV = '1';
    cleanEnv.FABRICA_GEMINI_RETRY_DELAY_MS = '5';
    Object.assign(cleanEnv, env);

    const child = spawn(process.execPath, [SCRIPT], {
      cwd: REPO_ROOT,
      env: cleanEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => resolve({ status: code, stdout, stderr }));
    child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}

async function withMockServer(handler, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = null;
      try { jsonBody = JSON.parse(rawBody); } catch {}
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: jsonBody,
      });
      handler(req, res, jsonBody, requests.length);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl, requests);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('generate_image_gemini sends x-goog-api-key header, infers 9:16/16:9, attaches references, and falls back on 404', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-gemini-test-'));
  const tinyPng = makeTinyPng();
  const refPath = path.join(tmpDir, 'ref-ciro.png');
  fs.writeFileSync(refPath, tinyPng);

  try {
    // 1. Cover 9:16 + reference image + 404 fallback chain to 3rd model
    const coverOut = path.join(tmpDir, 'cover.png');
    await withMockServer((req, res) => {
      if (req.url.includes('example-image-model:generateContent') || req.url.includes('example-image-model-alt:generateContent')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Model not found' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ inlineData: { mimeType: 'image/png', data: tinyPng.toString('base64') } }],
          },
        }],
      }));
    }, async (baseUrl, requests) => {
      const res = await runScript({
        prompt: 'Genera 1 póster vertical 9:16 (1080x1920) manteniendo texto en franja segura central 3:4.',
        role: 'Diseñador Portada TikTok 3:4 (Intento 1)',
        referenceImages: [refPath],
        outputPath: coverOut,
      }, {
        GEMINI_API_KEY: 'sample-offline-key-8',
        FABRICA_GEMINI_API_BASE: baseUrl,
      });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(requests.length, 3);
      assert.match(requests[0].url, /\/v1beta\/models\/example-image-model:generateContent$/);
      assert.match(requests[1].url, /\/v1beta\/models\/example-image-model-alt:generateContent$/);
      assert.match(requests[2].url, /\/v1beta\/models\/example-image-model-extra:generateContent$/);
      for (const r of requests) {
        assert.equal(r.headers['x-goog-api-key'], 'sample-offline-key-8');
        assert.equal(r.url.includes('key='), false, 'API key must never be sent in URL query string');
        assert.equal(r.body.generationConfig.imageConfig.aspectRatio, '9:16');
        assert.deepEqual(r.body.generationConfig.responseModalities, ['IMAGE', 'TEXT']);
        assert.equal(r.body.contents[0].parts.length, 2);
        assert.equal(r.body.contents[0].parts[0].inlineData.mimeType, 'image/png');
        assert.equal(r.body.contents[0].parts[0].inlineData.data, tinyPng.toString('base64'));
      }
      const outBytes = fs.readFileSync(coverOut);
      assert.equal(outBytes.subarray(0, 8).equals(PNG_SIG), true);
      assert.equal(fs.readdirSync(tmpDir).some(f => f.includes('.pending')), false);
    });

    // 2. Prop Atlas 16:9 + JPEG->PNG conversion + explicit FABRICA_GEMINI_IMAGE_MODEL
    const tinyJpeg = makeTinyJpeg(tmpDir);
    const atlasOut = path.join(tmpDir, 'atlas.png');
    await withMockServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: {
            parts: [
              { text: 'Prop sheet generated.' },
              { inline_data: { mime_type: 'image/jpeg', data: tinyJpeg.toString('base64') } },
            ],
          },
        }],
      }));
    }, async (baseUrl, requests) => {
      const res = await runScript({
        prompt: 'Include a vertical tower in a crisp 16:9 landscape sheet with EXACTLY 3 columns x 2 rows on #D8DCE2.',
        role: 'Generador Prop Atlas 4A #1 (3x2)',
        aspectRatio: '16:9',
        referenceImages: [],
        outputPath: atlasOut,
      }, {
        GEMINI_API_KEY: 'sample-offline-key-9',
        FABRICA_GEMINI_API_BASE: baseUrl,
        FABRICA_GEMINI_IMAGE_MODEL: 'custom-flash-image-model',
      });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(requests.length, 1);
      assert.match(requests[0].url, /\/v1beta\/models\/custom-flash-image-model:generateContent$/);
      assert.equal(requests[0].body.generationConfig.imageConfig.aspectRatio, '16:9');
      const outBytes = fs.readFileSync(atlasOut);
      assert.equal(outBytes.subarray(0, 8).equals(PNG_SIG), true, 'JPEG response must be converted to real PNG');
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generate_image_gemini loads .env when allowed, respects VOZ_CIRO_DISABLE_DOTENV=1, retries 429, and redacts secrets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-gemini-env-'));
  const tinyPng = makeTinyPng();
  const dotenvPath = path.join(tmpDir, '.env');
  const secretKey = 'sample-offline-key-10';
  fs.writeFileSync(dotenvPath, `# comment\nGEMINI_API_KEY="${secretKey}"\n`, 'utf8');

  try {
    // 1. Respects VOZ_CIRO_DISABLE_DOTENV=1
    const disabled = await runScript({
      prompt: 'Simple square icon 1:1',
      role: 'Test',
      outputPath: path.join(tmpDir, 'disabled.png'),
    }, {
      VOZ_CIRO_DISABLE_DOTENV: '1',
      FABRICA_DOTENV_PATH: dotenvPath,
    });
    assert.equal(disabled.status, 1);
    assert.match(disabled.stderr, /GEMINI_API_KEY/);

    // 2. Loads .env when VOZ_CIRO_DISABLE_DOTENV is unset & retries transient 429
    let attemptCount = 0;
    const outOk = path.join(tmpDir, 'dotenv-ok.png');
    await withMockServer((req, res) => {
      attemptCount += 1;
      if (attemptCount === 1) {
        res.writeHead(429, { 'content-type': 'text/plain' });
        res.end('Rate limited');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: {
            parts: [{ inlineData: { mimeType: 'image/png', data: tinyPng.toString('base64') } }],
          },
        }],
      }));
    }, async (baseUrl, requests) => {
      const res = await runScript({
        prompt: 'Minimal square 1:1 badge',
        role: 'Badge',
        outputPath: outOk,
      }, {
        VOZ_CIRO_DISABLE_DOTENV: '0',
        FABRICA_DOTENV_PATH: dotenvPath,
        FABRICA_GEMINI_API_BASE: baseUrl,
      });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(requests.length, 2);
      assert.equal(requests[0].headers['x-goog-api-key'], secretKey);
      assert.equal(fs.readFileSync(outOk).subarray(0, 8).equals(PNG_SIG), true);
    });

    // 3. Redacts secrets if provider echoes key in error body
    await withMockServer((req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        error: { message: `Invalid key ${secretKey} with Bearer demo and sk-proj-99999999` },
      }));
    }, async baseUrl => {
      const res = await runScript({
        prompt: 'Test redaction',
        role: 'Test',
        outputPath: path.join(tmpDir, 'fail.png'),
      }, {
        GEMINI_API_KEY: secretKey,
        FABRICA_GEMINI_API_BASE: baseUrl,
      });
      assert.equal(res.status, 1);
      assert.equal(res.stderr.includes(secretKey), false, 'API key must be redacted from stderr');
      assert.equal(res.stderr.includes('supersecrettoken123'), false, 'Bearer token must be redacted');
      assert.equal(res.stderr.includes('sk-proj-99999999'), false, 'sk- token must be redacted');
      assert.match(res.stderr, /\[REDACTED\]/);
      assert.equal(fs.existsSync(path.join(tmpDir, 'fail.png')), false);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
