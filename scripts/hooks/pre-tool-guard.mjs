#!/usr/bin/env node
// Unified Dual-Protocol PreToolUse Guardrail for Fábrica de Videos (Antigravity + Codex):
// Protect the delivery and the running coordinator as described in AGENTS.md.
// 1. ZERO visual inspection of output/final.mp4 (read_file/view_file/read)
// 2. ZERO ffmpeg frame extraction from final.mp4 into images
// 3. ZERO live edits to scripts/workflows/produce_episode.py during an active production run
//    (FABRICA_WORKFLOW_WORKER=1, FABRICA_ACTIVE_WORKFLOW_GUARD=1, or live PID in <proj>/.workflow.lock)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

const READ_TOOLS = new Set(['read_file', 'view_file', 'read']);
const SHELL_TOOLS = new Set(['run_command', 'bash', 'exec_command', 'shell', 'shell_command']);
const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'write',
  'edit',
]);

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function isActiveProductionRun(repoRoot) {
  if (
    process.env.FABRICA_WORKFLOW_WORKER === '1' ||
    process.env.FABRICA_ACTIVE_WORKFLOW_GUARD === '1'
  ) {
    return true;
  }
  const projectsRoot = path.resolve(
    process.env.FABRICA_PROJECTS_ROOT || path.join(repoRoot, 'projects'),
  );
  let entries;
  try {
    entries = fs.readdirSync(projectsRoot, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'episodes' || entry.name === 'studio-data') continue;
    const lockPath = path.join(projectsRoot, entry.name, '.workflow.lock');
    try {
      const ownerPath = `${lockPath}.owner.json`;
      const raw = fs.readFileSync(fs.existsSync(ownerPath) ? ownerPath : lockPath, 'utf8').trim();
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && isPidAlive(parsed.pid)) {
        return true;
      }
    } catch {
      // Missing, unreadable, or non-JSON lock file -> ignore.
    }
  }
  return false;
}

function normalizePath(val) {
  return String(val || '').replaceAll('\\', '/').trim();
}

function extractPathCandidates(args) {
  if (!args || typeof args !== 'object') return [];
  const keys = ['Path', 'AbsolutePath', 'TargetFile', 'path', 'file_path', 'filePath', 'target_file', 'file'];
  const out = [];
  for (const k of keys) {
    if (typeof args[k] === 'string' && args[k].trim()) {
      out.push(normalizePath(args[k]));
    }
  }
  return out;
}

function extractCommandString(args) {
  if (typeof args === 'string') return args;
  if (!args || typeof args !== 'object') return '';
  return String(args.CommandLine || args.command || args.cmd || '');
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
  } else if (value && typeof value === 'object') {
    for (const val of Object.values(value)) collectStrings(val, out);
  }
  return out;
}

