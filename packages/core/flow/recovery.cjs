'use strict';
const crypto = require('node:crypto');

function stripLeadingMentionForDigest(prompt, mention = '@personaje_ciro') {
  let text = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const custom = String(mention || '').replace(/^@+/, '').trim();
  const escapedCustom = custom ? custom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
  const patterns = [
    ...(escapedCustom ? [new RegExp(`^@?${escapedCustom}\\b\\s*`, 'i')] : []),
    /^@?personaje_ciro\b\s*/i,
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const re of patterns) {
      const next = text.replace(re, '').trim();
      if (next !== text) {
        text = next;
        changed = true;
      }
    }
  }
  return text;
}

function promptDigest(prompt, mention = '@personaje_ciro') {
  const text = stripLeadingMentionForDigest(prompt, mention);
  return text ? crypto.createHash('sha256').update(text).digest('hex') : null;
}

function projectIdentity(value, baseUrl) {
  try {
    const url = new URL(value);
    const allowedOrigins = [new URL(baseUrl).origin, 'https://flow.google.com', 'https://labs.google'];
    if (!allowedOrigins.includes(url.origin) || url.username || url.password) return null;
    return /\/project\/[\w-]+\/?$/.test(url.pathname) ? url.origin + url.pathname.replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}

// Only observable evidence. An anonymous spinner has no durable identity.
function tileKey(tile) {
  if (!tile) return null;
  const media = tile.tileId || tile.videoSrc || tile.imgSrc;
  if (media) return media;
  const digest = promptDigest(tile.dataPrompt || tile.scopedPrompt);
  return digest ? digest + ':' + (tile.createdAt || '') : null;
}

function creationTime(value) {
  if (/^\d{13}$/.test(value || '')) return Number(value);
  if (/^\d{10}$/.test(value || '')) return Number(value) * 1000;
  return Date.parse(value || '');
}

const LOCALIZED_MONTH_INDEX = Object.freeze({
  ene: 0, enero: 0, jan: 0, january: 0,
  feb: 1, febrero: 1, february: 1,
  mar: 2, marzo: 2, march: 2,
  abr: 3, abril: 3, apr: 3, april: 3,
  may: 4, mayo: 4,
  jun: 5, junio: 5, june: 5,
  jul: 6, julio: 6, july: 6,
  ago: 7, agosto: 7, aug: 7, august: 7,
  sep: 8, sept: 8, septiembre: 8, set: 8, setiembre: 8, september: 8,
  oct: 9, octubre: 9, october: 9,
  nov: 10, noviembre: 10, november: 10,
  dic: 11, diciembre: 11, dec: 11, december: 11,
});

function parseScopedPromptCalendarDayUtc(scopedPrompt) {
  const raw = String(scopedPrompt || '');
  if (!raw) return null;
  const isoMatch = raw.match(/(?:fecha\s+de\s+creaci[oó]n|created(?:\s+on)?)\s*:?\s*(\d{4})-(\d{2})-(\d{2})\b/i);
  if (isoMatch) {
    return Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }
  const esMatch = raw.match(
    /(?:fecha\s+de\s+creaci[oó]n\s*:?\s*)(\d{1,2})\s+(?:de\s+)?([a-záéíóú]{3,10})\.?\s+(?:de\s+)?(\d{4})\b/i,
  );
  if (esMatch) {
    const day = Number(esMatch[1]);
    const monthKey = esMatch[2].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const year = Number(esMatch[3]);
    const month = LOCALIZED_MONTH_INDEX[monthKey];
    if (month !== undefined && day >= 1 && day <= 31) {
      return Date.UTC(year, month, day);
    }
  }
  const enMatch = raw.match(
    /(?:created(?:\s+on)?\s*:?\s*)([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/i,
  );
  if (enMatch) {
    const monthKey = enMatch[1].toLowerCase();
    const day = Number(enMatch[2]);
    const year = Number(enMatch[3]);
    const month = LOCALIZED_MONTH_INDEX[monthKey];
    if (month !== undefined && day >= 1 && day <= 31) {
      return Date.UTC(year, month, day);
    }
  }
  return null;
}

function passesCoarseTemporalGuard(tile, reservedMs) {
  if (!Number.isFinite(reservedMs)) return true;
  if (tile?.createdAt != null) {
    const created = creationTime(tile.createdAt);
    return Number.isFinite(created) && created > reservedMs;
  }
  const cardDayUtc = parseScopedPromptCalendarDayUtc(tile?.scopedPrompt);
  if (cardDayUtc === null) return true;
  const reservedDate = new Date(reservedMs);
  const reservedDayUtc = Date.UTC(
    reservedDate.getUTCFullYear(),
    reservedDate.getUTCMonth(),
    reservedDate.getUTCDate(),
  );
  // In UTC-12..UTC, local calendar date can only be (UTC day - 1) when UTC hour < 12.
  const minAllowedDayUtc = reservedDate.getUTCHours() < 12 ? reservedDayUtc - 86_400_000 : reservedDayUtc;
  return cardDayUtc >= minAllowedDayUtc;
}

function canRecoverSubmission(attemptState) {
  const row = attemptState?.submissions?.find(item => item.attempt === attemptState.count);
  if (!row || row.observed?.validated || row.candidate || row.disposition) return null;
  // Terminal rejections, burned subtitles, duration mismatches, or dialogue failures cannot turn into valid takes later.
  if (
    [
      'FLOW_TILE_POLICY_REJECTED',
      'FLOW_TILE_REJECTED',
      'FLOW_BURNED_SUBTITLES',
      'FLOW_DURATION_MISMATCH',
      'FLOW_DIALOGUE_UNVERIFIED',
      'FLOW_DISQUALIFIED_CLIP',
    ].includes(attemptState.code)
  ) {
    return null;
  }
  return row;
}

// A visual substitution is a delivery decision, never proof of a rejected click.
// An uncertain send needs a fresh, complete negative lookup and explicit consent.
function canRetryPresenterAttempt(attempt, missingSend) {
  if (!attempt) return !missingSend;
  if (attempt.count !== 1) return false;
  const prior = attempt.submissions?.find(row => row.attempt === 1);
  if (!prior || prior.observed?.validated || prior.candidate || attempt.code === 'FLOW_TILE_POLICY_REJECTED') return false;
  if (attempt.outcome === 'uncertain') {
    return Boolean(missingSend && attempt.code === 'FLOW_SUBMIT_UNCERTAIN' &&
      prior.reservedAt === missingSend.reservedAt && prior.observed?.submitted &&
      !prior.tileId && !prior.disposition && !prior.observed.ready && !prior.observed.downloaded &&
      missingSend.checkedAt >= Date.parse(prior.reservedAt) + 300_000);
  }
  if (attempt.outcome !== 'settled') return false;
  return attempt.code === 'FLOW_TILE_REJECTED' ||
    ['rejected', 'duration_mismatch', 'burned_subtitles', 'dialogue_failed'].includes(prior.disposition);
}

function matchesRotatedTileTime(tile, reservedMs) {
  if (!Number.isFinite(reservedMs)) return false;
  // Date-only labels are in the browser's local time. Allow midnight crossings
  // during the original five-minute generation window, never a later replay.
  const latestMs = reservedMs + 300_000;
  if (tile.createdAt != null) {
    const created = creationTime(tile.createdAt);
    return created > reservedMs && created <= latestMs;
  }
  const day = parseScopedPromptCalendarDayUtc(tile.scopedPrompt);
  const localDay = ms => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return day === localDay(reservedMs) || day === localDay(latestMs);
}

function normalizeDialogueMatchText(value) {
  return String(value || '')
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function stripTrailingEllipsis(value) {
  return String(value || '').replace(/(?:\.\.\.|…)+$/g, '').trim();
}

// Keep reading previous episodes without changing their saved prompts or hashes.
const SCENE_TAG = /\[\s*(?:Escena|Scene)\s+(\d+)\s*(?:\/|\s+of\s+)\s*\d+\s*\]/gi;
function extractSceneTags(promptText) {
  return [...String(promptText || '').matchAll(SCENE_TAG)].map(m => Number(m[1]));
}

function hasConflictingSceneTag(promptText, expectedSceneNum) {
  const tags = extractSceneTags(promptText);
  return tags.some(num => num !== Number(expectedSceneNum));
}

function matchesSceneDialogue(promptText, scene, coreApi = null) {
  const normPrompt = normalizeDialogueMatchText(promptText);
  if (!normPrompt || !scene) return false;
  const tags = extractSceneTags(normPrompt);
  if (tags.length) {
    const uniq = new Set(tags);
    if (uniq.size > 1 || !uniq.has(Number(scene.scene))) return false;
  }
  const copyVariants = [];
  if (typeof coreApi?.formatFlowSpokenDialogue === 'function') {
    const formatted = normalizeDialogueMatchText(coreApi.formatFlowSpokenDialogue(scene.copy));
    if (formatted) copyVariants.push(formatted);
  }
  const rawCopy = normalizeDialogueMatchText(scene.copy);
  if (rawCopy && !copyVariants.includes(rawCopy)) copyVariants.push(rawCopy);
  if (!copyVariants.length) return false;

  // 1. Exact case-insensitive verbatim dialogue match
  if (copyVariants.some(copy => normPrompt.includes(copy))) return true;

  // 2. Truncated UI prompt fallback (live Google Flow cards may visually truncate after ~180 chars)
  const quotedMatch = normPrompt.match(/"([^"]{24,})(?:"|$)/);
  const quotedPrefix = quotedMatch ? stripTrailingEllipsis(quotedMatch[1]) : '';
  for (const copy of copyVariants) {
    if (quotedPrefix.length >= 24 && copy.startsWith(quotedPrefix)) return true;
    if (copy.length >= 32) {
      const head = copy.slice(0, Math.min(copy.length, 48)).trim();
      if (head.length >= 24 && normPrompt.includes(head)) return true;
    }
  }
  return false;
}

/**
 * Phase 1 (Broad Candidate Discovery, $0 in-memory):
 * Filters baseline/known/claimed tiles, checks coarse temporal & scene-tag compatibility,
 * and admits scopedPrompt prefix matches ONLY as unverified candidates requiring Gate 2A (`requiresFullPromptVerification: true`).
 * Never approves a scopedPrompt-only candidate directly for acceptance.
 */
function discoverRecoveryCandidates(
  scene,
  row,
  tiles,
  fullyScanned,
  coreApi = null,
  { knownProjectTileIds = null, claimedTileKeys = null, projectUrl = null } = {},
) {
  if (!scene || !row || !Array.isArray(tiles)) {
    return { candidates: [], waitingOnScan: false };
  }
  if (row.tileId) {
    const exact = tiles
      .filter(tile => tileKey(tile) && tile.tileId === row.tileId && !hasConflictingSceneTag(tile.dataPrompt || tile.scopedPrompt, scene.scene))
      .map(tile => ({
        tile,
        requiresFullPromptVerification: false,
        matchedBy: 'tileId',
      }));
    if (exact.length || !String(row.tileId).startsWith('asb:') || tiles.some(tile => tile.tileId === row.tileId)) {
      return { candidates: exact, waitingOnScan: false };
    }
    // The signed /asb/ thumbnail URL may rotate. Never relax a stable ID,
    // cross a project boundary or guess between two identical submissions.
    const previous = (scene.visualAttempt?.submissions || []).filter(item => item.attempt < row.attempt);
    if (!projectUrl || row.projectUrl !== projectUrl ||
        (row.attempt > 1 && !previous.length) ||
        previous.some(item => !item.promptSha256 || item.promptSha256 === row.promptSha256)) {
      return { candidates: [], waitingOnScan: false };
    }
  }
  if (!fullyScanned || !row.promptSha256) {
    return { candidates: [], waitingOnScan: !fullyScanned };
  }

  const excludedIds = new Set([
    ...(Array.isArray(row.baselineTileIds) ? row.baselineTileIds : []),
    ...(Array.isArray(row.knownProjectTileIds) ? row.knownProjectTileIds : []),
    ...(Array.isArray(row.priorAttemptTileIds) ? row.priorAttemptTileIds : []),
    ...(knownProjectTileIds ? [...knownProjectTileIds] : []),
  ]);
  const reservedMs = Date.parse(row.reservedAt || '');
  const candidates = [];

  for (const tile of tiles) {
    const key = tileKey(tile);
    if (!key) continue;
    if (claimedTileKeys?.has(key)) continue;
    if ((tile.tileId && excludedIds.has(tile.tileId)) || excludedIds.has(key)) continue;
    if (hasConflictingSceneTag(tile.dataPrompt || tile.scopedPrompt, scene.scene)) continue;
    if (row.tileId) {
      if (!tile.tileId || !matchesRotatedTileTime(tile, reservedMs)) continue;
      if (tile.dataPrompt && !extractSceneTags(tile.dataPrompt).includes(Number(scene.scene))) continue;
    } else if (!passesCoarseTemporalGuard(tile, reservedMs)) continue;

    if (tile.dataPrompt) {
      if (promptDigest(tile.dataPrompt, scene.flowSpec?.characterMention) === row.promptSha256) {
        candidates.push({
          tile,
          requiresFullPromptVerification: false,
          matchedBy: 'dataPromptSha256',
        });
      }
      continue;
    }

    if (tile.scopedPrompt) {
      if (matchesSceneDialogue(tile.scopedPrompt, scene, coreApi) ||
          extractSceneTags(tile.scopedPrompt).includes(Number(scene.scene))) {
        candidates.push({
          tile,
          requiresFullPromptVerification: true,
          matchedBy: 'scopedPromptCandidate',
        });
      }
    }
  }

  return { candidates, waitingOnScan: false };
}

/**
 * Gate 2A helper: validates that a full untruncated prompt restored from Flow's composer (`redo`)
 * cryptographically matches `row.promptSha256` and carries the expected scene tag.
 */
function verifyFullRestoredPromptMatch(restoredPrompt, scene, row) {
  const raw = String(restoredPrompt || '').trim();
  if (!raw || !row?.promptSha256) {
    return { ok: false, digest: null, sceneTagOk: false };
  }
  const digest = promptDigest(raw, scene?.flowSpec?.characterMention);
  const tags = extractSceneTags(raw);
  const expectedScene = Number(scene?.scene);
  const scaffoldExpectsTag = String(row.tileId).startsWith('asb:') ||
    extractSceneTags(scene?.promptScaffoldEn).length > 0;
  const sceneTagOk =
    !tags.some(num => num !== expectedScene) &&
    (!scaffoldExpectsTag || tags.includes(expectedScene));
  return {
    ok: Boolean(digest && digest === row.promptSha256 && sceneTagOk),
    digest,
    sceneTagOk,
  };
}

function matchRecoveryCard(scene, row, tiles, fullyScanned, coreApi = null) {
  const { candidates } = discoverRecoveryCandidates(scene, row, tiles, fullyScanned, coreApi);
  const matchedTiles = candidates.map(c => c.tile);
  return { tile: matchedTiles.length === 1 ? matchedTiles[0] : null, ambiguous: matchedTiles.length > 1 };
}

function summarizeGrid(snapshot) {
  return (snapshot?.tiles || []).slice(0, 100).map(tile => {
    const created = creationTime(tile.createdAt);
    return {
      tileId: tile.tileId ? String(tile.tileId).slice(0, 128) : null,
      ...(Number.isFinite(created) ? { createdAt: new Date(created).toISOString() } : {}),
      promptSha256: promptDigest(tile.dataPrompt || tile.scopedPrompt),
      state: tile.signal ? tile.signal.code.slice(5).toLowerCase() : tile.policyRejected ? 'rejected' : tile.hasReadyVideo ? 'ready' : tile.hasSpinner ? 'generating' : 'pending',
    };
  });
}

module.exports = {
  SCENE_TAG,
  canRecoverSubmission,
  canRetryPresenterAttempt,
  discoverRecoveryCandidates,
  extractSceneTags,
  matchRecoveryCard,
  matchesSceneDialogue,
  normalizeDialogueMatchText,
  parseScopedPromptCalendarDayUtc,
  passesCoarseTemporalGuard,
  projectIdentity,
  promptDigest,
  stripLeadingMentionForDigest,
  summarizeGrid,
  tileKey,
  verifyFullRestoredPromptMatch,
};
