const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise the actual parser without booting a server or loading credentials.
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const parserSource = source.slice(source.indexOf('function extractPcmFloat('), source.indexOf('function encodeWavBuf('));
const parse = vm.runInNewContext(`${parserSource}; extractPcmFloat`, { Buffer, SR: 24000 });

function wav({ rate = 24000, channels = 1, samples = [0, 32767, -32768], junk = false } = {}) {
  const format = Buffer.alloc(24);
  format.write('fmt '); format.writeUInt32LE(16, 4); format.writeUInt16LE(1, 8);
  format.writeUInt16LE(channels, 10); format.writeUInt32LE(rate, 12);
  format.writeUInt32LE(rate * channels * 2, 16); format.writeUInt16LE(channels * 2, 20); format.writeUInt16LE(16, 22);
  const data = Buffer.alloc(8 + samples.length * 2);
  data.write('data'); data.writeUInt32LE(samples.length * 2, 4);
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2 + 8));
  const noise = Buffer.alloc(12); noise.write('JUNK'); noise.writeUInt32LE(4, 4); noise.write('data', 8);
  const payload = Buffer.concat(junk ? [format, noise, data] : [format, data]);
  const header = Buffer.alloc(12); header.write('RIFF'); header.writeUInt32LE(payload.length + 4, 4); header.write('WAVE', 8);
  return Buffer.concat([header, payload]);
}

test('WAV chunk parsing ignores the word data inside metadata', () => {
  assert.deepEqual(Array.from(parse(wav({ junk: true }))), [0, 32767 / 32768, -1]);
});
test('wrong rate or channels cannot masquerade as exact 24 kHz scene duration', () => {
  assert.throws(() => parse(wav({ rate: 48000 })), /24 kHz/);
  assert.throws(() => parse(wav({ channels: 2 })), /mono/);
});
test('missing samples and truncated payloads are rejected', () => {
  assert.throws(() => parse(wav({ samples: [] })), /muestras PCM/);
  assert.throws(() => parse(wav().subarray(0, 47)), /incompleto/);
});
test('non-WAV data cannot enter timing or rendering', () => {
  assert.throws(() => parse(Buffer.from('not a RIFF WAV audio file')), /WAV válido/);
});