function splitShellSegments(rawCmd, depth = 0) {
  const src = String(rawCmd || '');
  if (!src.trim() || depth > 4) return [];
  const segments = [];
  const nested = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed) segments.push(trimmed);
    buf = '';
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) {
      buf += ch;
      escaped = false;
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        buf += ch;
        escaped = true;
        continue;
      }
      if (ch === '$' && src[i + 1] === '(') {
        let parenDepth = 1;
        let j = i + 2;
        for (; j < src.length && parenDepth > 0; j += 1) {
          if (src[j] === '\\') {
            j += 1;
            continue;
          }
          if (src[j] === '(') parenDepth += 1;
          else if (src[j] === ')') parenDepth -= 1;
        }
        nested.push(src.slice(i + 2, Math.max(i + 2, j - 1)));
        buf += ' ';
        i = j - 1;
        continue;
      }
      if (ch === '`') {
        let j = i + 1;
        for (; j < src.length; j += 1) {
          if (src[j] === '\\') {
            j += 1;
            continue;
          }
          if (src[j] === '`') break;
        }
        nested.push(src.slice(i + 1, j));
        buf += ' ';
        i = j;
        continue;
      }
      buf += ch;
      if (ch === '"') inDouble = false;
      continue;
    }

    // Outside quotes
    if (ch === '\\') {
      if (src[i + 1] === '\n') {
        i += 1;
        continue;
      }
      buf += ch;
      escaped = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }
    if (ch === '#' && (buf.length === 0 || /\s$/.test(buf))) {
      while (i < src.length && src[i] !== '\n') i += 1;
      flush();
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      for (; j < src.length; j += 1) {
        if (src[j] === '\\') {
          j += 1;
          continue;
        }
        if (src[j] === '`') break;
      }
      nested.push(src.slice(i + 1, j));
      i = j;
      continue;
    }
    if (ch === '$' && src[i + 1] === '(') {
      flush();
      i += 1;
      continue;
    }
    if (ch === '\n' || ch === ';' || ch === '(' || ch === ')') {
      flush();
      continue;
    }
    if (ch === '&' || ch === '|') {
      flush();
      if (src[i + 1] === ch) i += 1;
      continue;
    }
    buf += ch;
  }
  flush();

  for (const seg of [...segments]) {
    const subshellMatch = seg.match(
      /^(?:env\s+[^\s]+\s+)*(?:\/usr\/bin\/env\s+)?(?:\/bin\/|\/usr\/bin\/)?(?:ba|z|da|k)?sh\s+-(?:[a-zA-Z]*c)\s+(['"])([\s\S]*)\1$/,
    );
    if (subshellMatch) {
      nested.push(subshellMatch[2]);
    }
  }
  for (const sub of nested) {
    segments.push(...splitShellSegments(sub, depth + 1));
  }
  return segments;
}

function segmentInspectsOrScrapesFinalMp4(segment) {
  if (!/(?:^|[\s"'=/\\])(?:output\/)?final\.mp4(?:$|[\s"':;,)])/i.test(segment)) {
    return false;
  }
  // Never allow ffmpeg/ffprobe/media-viewers on final.mp4 in any segment, regardless of sibling commands or comments
  if (/\b(?:ffmpeg|ffprobe|avconv|avprobe|qlmanage|sips|mpv|vlc|ffplay)\b/i.test(segment)) {
    return true;
  }
  // Never allow direct shell reading / byte dumping / copying of final.mp4
  if (/\b(?:cat|head|tail|less|more|xxd|hexdump|od|base64|strings|dd|cp|scp|open)\b/i.test(segment)) {
    return true;
  }
  if (/<\s*["']?[^\s"']*final\.mp4\b/i.test(segment)) {
    return true;
  }
  // Never allow inline script evaluation (-c / -e / --eval) touching final.mp4
  if (/\b(?:python3?|node|ruby|perl)\b[\s\S]*\s(?:-c|-e|--eval)\b/i.test(segment)) {
    return true;
  }
  return false;
}

function targetsProduceEpisodePath(targetPath) {
  return /(?:^|\/)(?:scripts\/workflows\/)?produce_episode\.py$/i.test(targetPath);
}

function applyPatchTargetsProduceEpisode(args) {
  const strings = collectStrings(args);
  for (const s of strings) {
    const normalized = s.replaceAll('\\', '/');
    if (
      /^\s*\*\*\*\s+(?:Update|Add|Delete)\s+File:[^\n]*produce_episode\.py\b/im.test(normalized) ||
      /^\s*\*\*\*\s+Move to:[^\n]*produce_episode\.py\b/im.test(normalized)
    ) {
      return true;
    }
  }
  let serialized = '';
  try {
    serialized = JSON.stringify(args || '').replaceAll('\\\\', '/');
  } catch {
    serialized = '';
  }
  return /\*\*\*\s+(?:Update|Add|Delete|Move to)(?:\s+File)?:(?:\\.|[^\\"\n])*produce_episode\.py\b/i.test(serialized);
}

function shellMutatesProduceEpisode(cmd) {
  if (!/\bproduce_episode\.py\b/i.test(cmd)) return false;
  if (/(?:>|>>)\s*["']?[^\s"'|;&]*produce_episode\.py\b/i.test(cmd)) return true;
  if (/\btee\b[^\n|;&]*produce_episode\.py\b/i.test(cmd)) return true;
  if (/\b(?:sed\s+(?:-[a-zA-Z]*i|--in-place)|perl\s+-[a-zA-Z]*i|ruby\s+-[a-zA-Z]*i|mv|cp|rm|truncate|patch)\b/i.test(cmd)) {
    return true;
  }
  if (/\bgit\s+(?:checkout|restore|apply|reset)\b/i.test(cmd)) {
    return true;
  }
  if (/\b(?:python3?|node)\b[^\n]*\s-(?:c|e)\b/i.test(cmd)) {
    return true;
  }
  return false;
}

function targetsFinalMp4(targetPath) {
  return /(?:^|\/)(?:output\/)?final\.mp4$/i.test(targetPath);
}

const finalVideoReason =
  'AGENTS.md prohíbe inspeccionar o extraer fotogramas de final.mp4. Usa la copia de trabajo de work/reviews/ o genera una con npm run fabrica -- render preview --project ID.';

function evaluateToolCall(toolName, args, repoRoot) {
  // Rule 1: Block reading final.mp4
  if (READ_TOOLS.has(toolName)) {
    const paths = extractPathCandidates(args);
    if (paths.some(targetsFinalMp4)) {
      return { decision: 'deny', reason: finalVideoReason };
    }
  }

  // Rule 2: Block ffmpeg/ffprobe/direct read inspection or frame scraping of final.mp4 per isolated shell segment
  if (SHELL_TOOLS.has(toolName)) {
    const cmd = extractCommandString(args);
    const segments = splitShellSegments(cmd);
    if (segments.some(segmentInspectsOrScrapesFinalMp4)) {
      return { decision: 'deny', reason: finalVideoReason };
    }
  }

  // Rule 3: Block live edits to produce_episode.py during active production run
  const workflowReason =
    'Según AGENTS.md, evita modificar scripts/workflows/produce_episode.py durante una corrida activa de producción.';

  if (WRITE_TOOLS.has(toolName)) {
    const paths = extractPathCandidates(args);
    if (paths.some(targetsProduceEpisodePath) && isActiveProductionRun(repoRoot)) {
      return { decision: 'deny', reason: workflowReason };
    }
  }

  if (toolName === 'apply_patch') {
    if (applyPatchTargetsProduceEpisode(args) && isActiveProductionRun(repoRoot)) {
      return { decision: 'deny', reason: workflowReason };
    }
  }

  if (SHELL_TOOLS.has(toolName)) {
    const cmd = extractCommandString(args);
    if (shellMutatesProduceEpisode(cmd) && isActiveProductionRun(repoRoot)) {
      return { decision: 'deny', reason: workflowReason };
    }
  }

  return { decision: 'allow' };
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  raw += chunk;
});
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(raw || '{}');
    const isAntigravity = Boolean(payload && typeof payload === 'object' && payload.toolCall && typeof payload.toolCall === 'object');
    const isCodex = !isAntigravity && Boolean(payload && typeof payload === 'object' && typeof payload.tool_name === 'string');

    if (isCodex) {
      const toolName = String(payload.tool_name || '').toLowerCase();
      const args = payload.tool_input ?? {};
      const verdict = evaluateToolCall(toolName, args, REPO_ROOT);
      if (verdict.decision === 'deny') {
        process.stderr.write(`${verdict.reason}\n`);
        process.exitCode = 2;
      }
      return;
    }

    const toolName = String(payload?.toolCall?.name || '').toLowerCase();
    const args = payload?.toolCall?.args || {};
    const verdict = evaluateToolCall(toolName, args, REPO_ROOT);
    process.stdout.write(`${JSON.stringify(verdict)}\n`);
  } catch {
    if (!/"tool_name"\s*:/.test(raw)) {
      process.stdout.write(`${JSON.stringify({ decision: 'allow' })}\n`);
    }
  }
});
