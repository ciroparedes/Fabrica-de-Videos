import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import config from '../../core/config.cjs';
export {workspaceRoot} from './paths.mjs';
export const root = config.engineRoot;
export const python = config.python;
export const segmentationPython = config.segmentationPython;
export const ffmpeg = config.resolveMediaBinary('ffmpeg');
export const ffprobe = config.resolveMediaBinary('ffprobe');
export const env = { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', DO_NOT_TRACK: '1', PYTHONDONTWRITEBYTECODE: '1' };
export async function run(binary, args, { capture = false } = {}) {
    if (!existsSync(binary))
        throw new Error(`Local executable not found: ${binary}`);
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, { cwd: root, env, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
        let out = '', err = '';
        if (capture) {
            child.stdout.on('data', x => out += x);
            child.stderr.on('data', x => err += x);
        }
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve(out) : reject(new Error(`${path.basename(binary)} exited with ${code}: ${err.slice(-2500)}`)));
    });
}
export async function probe(file) { return JSON.parse(await run(ffprobe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { capture: true })); }
