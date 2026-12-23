'use strict';
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../projects.cjs');
const accounts = require('./accounts.cjs');
const { FLOW_PRESENTER_SPEC } = require('./profile.cjs');
const {
  resolveFlowPaths,
  readFlowState,
  writeFlowState,
  acquireFlowLock,
  readFlowDoctorState: inspectProfile,
} = require('./state.cjs');
const {
  assertValidMp4File,
  activeCooldowns,
  clearSessionCooldown,
  evaluateCooldownBlock,
  computePacingDelayMs,
  PAUSE_BY_CODE,
  generationOnly,
  primarySignal,
  recordCooldown,
  canRetryRejectedVideo,
} = require('./policy.cjs');
const { sleep, launchFlowBrowser } = require('./cdp.cjs');
const {
  canRecoverSubmission,
  canRetryPresenterAttempt,
  discoverRecoveryCandidates,
  extractSceneTags,
  matchRecoveryCard,
  matchesSceneDialogue,
  projectIdentity,
  promptDigest,
  summarizeGrid,
  tileKey,
  verifyFullRestoredPromptMatch,
} = require('./recovery.cjs');
const {
  FLOW_BASE_URL,
  FLOW_LOGIN_URL,
  dismissOverlays,
  inspectPageSecurityAndAccount,
  isFlowWorkspaceUrl,
  verifyActiveAccount,
  ensureDedicatedFlowProject,
  waitForFlowProjectHydrated,
  setupSessionVideoMode,
  inspectVideoConfiguration,
  assertSavedCharacterChip,
  setExactSceneDuration,
  clearComposerState,
  assertComposerEmpty,
  assertSupportPrompt,
  bindSavedCharacterChip,
  probeSavedCharacter,
  appendPromptText,
  flowPageAlert,
  waitForSubmitButtonReady,
  listVideoTilesSnapshot,
  scanAllProjectTileIds,
  readVideoTilePrompt,
  readFullRestoredTilePrompt,
  downloadTopVideoTileMp4,
} = require('./page-driver.cjs');

function stripLeadingCharacterMention(promptScaffoldEn, mention = '@personaje_ciro') {
  const raw = String(promptScaffoldEn || '').trim();
  if (raw.toLowerCase().startsWith(mention.toLowerCase())) {
    return raw.slice(mention.length).trim();
  }
  return raw;
}

const DEFAULT_MAX_CONCURRENT_SCENES = 4;
const FATAL_FLOW_ERRORS = new Set([
  'FLOW_CHALLENGE_BLOCKED',
  'FLOW_WRONG_ACCOUNT',
  'FLOW_ACCOUNT_UNVERIFIED',
  ...PAUSE_BY_CODE.keys(),
  'FLOW_COMPOSER_OCCUPIED',
  'FLOW_CHARACTER_NOT_BOUND',
  'FLOW_MODEL_UNAVAILABLE',
]);

const FLOW_TRANSPORT_ERRORS = new Set(['FLOW_BROWSER_CLOSED', 'FLOW_BROWSER_UNAVAILABLE', 'FLOW_PROFILE_IN_USE']);
const FLOW_VISUAL_PROVIDER_BLOCKERS = new Set([...FLOW_TRANSPORT_ERRORS,
  'FLOW_CHROME_MISSING', 'FLOW_COMPOSER_MISSING', 'FLOW_DAILY_QUOTA_EXHAUSTED',
  'FLOW_OVERLAY_BLOCKED', 'FLOW_SETTINGS_POPOVER_UNAVAILABLE', 'FLOW_CONFIGURATION_MISMATCH',
]);
const FLOW_SAFE_PRE_SUBMIT_FAILURES = new Set([
  'FLOW_DURATION_UNAVAILABLE', 'FLOW_ASPECT_MISMATCH', 'FLOW_CONTROL_DISABLED',
  'FLOW_SELECTOR_NOT_FOUND', 'FLOW_PROMPT_VERIFICATION_FAILED', 'FLOW_SUBMIT_NOT_READY',
]);
const FLOW_PROVIDER_BLOCKERS = new Set([
  ...FATAL_FLOW_ERRORS, ...FLOW_VISUAL_PROVIDER_BLOCKERS, ...FLOW_SAFE_PRE_SUBMIT_FAILURES,
  'FLOW_GENERATION_TIMEOUT', 'FLOW_NOT_STARTED', 'FLOW_LOCK_BUSY',
]);

function flowProviderBlocker(error, id) {
  return FLOW_PROVIDER_BLOCKERS.has(error.code) &&
    (error.code !== 'FLOW_LOCK_BUSY' || ![`flow.run:${id}`, `flow.collect:${id}`].includes(error.activeAction));
}

const FLOW_DOWNLOAD_FAILURES = new Set(['FLOW_DOWNLOAD_FAILED', 'FLOW_INVALID_CONTAINER']);

async function scrollFlowGrid(page, { reset = false } = {}) {
  return page.evaluate((toTop) => {
    const vp = document.querySelector('cdk-virtual-scroll-viewport');
    if (!vp) return false;
    const previous = Number(vp.scrollTop || 0);
    if (toTop) vp.scrollTop = 0;
    else if (previous + vp.clientHeight + 20 < vp.scrollHeight) {
      vp.scrollTop = previous + Math.max(1, Math.floor(vp.clientHeight * 0.7));
    }
    return Math.abs(Number(vp.scrollTop || 0) - previous) > 2;
  }, reset);
}

function typeFlowTransportError(error) {
  if (error?.code || !error?.message) return error;
  if (/^(Conexión CDP cerrada\.|No hay conexión CDP activa para ejecutar|No se encontró ninguna pestaña disponible en la sesión CDP)|\b(?:Inspected target navigated or closed|Target closed|Session with given id not found)\b/i.test(error.message)) {
    error.code = 'FLOW_BROWSER_CLOSED';
  } else if (/^(Timeout (?:conectando WebSocket CDP|CDP \()|Error en WebSocket CDP|Chrome no expuso el puerto CDP|CDP Target\.attachToTarget no devolvió sessionId)/.test(error.message)) {
    error.code = 'FLOW_BROWSER_UNAVAILABLE';
  }
  return error;
}

function computeSha256File(filePath, coreApi) {
  if (coreApi && typeof coreApi.fileHash === 'function') {
    return coreApi.fileHash(filePath);
  }
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function atomicSaveClipFirst(srcPath, destPath, expectedSha256, coreApi) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${crypto.randomUUID()}.pending`;
  try {
    fs.copyFileSync(srcPath, tmpPath);
    const actualSha = computeSha256File(tmpPath, coreApi);
    if (actualSha !== expectedSha256) {
      throw new Error(`El hash SHA-256 del MP4 guardado no coincide (${actualSha} vs ${expectedSha256}).`);
    }
    fs.renameSync(tmpPath, destPath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
  return destPath;
}

function compactFlowStatusSummary(rawFlow) {
  if (!rawFlow || typeof rawFlow !== 'object') return rawFlow;
  if (!Array.isArray(rawFlow.scenes)) return rawFlow;
  return {
    status: rawFlow.status,
    message: rawFlow.message,
    ...(rawFlow.progress ? { progress: rawFlow.progress } : {}),
    ...(rawFlow.diagnostic ? { diagnostic: rawFlow.diagnostic } : {}),
    scenes: rawFlow.scenes.map((s) => ({
      scene: s.scene,
      duration: s.duration,
      ...(s.flowDurationSec && s.flowDurationSec !== s.duration ? { flowDurationSec: s.flowDurationSec } : {}),
      status: s.status,
      attempt: s.attempt ?? null,
      file: s.file ?? null,
      ...(s.missingCode ? { missingCode: s.missingCode, missingReason: s.missingReason } : {}),
    })),
  };
}

function recordBinding(state, overrides, issue = null) {
  state.account.bindingCheck = {
    checkedAt: new Date((overrides.nowFn || Date.now)()).toISOString(),
    verified: !issue, issue,
  };
}

function handleDriverCooldownError(err, state, overrides = {}) {
  if (!err || err._cooldownRecorded) return;
  const now = (overrides.nowFn || Date.now)();
  const signedOut = err.cooldownReason === 'sesion' || err.code === 'FLOW_AUTH_REQUIRED';
  const accessError = signedOut || [
    'FLOW_ACCOUNT_UNVERIFIED', 'FLOW_WRONG_ACCOUNT', 'FLOW_CHALLENGE_BLOCKED',
    'FLOW_COMPOSER_MISSING', 'FLOW_CHARACTER_NOT_BOUND',
  ].includes(err.code);
  const editorError = ['FLOW_COMPOSER_MISSING', 'FLOW_CHARACTER_NOT_BOUND'].includes(err.code);
  if (!signedOut && editorError && (err.verifiedEmail || state.account.verifiedEmail) === state.account.expectedEmail) {
    if (err.verifiedEmail) {
      Object.assign(state.account, {
        sessionStatus: 'ready', verifiedEmail: err.verifiedEmail, lastVerifiedAt: new Date(now).toISOString(),
        editorVerified: err.code !== 'FLOW_COMPOSER_MISSING', characterCiroVerified: false, configurationCheck: null,
      });
    } else if (err.code === 'FLOW_COMPOSER_MISSING') {
      state.account.editorVerified = state.account.characterCiroVerified = false;
      state.account.configurationCheck = null;
    }
    recordBinding(state, overrides, err.code);
    clearSessionCooldown(state, now);
  } else if (accessError) {
    Object.assign(state.account, {
      sessionStatus: signedOut ? 'expired' : err.code === 'FLOW_WRONG_ACCOUNT' ? 'wrong_account' : 'unverified',
      verifiedEmail: null, lastVerifiedAt: null, characterCiroVerified: false, editorVerified: false,
      bindingCheck: null, configurationCheck: null,
    });
    if (signedOut) {
      recordCooldown(state, 'sesion', { now, message: err.message });
    } else if (['FLOW_WRONG_ACCOUNT', 'FLOW_CHARACTER_NOT_BOUND', 'FLOW_COMPOSER_MISSING'].includes(err.code)) {
      clearSessionCooldown(state, now);
    }
  } else if (PAUSE_BY_CODE.has(err.code)) {
    for (const signal of err.otherSignals || []) {
      if (PAUSE_BY_CODE.has(signal.code)) recordCooldown(state, PAUSE_BY_CODE.get(signal.code), { ...signal, now });
    }
    const cd = recordCooldown(state, PAUSE_BY_CODE.get(err.code), {
      now, message: err.message, retryAfterMs: err.retryAfterMs, renewalAt: err.renewalAt,
    });
    err.until = cd.until;
    err.source = cd.source;
  } else {
    return;
  }
  err._cooldownRecorded = true;
  writeFlowState(state, overrides);
}

function checkSignal(signal, collecting = false) {
  if (signal && !(collecting && generationOnly(signal.code))) {
    throw Object.assign(new Error(signal.message), signal);
  }
}

function assertPageHealthyAndCheckSnapAlerts(secCheck, snap, collecting = false) {
  const status = secCheck?.status || snap?.pageSecurityStatus || 'ok';
  const signal = collecting && generationOnly(snap?.signal?.code) ? null : snap?.signal;
  checkSignal(flowPageAlert(status, signal));
}

function matchSceneFromTilePrompt(promptText, candidateScenes, coreApi, totalSubmittedInRound = 0) {
  if (!Array.isArray(candidateScenes) || candidateScenes.length === 0) return null;
  const raw = String(promptText || '');
  const normWs = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const normPrompt = normWs(raw);

  // Prefer the dialogue when it is visible.
  if (normPrompt) {
    const copyMatches = candidateScenes.filter((s) => matchesSceneDialogue(normPrompt, s, coreApi));
    if (copyMatches.length === 1) return copyMatches[0];
  }

  // A visible prefix can identify the scene even if Flow truncates the dialogue.
  const tags = new Set(extractSceneTags(normPrompt));
  if (tags.size) {
    if (tags.size !== 1 || /"[^"]{24,}"/.test(normPrompt)) return null;
    return candidateScenes.find(scene => tags.has(Number(scene.scene))) || null;
  }

  // Single-clip batch without a tag.
  if (totalSubmittedInRound === 1 && candidateScenes.length === 1) {
    return candidateScenes[0];
  }
  return null;
}

// Support and presenter cards can share an editor and a nominal scene number.
// A sole stable id is sufficient if the live card only has a generated title,
// but never override a visible, contradictory prompt, even on recovery.
function compatibleCard(tile, scene) {
  const prompt = tile.dataPrompt || tile.scopedPrompt || tile.text;
  const shot = /\[Shot [a-f0-9]{16}\]/.exec(prompt || '')?.[0];
  if (shot) return scene.supportMarker === shot;
  return !scene.supportMarker || (!tile.dataPrompt && !extractSceneTags(prompt).length);
}

function matchSubmittedTile(tile, submitted, coreApi) {
  const prompt = tile.dataPrompt || tile.scopedPrompt || tile.text;
  const key = tileKey(tile);
  const candidates = submitted.filter((scene) => {
    const track = scene.submitIdentity;
    return track && key && !track.baseline.has(key) && compatibleCard(tile, scene);
  });
  const byId = tile.tileId && candidates.find((scene) => scene.submitIdentity.tileId === tile.tileId);
  const tagged = new Set(extractSceneTags(prompt));
  if (tagged.size > 1 || (byId && tagged.size && !tagged.has(Number(byId.scene)))) return null;
  const byPrompt = matchSceneFromTilePrompt(prompt, candidates, coreApi);
  if (byId && byPrompt && Number(byId.scene) !== Number(byPrompt.scene)) return null;
  // A tag for a scene outside the current wave rules out a coincidental substring match.
  if (byPrompt && tagged.size && !tagged.has(Number(byPrompt.scene))) return null;
  return byId || (byPrompt && !byPrompt.submitIdentity.tileId ? byPrompt : null);
}

/**
 * After clicking Generate (`arrow_forward`), wait just a few seconds until the new card
 * spawns in the project grid. A missing card makes the click uncertain.
 */
async function awaitBurstCardSpawn(
  page,
  { beforeSnap, notStartedTimeoutMs = 45000, nowFn = Date.now, sleepFn = sleep, trackedScene = null, coreApi, observe = null },
) {
  const baseline = new Set((beforeSnap?.tiles || []).map(tileKey).filter(Boolean));
  const beforeCount = Number(beforeSnap?.rawTileCount ?? beforeSnap?.tiles?.length ?? 0);
  const beforeScrollHeight = Number(beforeSnap?.scrollHeight ?? 0);
  const submittedAt = nowFn();

  while (nowFn() - submittedAt < notStartedTimeoutMs) {
    await sleepFn(300);
    if (page._sleepFn) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    // Single-eval poll: security + alerts + tile snapshot in one CDP round-trip
    const snap = await listVideoTilesSnapshot(page, { maxTiles: 100 });
    const newTiles = snap.tiles.filter(tile => {
      const key = tileKey(tile);
      return key ? !baseline.has(key) : Boolean(tile.signal);
    });
    const spawned = newTiles.length === 1 ? newTiles[0] : null;
    observe?.(snap, { tileId: spawned?.tileId || null, baseline });
    assertPageHealthyAndCheckSnapAlerts(null, snap);
    const grewScroll = beforeScrollHeight > 0 && Number(snap.scrollHeight || 0) > beforeScrollHeight + 40;
    if (newTiles.length || snap.rawTileCount > beforeCount || grewScroll) {
      for (const tile of newTiles) checkSignal(tile.signal);
      if (trackedScene) {
        const submitIdentity = { tileId: null, baseline };
        const current = { ...trackedScene, submitIdentity };
        const expected = newTiles.filter(tile => matchSubmittedTile(tile, [current], coreApi));
        if (expected.length === 1) return { baseline, tileId: expected[0].tileId || null };
        if (!expected.length && spawned?.tileId) {
          const identified = { ...current, submitIdentity: { baseline, tileId: spawned.tileId } };
          if (matchSubmittedTile(spawned, [identified], coreApi)) return identified.submitIdentity;
        }
        continue;
      }
      return spawned || snap.tiles[0] || null;
    }
  }

  throw Object.assign(
    new Error(`SinEmpezar: la tarjeta no apareció en Google Flow tras ${Math.round(notStartedTimeoutMs / 1000)}s.`),
    { code: 'FLOW_NOT_STARTED' },
  );
}

/**
 * Wait until all cards submitted in the current burst finish generating in parallel.
 * Supports ANY batch size (including 7+ scenes inside cdk-virtual-scroll-viewport) without fixed 6-card caps.
 */
async function awaitBurstGenerationComplete(
  page,
  {
    expectedCount,
    generationTimeoutMs = 300000,
    collecting = false,
    matchTile = null,
    onProgress = null,
    nowFn = Date.now,
    sleepFn = sleep,
  },
) {
  const startedWaitAt = nowFn();
  while (nowFn() - startedWaitAt < generationTimeoutMs) {
    await sleepFn(600);
    if (page._sleepFn) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    // Single-eval poll: security + alerts + visible tiles
    const snap = await listVideoTilesSnapshot(page, { maxTiles: 100 });
    assertPageHealthyAndCheckSnapAlerts(null, snap, collecting);
    const currentTiles = matchTile ? snap.tiles.filter(matchTile) : snap.tiles;
    for (const tile of currentTiles) checkSignal(tile.signal, collecting);

    const rejected = (tile) => tile.policyRejected || (matchTile && tile.policyForbidsRetry);
    const countPending = (tiles) =>
      tiles.filter((t) => t.hasSpinner || (!t.hasReadyVideo && !rejected(t) && !t.signal)).length;
    const activeSpinners = countPending(currentTiles);
    const settledTiles = currentTiles.filter((t) => !t.hasSpinner && (t.hasReadyVideo || rejected(t)));
    const identity = (t) => matchTile ? Number(matchTile(t)?.scene) : tileKey(t);
    const settledKeys = new Set(settledTiles.map(identity));
    const settledCount = matchTile ? settledKeys.size : settledTiles.length;
    const readyCount = settledTiles.filter((t) => t.hasReadyVideo).length;

    if (typeof onProgress === 'function') {
      onProgress({ readyCount, settledCount, activeSpinners });
    }

    if (activeSpinners === 0 && settledCount >= expectedCount) {
      return snap;
    }

    // For virtualized grids with more clips than visible viewport (e.g., 7+ scenes or compact viewport),
    // scroll top-to-bottom once top cards settle to confirm zero hidden spinners remain.
    if (activeSpinners === 0 && settledCount > 0 && settledCount < expectedCount) {
      const seenSettledKeys = settledKeys;
      let anyHiddenPending = false;
      for (let step = 0; step < 10; step += 1) {
        const didScroll = await page
          .evaluate(() => {
            const vp = document.querySelector('cdk-virtual-scroll-viewport');
            if (!vp) return false;
            const prevTop = Number(vp.scrollTop || 0);
            if (prevTop + vp.clientHeight + 20 >= vp.scrollHeight) return false;
            vp.scrollTop = Math.min(vp.scrollHeight, prevTop + Math.max(400, Math.floor(vp.clientHeight * 0.7)));
            return Number(vp.scrollTop || 0) > prevTop + 2;
          })
          .catch(() => false);
        if (!didScroll) break;
        await sleepFn(150);
        const subSnap = await listVideoTilesSnapshot(page, { maxTiles: 100 });
        assertPageHealthyAndCheckSnapAlerts(null, subSnap, collecting);
        const subTiles = matchTile ? subSnap.tiles.filter(matchTile) : subSnap.tiles;
        for (const tile of subTiles) checkSignal(tile.signal, collecting);
        if (countPending(subTiles) > 0) {
          anyHiddenPending = true;
          break;
        }
        for (const t of subTiles) {
          if (!t.hasSpinner && (t.hasReadyVideo || rejected(t))) {
            seenSettledKeys.add(identity(t));
          }
        }
      }
      await page
        .evaluate(() => {
          const vp = document.querySelector('cdk-virtual-scroll-viewport');
          if (vp && vp.scrollTop > 0) vp.scrollTop = 0;
        })
        .catch(() => {});
      if (!anyHiddenPending && seenSettledKeys.size >= expectedCount) {
        return snap;
      }
    }
  }

  throw Object.assign(
    new Error(`Timeout (${Math.round(generationTimeoutMs / 1000)}s) esperando que terminen los clips en Google Flow.`),
    { code: 'FLOW_GENERATION_TIMEOUT' },
  );
}

function isGoogleAuthUrl(rawUrl) {
  const u = String(rawUrl || '').toLowerCase();
  return (
    u.includes('accounts.google.') ||
    u.includes('gds.google.') ||
    u.includes('accounts.youtube.') ||
    /\/servicelogin|\/signin\/|\/accountchooser|\/checkcookie/i.test(u)
  );
}

async function requireFlowSession(browser) {
  if (!(await browser.readAuthCookies()).authenticated) {
    throw Object.assign(new Error('Falta iniciar sesión en Google Flow. Usa "npm run fabrica -- flow login".'),
      { code: 'FLOW_AUTH_REQUIRED' });
  }
}

// The same read-only access check is used for login, diagnostics and real production.
// The saved URL is a navigation hint only. Every visit must confirm the account and Ciro.
async function openPresenterWorkspace(page, state, overrides, { projectUrl, currentUrl } = {}) {
  const baseUrl = overrides.flowBaseUrl || FLOW_BASE_URL;
  const custom = overrides.wsEndpoint || overrides.launchBrowser || overrides.flowBaseUrl;
  const preferredCharacterProjectUrl = state.workspaces.characterProjectUrl ||
    (custom || overrides.accountId !== accounts.PRIMARY ? null : '');
  const access = await ensureDedicatedFlowProject(page, projectUrl, {
    baseUrl, expectedEmail: state.account.expectedEmail, preferredCharacterProjectUrl, currentUrl,
  });
  Object.assign(state.account, {
    verifiedEmail: access.verifiedEmail, sessionStatus: 'ready',
    lastVerifiedAt: new Date((overrides.nowFn || Date.now)()).toISOString(),
    editorVerified: true, characterCiroVerified: true,
  });
  if (state.workspaces.characterProjectUrl !== access.url) {
    state.account.configurationCheck = null;
    state.account.bindingCheck = null;
  }
  state.workspaces.characterProjectUrl = access.url;
  clearSessionCooldown(state, (overrides.nowFn || Date.now)());
  return access.url;
}

// Access and production settings are independent: a valid Google session
// should never be invalidated solely because the selected profile differs.
async function checkVideoSettings(page, state, overrides, durationSec = null) {
  const checkedAt = new Date((overrides.nowFn || Date.now)()).toISOString();
  try {
    const configuration = await inspectVideoConfiguration(page, { durationSec });
    state.account.configurationCheck = { checkedAt, configuration, issue: null };
  } catch (err) {
    state.account.configurationCheck = {
      checkedAt, configuration: err.configuration || null, issue: err.code || 'FLOW_SETTINGS_POPOVER_UNAVAILABLE',
    };
    if (durationSec !== null) throw err;
  }
}

// Best effort, on the open page just before its normal close. A slow or
// incomplete menu must never invalidate a take or erase an earlier reading.
async function refreshCreditBalance(page, state, overrides) {
  const now = overrides.nowFn || Date.now;
  if (activeCooldowns(state.pacing, now()).length) return;
  let timer;
  try {
    const details = await Promise.race([
      verifyActiveAccount(page, state.account.expectedEmail, {
        baseUrl: overrides.flowBaseUrl || FLOW_BASE_URL, withCredits: true,
      }),
      new Promise(resolve => { timer = setTimeout(resolve, 1500); }),
    ]);
    if (details?.remaining != null) {
      state.account.creditBalance = { remaining: details.remaining, checkedAt: new Date(now()).toISOString() };
    }
  } catch {
    // Session health and generation results are determined by the normal workflow.
  } finally {
    clearTimeout(timer);
  }
}

async function verifyPresenterSetup(page, state, overrides) {
  try {
    await probeSavedCharacter(page);
    recordBinding(state, overrides);
  } catch (err) {
    if (!['FLOW_CHARACTER_NOT_BOUND', 'FLOW_COMPOSER_OCCUPIED'].includes(err.code)) throw err;
    recordBinding(state, overrides, err.code);
  }
  await checkVideoSettings(page, state, overrides);
  await refreshCreditBalance(page, state, overrides);
}

// Both tries are before reservation and the only Submit click. Rebuild the
// composer once if Flow loses the entity while attaching it or pasting text.
async function preparePresenterPrompt(page, state, overrides, body, requiredSubstrings, durationSec) {
  for (let pass = 0; pass < 2; pass++) {
    try {
      await clearComposerState(page);
      const binding = await bindSavedCharacterChip(page);
      const diagnostics = {};
      await appendPromptText(page, body, { requiredSubstrings, diagnostics });
      await checkVideoSettings(page, state, overrides, durationSec);
      await assertSavedCharacterChip(page, binding.characterName, binding.entityId);
      recordBinding(state, overrides);
      return { ...binding, ...diagnostics };
    } catch (err) {
      if (err.code !== 'FLOW_CHARACTER_NOT_BOUND' || pass) throw err;
      await dismissOverlays(page);
    }
  }
}

async function prepareSupportPrompt(page, body, durationSec) {
  await assertComposerEmpty(page);
  const diagnostics = {};
  await appendPromptText(page, body, { requiredSubstrings: [body], diagnostics });
  await inspectVideoConfiguration(page, { durationSec });
  await assertSupportPrompt(page, body);
  return diagnostics;
}

/**
 * Launch visible Chrome (no headless) for user-driven Google login on the dedicated profile.
 */
async function loginFlowAccount({ email, accountId, timeoutSec = 300, overrides = {} } = {}) {
  overrides = accounts.accountOptions(accountId ?? overrides.accountId, overrides);
  if (email && String(email).trim().toLowerCase() !== overrides.defaultEmail) {
    throw Object.assign(new Error('Registra ese correo en su propio perfil antes de iniciar sesión.'),
      { code: 'FLOW_WRONG_ACCOUNT', statusCode: 409 });
  }
  const release = acquireFlowLock('flow.login', overrides);
  try {
    const paths = resolveFlowPaths(overrides);
    const targetEmail = String(email || paths.defaultEmail).trim().toLowerCase();
    const state = readFlowState({ ...overrides, defaultEmail: targetEmail });
    state.account.expectedEmail = targetEmail;

    const browser = await (overrides.launchBrowser || launchFlowBrowser)({
      profileDir: paths.profileDir,
      chromeExecutable: paths.chromeExecutable,
      headless: false,
      initialUrl: overrides.loginUrl || FLOW_LOGIN_URL,
      windowWidth: 1120,
      windowHeight: 860,
      wsEndpoint: overrides.wsEndpoint || null,
    });

    try {
      const nowFn = overrides.nowFn || Date.now;
      const sleepFn = overrides.sleepFn || sleep;
      const startedAtMs = nowFn();
      const makeBrowserClosedError = (cause = null) =>
        Object.assign(
          new Error(
            `La ventana de Google Chrome se cerró antes de completar el inicio de sesión para ${targetEmail}.`,
          ),
          { code: 'FLOW_BROWSER_CLOSED', cause: cause || undefined },
        );
      const isBrowserDisconnected = (err = null) =>
        Boolean(
          browser?.conn?.closed ||
            (browser?.child && browser.child.exitCode !== null) ||
            /Conexi[oó]n CDP cerrada|No hay conexi[oó]n CDP activa/i.test(String(err?.message || '')),
        );

      const deadline = startedAtMs + Math.max(15, Number(timeoutSec) || 300) * 1000;
      const flowTargetUrl = overrides.flowBaseUrl || FLOW_BASE_URL;
      const chooserRedirectedEmails = new Set();
      let page = null;
      let verified = null;
      let navigatedToFlow = false;
      let sawOpenPageTarget = false;
      let lastTransientErr = null;

      while (nowFn() < deadline) {
        if (isBrowserDisconnected()) {
          throw makeBrowserClosedError(lastTransientErr);
        }

        try {
          let openPages = null;
          if (typeof browser.listPageTargets === 'function') {
            openPages = await browser.listPageTargets();
            if (openPages.length > 0) {
              sawOpenPageTarget = true;
            } else if (sawOpenPageTarget || nowFn() - startedAtMs >= 3000) {
              await sleepFn(250);
              const confirmPages = await browser.listPageTargets();
              if (confirmPages.length === 0) {
                throw makeBrowserClosedError(lastTransientErr);
              }
              openPages = confirmPages;
              sawOpenPageTarget = true;
            }
          }

          const cookieCheck = await browser.readAuthCookies();
          if (cookieCheck.authenticated) {
            const primaryTarget = openPages?.find(tab => isFlowWorkspaceUrl(tab.url, flowTargetUrl))
              || openPages?.find(tab => isGoogleAuthUrl(tab.url)) || openPages?.[0];
            const onFlowTab = primaryTarget ? isFlowWorkspaceUrl(primaryTarget.url, flowTargetUrl) : false;
            const onGoogleAuthTab = primaryTarget ? isGoogleAuthUrl(primaryTarget.url) : false;

            if (!onFlowTab && onGoogleAuthTab) {
              await sleepFn(1000);
              continue;
            }

            if (page && primaryTarget?.targetId && page.targetId && page.targetId !== primaryTarget.targetId) {
              await page.detach?.();
              page = null;
            }
            if (!page) {
              page = await browser.attachPage(primaryTarget?.targetId ? { targetId: primaryTarget.targetId } : undefined);
              if (overrides.sleepFn) page._sleepFn = overrides.sleepFn;
            }

            if (onFlowTab) {
              navigatedToFlow = true;
            } else if (!navigatedToFlow) {
              await page.goto(flowTargetUrl);
              navigatedToFlow = true;
            }

            verified = await verifyActiveAccount(page, targetEmail, { baseUrl: flowTargetUrl });
            break;
          }
        } catch (stepErr) {
          if (stepErr?.code === 'FLOW_BROWSER_CLOSED' || (PAUSE_BY_CODE.has(stepErr?.code) && stepErr.code !== 'FLOW_AUTH_REQUIRED')) {
            throw stepErr;
          }
          if (isBrowserDisconnected(stepErr)) {
            throw makeBrowserClosedError(stepErr);
          }
          lastTransientErr = stepErr;
          if (stepErr?.code === 'FLOW_WRONG_ACCOUNT') {
            const wrongKey = String(stepErr.activeEmail || 'unknown').toLowerCase();
            if (page && !chooserRedirectedEmails.has(wrongKey)) {
              chooserRedirectedEmails.add(wrongKey);
              navigatedToFlow = false;
              const chooserUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(flowTargetUrl)}&Email=${encodeURIComponent(targetEmail)}`;
              await page.goto(chooserUrl).catch(() => {});
            }
          } else if (
            page &&
            /target closed|no target with given id|session with given id not found|inspected target navigated or closed/i.test(
              String(stepErr?.message || ''),
            )
          ) {
            page = null;
            navigatedToFlow = false;
          }
        }

        await sleepFn(1000);
      }

      if (!verified) {
        if (lastTransientErr?.code === 'FLOW_WRONG_ACCOUNT') {
          throw lastTransientErr;
        }
        const detail = lastTransientErr?.message ? ` (${lastTransientErr.message})` : '';
        throw Object.assign(
          new Error(`Tiempo agotado (${timeoutSec}s) esperando inicio de sesión en Google Flow para ${targetEmail}.${detail}`),
          { code: 'FLOW_LOGIN_TIMEOUT', cause: lastTransientErr || undefined },
        );
      }

      await openPresenterWorkspace(page, state, overrides, { currentUrl: verified.href });
      await verifyPresenterSetup(page, state, overrides);
      writeFlowState(state, overrides);

      return {
        ok: true,
        accountId: overrides.accountId,
        email: state.account.verifiedEmail,
        sessionStatus: state.account.sessionStatus,
        profileDir: paths.profileDir,
        liveVerified: true,
      };
    } catch (error) {
      handleDriverCooldownError(error, state, overrides);
      throw error;
    } finally {
      await browser.close();
    }
  } finally {
    release();
  }
}

function readFlowDoctorState(overrides = {}) {
  return inspectProfile(accounts.accountOptions(overrides.accountId, overrides));
}

async function inspectFlowAccount({ accountId, verifyLive = false, headed = false, overrides = {} } = {}) {
  overrides = accounts.accountOptions(accountId ?? overrides.accountId, overrides);
  if (!verifyLive) {
    return inspectProfile(overrides);
  }
  const release = acquireFlowLock('flow.verify', overrides);
  try {
    const paths = resolveFlowPaths(overrides);
    const state = readFlowState(overrides);
    let browser;
    try {
      browser = await (overrides.launchBrowser || launchFlowBrowser)({
        profileDir: paths.profileDir,
        chromeExecutable: paths.chromeExecutable,
        headless: !headed,
        initialUrl: 'about:blank',
        windowWidth: 800,
        windowHeight: 1000,
        wsEndpoint: overrides.wsEndpoint || null,
      });
      await requireFlowSession(browser);
      const page = await browser.attachPage();
      if (overrides.sleepFn) page._sleepFn = overrides.sleepFn;
      await openPresenterWorkspace(page, state, overrides);
      await verifyPresenterSetup(page, state, overrides);
      writeFlowState(state, overrides);
      return { ...inspectProfile(overrides), liveVerified: true };
    } catch (err) {
      typeFlowTransportError(err);
      handleDriverCooldownError(err, state, overrides);
      throw err;
    } finally {
      await browser?.close();
    }
  } finally {
    release();
  }
}

/**
 * Execute Stage 3 (`flow run --project <id>`) with Google AI Ultra Safe Waves (`4 + N`),
 * Save-First persistence, live 2-tier hybrid dialogue verification (`wav2vec2` -> `faster-whisper`),
 * and selective Save-Best retry (max 1 retry per failed scene).
 */
const FLOW_ANTI_SUBTITLES_REINFORCEMENT_EN =
  'No captions, no subtitles, no on-screen text, no typography anywhere in frame.';

function execFilePromise(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { maxBuffer: 8 * 1024 * 1024, ...options }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function ensureVisionShotsBinary(coreApi) {
  if (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1') return null;
  const workspaceRoot = coreApi?.cfg?.root || core.cfg.root;
  const studioRoot = coreApi?.cfg?.studioRoot || core.cfg.studioRoot || path.join(workspaceRoot, 'apps/studio');
  const swiftScript = path.join(studioRoot, 'scripts/vision-shots.swift');
  if (!fs.existsSync(swiftScript)) return null;
  const swiftBytes = fs.readFileSync(swiftScript);
  const sha12 = crypto.createHash('sha256').update(swiftBytes).digest('hex').slice(0, 12);
  const visionCacheDir = path.join(workspaceRoot, '.runtime/vision');
  const binaryPath = path.join(visionCacheDir, `vision-shots-${sha12}`);
  if (fs.existsSync(binaryPath)) return binaryPath;
  fs.mkdirSync(visionCacheDir, { recursive: true });
  const tmpBinary = `${binaryPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const compiled = await execFilePromise('xcrun', ['swiftc', '-O', swiftScript, '-o', tmpBinary], { timeout: 60000 });
    if (compiled.code !== 0 || !fs.existsSync(tmpBinary)) return null;
    fs.chmodSync(tmpBinary, 0o755);
    fs.renameSync(tmpBinary, binaryPath);
    return binaryPath;
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tmpBinary, { force: true });
    } catch {}
  }
}

async function inspectClipBurnedSubtitles(videoPath, { coreApi } = {}) {
  if (!videoPath || !fs.existsSync(videoPath)) return null;
  const bin = await ensureVisionShotsBinary(coreApi);
  if (!bin) return null;
  const res = await execFilePromise(bin, ['--ocr-subtitles', path.resolve(videoPath)], { timeout: 15000 });
  if (res.code !== 0 || !res.stdout.trim()) return null;
  try {
    const parsed = JSON.parse(res.stdout.trim());
    if (!parsed || typeof parsed !== 'object') return null;
    const hits = Number(parsed.hits ?? parsed.hitCount ?? 0);
    return {
      ok: Boolean(parsed.ok),
      burnedInSubtitles: Boolean(parsed.burnedInSubtitles),
      hits,
      hitCount: hits,
      samples: Array.isArray(parsed.samples) ? parsed.samples : [],
    };
  } catch {
    return null;
  }
}

// A spoken run must have reliable observations for multiple words. A missing
// face, covered mouth or gap in the aligned speech breaks the run. This only
// detects a held closed mouth, not phoneme-level synchronization.
function summarizeLipMotion(speechFrames, samples) {
  const frames = new Map(samples.map(s => [Math.round((s.atMs - 50) / 100), s]));
  let run = [], longest = [], openings = 0;
  const usable = [];
  const spread = (list, key) => Math.max(...list.map(s => s[key])) - Math.min(...list.map(s => s[key]));
  for (const { atMs, wordIndex } of speechFrames) {
    const sample = frames.get(Math.round((atMs - 50) / 100));
    if (!sample || Math.abs(sample.atMs - atMs) > 40 || !Number.isFinite(sample.aperture) ||
        !Number.isFinite(sample.width)) {
      run = [];
      continue;
    }
    usable.push(sample);
    if (sample.aperture >= 0.05) {
      openings++;
      run = [];
      continue;
    }
    if (run.length && atMs - run.at(-1).atMs > 210) run = [];
    run.push({ ...sample, atMs, wordIndex });
    while (spread(run, 'aperture') > 0.022 || spread(run, 'width') > 0.035) run.shift();
    if (run.length > longest.length && run[0].wordIndex !== wordIndex) longest = [...run];
  }
  const spanMs = longest.length ? longest.at(-1).atMs - longest[0].atMs : 0;
  const held = longest.length >= 9 && spanMs >= 900;
  return {
    status: held ? 'static' : openings >= 3 && spread(usable, 'aperture') > 0.04 ? 'moving' : 'inconclusive',
    spokenSamples: speechFrames.length, usableSamples: usable.length, spanMs,
    ...(speechFrames.length ? { spokenSpanMs: speechFrames.at(-1).atMs - speechFrames[0].atMs + 100 } : {}),
    ...(held ? { startMs: longest[0].atMs, endMs: longest.at(-1).atMs,
      apertureRange: Number(spread(longest, 'aperture').toFixed(4)) } : {}),
  };
}

async function inspectClipLipMotion(videoPath, speechFrames, { coreApi } = {}) {
  const bin = await ensureVisionShotsBinary(coreApi);
  if (!bin || !speechFrames.length) return summarizeLipMotion(speechFrames, []);
  const times = speechFrames.map(item => item.atMs).join(',');
  const res = await execFilePromise(bin, ['--lip-motion', path.resolve(videoPath), times], { timeout: 12000 });
  const samples = res.code === 0 ? JSON.parse(res.stdout) : [];
  return summarizeLipMotion(speechFrames, samples);
}

function scoreFlowDialogueAudit(audit) {
  if (audit?.lipMotion?.status === 'static') return -Infinity;
  if (!audit || audit.dialogue === 'not_checked') return 500;
  if (audit.dialogue === 'verified') return 1000;
  if (audit.dialogue === 'no_speech') return -100;
  const cov = typeof audit.coverageRatio === 'number' ? audit.coverageRatio : 0;
  const omittedCount = Array.isArray(audit.omittedWords) ? audit.omittedWords.length : Number(audit.omittedCount || 0);
  const repeatedCount = Array.isArray(audit.repeatedSpans) ? audit.repeatedSpans.length : 0;
  const tailPenalty = audit.tailTruncated ? 40 : 0;
  const stutterPenalty = repeatedCount * 25 + (audit.dialogue === 'stutter_detected' && repeatedCount === 0 ? 25 : 0);
  return Math.round(cov * 100) - tailPenalty - stutterPenalty - omittedCount * 8;
}

function scoreFlowMultimodalAttempt(audit, ocrRes, scene) {
  if (ocrRes?.burnedInSubtitles) return -Infinity;
  const base = scoreFlowDialogueAudit(audit);
  if (!scene?.direction || audit?.dialogue !== 'verified') return base;
  // Prefer observed articulation and a cadence that needs less retiming.
  const measured = audit.lipMotion?.status === 'moving' ? 3 : 0;
  const span = audit.lipMotion?.spokenSpanMs / 1000;
  const target = scene.direction.spokenSec;
  const fit = span > 0 && target > 0 ? target / (target + Math.abs(span - target)) : 0;
  return base + measured + fit + (Number(audit.minWindow3Score) || 0);
}

function needsDialogueRetry(audit) {
  if (audit?.lipMotion?.status === 'static') return true;
  if (!audit || audit.dialogue === 'not_checked') return false;
  if (audit.dialogue === 'no_speech' || audit.dialogue === 'stutter_detected') return true;
  if (audit.tailTruncated) return true;
  if (Array.isArray(audit.repeatedSpans) && audit.repeatedSpans.length > 0) return true;
  const omittedCount = Array.isArray(audit.omittedWords) ? audit.omittedWords.length : Number(audit.omittedCount || 0);
  if (typeof audit.coverageRatio === 'number' && audit.coverageRatio < 0.93) return true;
  if (typeof audit.minWordScore === 'number' && audit.minWordScore < 0.30 && (omittedCount > 0 || (typeof audit.coverageRatio === 'number' && audit.coverageRatio < 0.96))) {
    return true;
  }
  if (audit.dialogue === 'verified') return false;
  if (omittedCount >= 3) return true;
  if (typeof audit.wordCountRatio === 'number' && audit.wordCountRatio < 0.88) return true;
  return false;
}

function isDialogueGateFailed(audit) {
  if (audit?.lipMotion?.status === 'static') return true;
  if (!audit || !audit.dialogue || audit.dialogue === 'not_checked') return false;
  if (audit.dialogue === 'no_speech' || audit.dialogue === 'stutter_detected') return true;
  if (audit.tailTruncated) return true;
  if (Array.isArray(audit.repeatedSpans) && audit.repeatedSpans.length > 0) return true;
  const omittedCount = Array.isArray(audit.omittedWords) ? audit.omittedWords.length : Number(audit.omittedCount || 0);
  if (audit.dialogue === 'verified') {
    if (omittedCount > 0) return true;
    if (typeof audit.coverageRatio === 'number' && audit.coverageRatio < 0.88) return true;
    if (typeof audit.wordCountRatio === 'number' && audit.wordCountRatio < 0.88) return true;
    return false;
  }
  return needsDialogueRetry(audit);
}

function resolveDialogueRetryReason(audit) {
  if (audit?.lipMotion?.status === 'static') return 'no_lip_motion';
  if (audit?.tailTruncated) return 'tail_truncated';
  if (audit?.dialogue === 'stutter_detected' || (Array.isArray(audit?.repeatedSpans) && audit.repeatedSpans.length > 0)) {
    return 'stutter_or_repetition';
  }
  return 'internal_omission';
}

function pendingVisualAttempt(scene, attempt) {
  if (attempt?.code) return { scene, code: attempt.code, reason: attempt.reason, fallbackEligible: true };
  if (attempt?.outcome === 'uncertain') {
    return { scene, code: 'FLOW_SUBMIT_UNCERTAIN', reason: 'Flow no confirmó el resultado del envío anterior.', fallbackEligible: true };
  }
  if (Number(attempt?.count) >= 2) {
    return { scene, code: 'FLOW_ATTEMPTS_EXHAUSTED', reason: 'Se agotaron los dos intentos de esta escena en Flow.', fallbackEligible: true };
  }
  return null;
}

async function runProjectFlow(projectId, options = {}) {
  if (!options.dryRun && (process.env.FABRICA_WORKFLOW_REUSE_MEDIA === '1' || process.env.FABRICA_WORKFLOW_WORKER === '1')) {
    throw Object.assign(new Error('WORKFLOW_FLOW_DISABLED: Solo el grafo activo puede solicitar clips nuevos en Google Flow.'),
      {code: 'WORKFLOW_FLOW_DISABLED'});
  }
  return accounts.runForProject(projectId, options, runInProfile);
}

async function runInProfile(
  projectId,
  {
    scene = null,
    verifyDialogue = undefined,
    verifySubtitles = undefined,
    antiSubtitles = false,
    headed = false,
    dryRun = false,
    allFlow = false,
    visualFallback = true,
    collectOnly = false,
    retryPresenter = false,
    notStartedTimeoutMs = 45000,
    generationTimeoutMs = 300000,
    maxConcurrent = null,
    onPhaseCStart = null,
    onSceneRegistered = null,
    keepWorkerWarm = false,
    supportJob = null,
    overrides = {},
  } = {},
) {
  if (collectOnly && !visualFallback) throw new Error('La recuperación requiere la solicitud de producción de Flow.');
  if (retryPresenter && (!visualFallback || collectOnly || antiSubtitles || allFlow || scene !== null || verifyDialogue === false)) {
    throw new Error('La recuperación de Ciro solo admite el plan selectivo original y su comprobación de diálogo.');
  }
  const coreApi = supportJob || overrides.core || core;
  const fatal = (err) => FATAL_FLOW_ERRORS.has(err?.code) || (visualFallback && FLOW_VISUAL_PROVIDER_BLOCKERS.has(err?.code));
  let phaseCNotified = false;
  const invokeSafeCallback = (fn, ...args) => {
    if (typeof fn !== 'function') return;
    try {
      const res = fn(...args);
      if (res && typeof res.catch === 'function') res.catch(() => {});
    } catch {}
  };
  const notifyPhaseCStart = () => {
    if (phaseCNotified) return;
    phaseCNotified = true;
    invokeSafeCallback(onPhaseCStart, { projectId });
  };

  let ctx = coreApi.context(projectId);
  if (coreApi.voiceStatus(ctx) !== 'ready') {
    throw new Error('Completa la etapa 1 (voz vigente lista) antes de ejecutar Flow.');
  }
  const requestObj = visualFallback
    ? coreApi.prepareFlow(projectId, { visualFallback: true, allFlow, dryRun: dryRun || collectOnly, ...(retryPresenter ? { retryPresenter } : {}) })
    : allFlow ? coreApi.prepareFlow(projectId, { allFlow: true }) : coreApi.prepareFlow(projectId);
  ctx = coreApi.context(projectId);
  const hasVisualPlan = Object.hasOwn(requestObj, 'flowStorySha256');
  if (retryPresenter && (!hasVisualPlan || requestObj.storyPartition?.presenterVersion !== 1)) {
    throw new Error('Falta el plan original de Ciro para la recuperación.');
  }
  if (collectOnly && ctx.manifest?.flow?.visualPlan && !hasVisualPlan) {
    throw new Error('La revisión de Flow ya no corresponde a la historia y la voz vigentes.');
  }

  const requestedSceneNum = scene !== null && scene !== undefined ? Number(scene) : null;
  if (requestedSceneNum !== null && (!Number.isInteger(requestedSceneNum) || requestedSceneNum < 1)) {
    throw new Error('El parámetro --scene debe ser un entero positivo.');
  }

  const allScenes = (requestObj.scenes || []).filter((s) => s && s.needsFlow !== false);
  if (requestedSceneNum !== null && !allScenes.some((s) => Number(s.scene) === requestedSceneNum)) {
    throw new Error(`La escena ${requestedSceneNum} no existe en el proyecto ${projectId}.`);
  }

  const recoveryRows = new Map();
  const montageReady = visualFallback && coreApi.montageStatus?.(ctx) === 'ready';
  const retryScene = retryPresenter && process.env.FABRICA_FLOW_RETRY_UNCERTAIN_SCENE;
  const targetScenes = allScenes.filter((s) => {
    if (retryScene && String(s.scene) !== retryScene) return false;
    if (requestedSceneNum !== null && Number(s.scene) !== requestedSceneNum) return false;
    if (retryPresenter && (!s.visualFallback || s.status !== 'missing_video')) return false;
    const candidate = retryPresenter && s.visualAttempt?.submissions?.find(row =>
      row.attempt === s.visualAttempt.count && row.observed?.validated && row.candidate && !row.disposition);
    const submission = candidate || (visualFallback && canRecoverSubmission(s.visualAttempt));
    if (submission && (retryPresenter || collectOnly || ((s.status !== 'ready' || requestedSceneNum !== null) && (!s.visualFallback || !montageReady)))) recoveryRows.set(Number(s.scene), submission);
    if (retryPresenter) {
      // Unknown failures are recover-only. A missing video by itself never
      // authorizes another click after a crash, timeout or policy rejection.
      return Boolean(submission) || (s.visualAttempt
        ? canRetryPresenterAttempt(s.visualAttempt)
        : FLOW_PROVIDER_BLOCKERS.has(s.visualFallback.code));
    }
    if (collectOnly) return Boolean(submission) || (s.status === 'pending' && !s.visualAttempt?.submissions?.length);
    if (visualFallback && s.visualFallback) return recoveryRows.has(Number(s.scene));
    return recoveryRows.has(Number(s.scene)) || s.status !== 'ready';
  });
  const visualSummary = visualFallback ? {
    visualFallbackScenes: requestObj.visualFallbackScenes || allScenes.filter((s) => s.visualFallback).map((s) => s.visualFallback),
    flowOutcome: requestObj.flowOutcome || 'pending',
    ...(requestObj.flowBlocker ? { flowBlocker: requestObj.flowBlocker } : {}),
  } : {};

  if (dryRun) {
    const doctorState = inspectProfile(overrides);
    return {
      ok: true,
      dryRun: true,
      projectId,
      revision: requestObj.revision,
      account: {
        expectedEmail: doctorState.expectedEmail,
        sessionStatus: doctorState.sessionStatus,
      },
      background: requestObj.background || null,
      ...visualSummary,
      totalScenes: allScenes.length,
      targetScenes: targetScenes.map((s) => ({
        scene: s.scene,
        durationSec: s.duration,
        status: s.status,
        ...(s.hookCameraPreset ? { hookCameraPreset: s.hookCameraPreset } : {}),
        flowSpec: s.flowSpec,
      })),
    };
  }

  if (allScenes.length === 0) {
    return {
      ok: true,
      skippedAll: true,
      zeroFlowRequired: true,
      projectId,
      revision: requestObj.revision,
      completedScenes: [],
      ...(collectOnly ? { candidateScenes: [] } : {}),
      pendingScenes: [],
      ...visualSummary,
      message: 'Episodio 100% Modo: visual (0 clips requeridos en Google Flow).',
    };
  }

  if (targetScenes.length === 0) {
    return {
      ok: true,
      skippedAll: true,
      projectId,
      revision: requestObj.revision,
      completedScenes: [],
      ...(collectOnly ? { candidateScenes: [] } : {}),
      pendingScenes: [],
      ...visualSummary,
      message: collectOnly ? 'No hay envíos vigentes de Flow pendientes de recuperar.' : visualSummary.visualFallbackScenes?.length
        ? 'Ya están resueltos los clips disponibles y los tramos de cobertura visual.'
        : 'Todos los clips solicitados de Google Flow ya están registrados y vigentes.',
    };
  }

  const telemetryApi = coreApi.telemetry || null;
  const completedScenes = [];
  const candidateScenes = [];
  const pendingScenes = [];
  const flowScope = hasVisualPlan ? {
    revision: requestObj.revision, inputHash: requestObj.inputHash, storySha256: requestObj.flowStorySha256,
    ...(retryPresenter ? { retryPresenter: true } : {}),
  } : null;
  const nowFn = overrides.nowFn || Date.now;
  const runStartMs = nowFn();
  const baseUrl = overrides.flowBaseUrl || FLOW_BASE_URL;
  let saveDiagnostic = async () => {};
  const noteSubmission = (scene, attempt, phase, details) => {
    if (visualFallback) coreApi.noteFlowVisualAttempt?.(projectId, {
      scene, attempt, phase, at: new Date(nowFn()).toISOString(), details, ...flowScope,
    });
  };
  let flowStepHandle = null;
  const resolveAuditWorker = () => {
    if (overrides.phoneticWorker) return overrides.phoneticWorker;
    const workerPath = path.join(coreApi.cfg?.studioRoot || core.cfg.studioRoot, 'lib/phonetic-align-worker.cjs');
    return require(workerPath);
  };
  let phoneticWorkerTouched = false;
  let phoneticLeaseHeld = false;
  const releasePhoneticWorkerResources = () => {
    if (phoneticLeaseHeld) {
      phoneticLeaseHeld = false;
      try {
        resolveAuditWorker().releasePhoneticWorkerLease?.();
      } catch {}
    }
    if (phoneticWorkerTouched && !keepWorkerWarm) {
      phoneticWorkerTouched = false;
      try {
        resolveAuditWorker().shutdownPhoneticWorker?.();
      } catch {}
    }
  };
  const timing = {
    bootMs: 0,
    phaseAMs: 0,
    phaseBMs: 0,
    phaseCMs: 0,
    interWavePauseMs: 0,
    interWavePausesMs: [],
    interSubmitPausesMs: [],
    dialogueAuditMs: 0,
    lipMotionMs: 0,
    subtitleOcrMs: 0,
    flattenedToSingleLineCount: 0,
    firstSavedClipMs: null,
    firstApprovedClipMs: null,
    recoveredScenes: 0,
    totalMs: 0,
  };
  try {
    const paths = resolveFlowPaths(overrides);
    const resolveRevisionSaveDir = () => {
      if (requestObj.downloadDirectory) return path.resolve(requestObj.downloadDirectory);
      if (typeof coreApi.projectDir === 'function') {
        return path.join(coreApi.projectDir(projectId), '02-flow', String(requestObj.revision || 'current'));
      }
      if (ctx?.root) {
        return path.join(path.resolve(ctx.root), '02-flow', String(requestObj.revision || 'current'));
      }
      return path.join(paths.runtimeRoot, 'saved', String(projectId), String(requestObj.revision || 'current'));
    };
    let lastGrid = null;
    let diagnosticPage = null;
    let diagnosticCode = null;
    let providerPauseSeen = false;
    saveDiagnostic = async (code) => {
      if (!visualFallback || code === diagnosticCode) return;
      const diagnosticDir = path.join(resolveRevisionSaveDir(), 'diagnostics');
      const at = new Date(nowFn()).toISOString();
      const stem = `${at.replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
      const reportFile = path.join(diagnosticDir, `${stem}.json`);
      let screenshot = null;
      const canInspect = diagnosticPage && !providerPauseSeen && !PAUSE_BY_CODE.has(code) && code !== 'FLOW_CHALLENGE_BLOCKED';
      if (canInspect) {
        let diagTimer = null;
        const freshGrid = await Promise.race([
          listVideoTilesSnapshot(diagnosticPage, { maxTiles: 100 }).catch(() => null),
          new Promise((resolve) => {
            diagTimer = setTimeout(() => resolve(null), 3000);
            diagTimer.unref?.();
          }),
        ]).finally(() => {
          if (diagTimer) clearTimeout(diagTimer);
        });
        if (freshGrid) lastGrid = freshGrid;
      }
      if (canInspect && lastGrid?.pageSecurityStatus === 'ok') {
        const capture = await diagnosticPage.send('Page.captureScreenshot', { format: 'png' }, 4000).catch(() => null);
        if (capture?.data) {
          const imageFile = path.join(diagnosticDir, `${stem}.png`);
          fs.mkdirSync(diagnosticDir, { recursive: true });
          fs.writeFileSync(imageFile, Buffer.from(capture.data, 'base64'), { mode: 0o600 });
          screenshot = coreApi.relative ? coreApi.relative(imageFile) : imageFile;
        }
      }
      const diagnostic = { code, at, report: coreApi.relative ? coreApi.relative(reportFile) : reportFile, screenshot };
      core.atomic(reportFile, { ...diagnostic, revision: requestObj.revision, cards: summarizeGrid(lastGrid),
        scenes: pendingScenes.map(({ scene, code }) => ({ scene, code })) });
      if (flowScope) coreApi.recordFlowDiagnostic?.(projectId, { diagnostic, ...flowScope });
      diagnosticCode = code;
    };

    const isMockLaunchEarly = Boolean(overrides.wsEndpoint || overrides.launchBrowser || overrides.flowBaseUrl);
    const effectiveVerifySubtitles = !supportJob && (visualFallback || (
      verifySubtitles === undefined
        ? typeof overrides.auditFlowClipSubtitles === 'function' ||
          (!isMockLaunchEarly && process.platform === 'darwin' && process.env.VOZ_CIRO_DISABLE_VISION !== '1')
        : Boolean(verifySubtitles)));
    const effectiveVerifyDialogue = !supportJob && (
      verifyDialogue === undefined
        ? typeof overrides.auditFlowClipDialogue === 'function' ||
          (!isMockLaunchEarly && process.env.VOZ_CIRO_SKIP_FLOW_DIALOGUE_AUDIT !== '1')
        : Boolean(verifyDialogue));
    const effectiveVerifyDuration =
      overrides.verifyDuration === undefined ? !isMockLaunchEarly : Boolean(overrides.verifyDuration);
    const DURATION_LOCK_TOLERANCE_SEC = 0.65;

    let phoneticWarmupTriggered = false;
    const acquireAuditLease = () => {
      if (phoneticLeaseHeld || !effectiveVerifyDialogue || typeof overrides.auditFlowClipDialogue === 'function') {
        return;
      }
      try {
        const pw = resolveAuditWorker();
        if (typeof pw.acquirePhoneticWorkerLease === 'function') {
          pw.acquirePhoneticWorkerLease();
          phoneticLeaseHeld = true;
        }
      } catch {}
    };
    const triggerDialogueWarmup = () => {
      if (!effectiveVerifyDialogue || phoneticWarmupTriggered || typeof overrides.auditFlowClipDialogue === 'function') {
        return;
      }
      acquireAuditLease();
      phoneticWarmupTriggered = true;
      phoneticWorkerTouched = true;
      try {
        const pw = resolveAuditWorker();
        if (typeof pw.warmupPhoneticWorkerAsync === 'function') {
          pw.warmupPhoneticWorkerAsync().catch(() => {});
        }
      } catch {}
    };
    const auditSpeech = async (videoPath, expectedCopy, sceneNum) => {
      if (!effectiveVerifyDialogue) return null;
      if (typeof overrides.auditFlowClipDialogue === 'function') {
        return overrides.auditFlowClipDialogue({ videoPath, expectedCopy, scene: sceneNum });
      }
      acquireAuditLease();
      phoneticWorkerTouched = true;
      const pw = resolveAuditWorker();
      if (typeof pw.auditFlowClipDialogueAsync !== 'function') return null;
      return pw.auditFlowClipDialogueAsync({ videoPath, expectedCopy });
    };
    const auditClipDialogueFast = async (videoPath, expectedCopy, sceneNum) => {
      const audit = await auditSpeech(videoPath, expectedCopy, sceneNum);
      if (!Array.isArray(audit?.speechFrames)) return audit;
      const { speechFrames, ...summary } = audit;
      if (summary.dialogue !== 'verified' || needsDialogueRetry(summary)) return summary;
      const start = nowFn();
      try {
        summary.lipMotion = await inspectClipLipMotion(videoPath, speechFrames, { coreApi });
      } catch {
        // Vision is optional. Never spend another credit on uncertain evidence.
        summary.lipMotion = summarizeLipMotion(speechFrames, []);
      }
      timing.lipMotionMs += Math.max(0, Math.round(nowFn() - start));
      return summary;
    };
    const auditSubtitles = (videoPath, scene) => typeof overrides.auditFlowClipSubtitles === 'function'
      ? overrides.auditFlowClipSubtitles({ videoPath, scene })
      : inspectClipBurnedSubtitles(videoPath, { coreApi });

    const recoveryLedgerPath = path.join(resolveRevisionSaveDir(), 'recovery-ledger.json');
    const rawLedger = core.read(recoveryLedgerPath, null);
    const knownTileIdsByProject = new Map();
    const disqualifiedClipsByScene = new Map();
    if (rawLedger && typeof rawLedger === 'object') {
      for (const [projKey, ids] of Object.entries(rawLedger.byProjectUrl || {})) {
        if (Array.isArray(ids)) knownTileIdsByProject.set(projKey, new Set(ids.filter(Boolean)));
      }
      for (const [scKey, shas] of Object.entries(rawLedger.disqualifiedClipsByScene || {})) {
        if (Array.isArray(shas)) disqualifiedClipsByScene.set(Number(scKey), new Set(shas.filter(Boolean)));
      }
    }
    for (const s of allScenes) {
      const scNum = Number(s.scene);
      for (const sub of s.visualAttempt?.submissions || []) {
        if (
          ['rejected', 'burned_subtitles', 'dialogue_failed', 'duration_mismatch'].includes(sub?.disposition)
        ) {
          const badSha = sub.disqualifiedClipSha || sub.savedClip?.sha256;
          if (badSha) {
            if (!disqualifiedClipsByScene.has(scNum)) disqualifiedClipsByScene.set(scNum, new Set());
            disqualifiedClipsByScene.get(scNum).add(badSha);
          }
        }
      }
    }
    const persistRecoveryLedger = () => {
      try {
        const byProjectUrl = {};
        for (const [k, set] of knownTileIdsByProject.entries()) {
          if (k && set.size) byProjectUrl[k] = [...set];
        }
        const disqualifiedObj = {};
        for (const [k, set] of disqualifiedClipsByScene.entries()) {
          if (Number.isFinite(k) && set.size) disqualifiedObj[String(k)] = [...set];
        }
        core.atomic(recoveryLedgerPath, {
          schemaVersion: 'flow-recovery-ledger-1',
          byProjectUrl,
          disqualifiedClipsByScene: disqualifiedObj,
        });
      } catch {}
    };
    const getKnownProjectTileIds = (projUrl) => {
      const key = projectIdentity(projUrl, baseUrl);
      return key && knownTileIdsByProject.has(key) ? knownTileIdsByProject.get(key) : new Set();
    };
    const recordKnownProjectTileIds = (projUrl, tileIds = []) => {
      const key = projectIdentity(projUrl, baseUrl);
      if (!key) return;
      const validIds = (Array.isArray(tileIds) ? tileIds : [...tileIds]).filter(Boolean);
      if (!validIds.length) return;
      if (!knownTileIdsByProject.has(key)) knownTileIdsByProject.set(key, new Set());
      const target = knownTileIdsByProject.get(key);
      let added = false;
      for (const id of validIds) {
        if (!target.has(id)) {
          target.add(id);
          added = true;
        }
      }
      if (added) persistRecoveryLedger();
    };
    const recordDisqualifiedClip = (sceneNum, clipSha) => {
      const scNum = Number(sceneNum);
      if (!Number.isFinite(scNum) || !clipSha) return;
      if (!disqualifiedClipsByScene.has(scNum)) disqualifiedClipsByScene.set(scNum, new Set());
      const target = disqualifiedClipsByScene.get(scNum);
      if (!target.has(clipSha)) {
        target.add(clipSha);
        persistRecoveryLedger();
      }
    };
    const buildDialogueRetryScene = (baseScene, expectedDurSec, auditRes, hasBurnedSubs = false) => {
      const baseRetryReason = auditRes ? resolveDialogueRetryReason(auditRes) : null;
      const retryReason = hasBurnedSubs
        ? (baseRetryReason ? `${baseRetryReason}+burned_subtitles` : 'burned_subtitles')
        : baseRetryReason;
      const retryDur =
        baseRetryReason === 'tail_truncated' &&
        Number.isFinite(expectedDurSec) &&
        expectedDurSec > 0
          ? Math.min(15, Math.max(4, Math.round(expectedDurSec) + 1))
          : null;
      return {
        ...baseScene,
        ...(retryDur
          ? {
              flowDurationSec: retryDur,
              flowSpec: {
                ...(baseScene.flowSpec || {}),
                durationSec: retryDur,
              },
            }
          : {}),
        retryReason,
        burnedSubtitles: Boolean(hasBurnedSubs),
        omittedWords: Array.isArray(auditRes?.omittedWords) ? auditRes.omittedWords : [],
      };
    };

    // Save-First resume recovery: register any valid unregistered MP4 already saved in 02-flow/<revision>/
    const validateDownload = (file) => {
      assertValidMp4File(file);
      return visualFallback ? coreApi.probeFlowVideo?.(file) || null : null;
    };
    if ((requestedSceneNum === null || collectOnly || recoveryRows.size) && typeof coreApi.registerFlow === 'function') {
      const revDir = resolveRevisionSaveDir();
      if (revDir && fs.existsSync(revDir)) {
        const dirEntries = fs.readdirSync(revDir);
        const remainingTargets = [];
        for (const s of targetScenes) {
          const scNum = Number(s.scene);
          const submission = recoveryRows.get(scNum);
          if (!submission && (s.status !== 'pending' || s.visualAttempt?.submissions?.length)) {
            remainingTargets.push(s);
            continue;
          }
          const hashPrefix = s.sceneContentHash ? `h${String(s.sceneContentHash).slice(0, 8)}-` : '';
          const prefix = `scene-${String(scNum).padStart(2, '0')}-${hashPrefix}`;
          const localCandidate = submission?.candidate;
          const sourceDir = localCandidate ? path.join(revDir, 'candidates') : revDir;
          const sourceNames = localCandidate ? [path.basename(localCandidate.file)] : dirEntries;
          const matching = sourceNames
            .filter((name) => name.startsWith(prefix) && /\.(mp4|mov)$/i.test(name) &&
              (localCandidate || (submission?.savedClip ? name === submission.savedClip.name : !submission)))
            .map((name) => path.join(sourceDir, name))
            .filter(name => !localCandidate || (fs.existsSync(name) && fs.realpathSync(name) === name))
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
          let recovered = false;
          let disqualifiedSubmissionHandled = false;
          let replacementTargetScene = s;
          const attemptNumber = Number(submission?.attempt || s.visualAttempt?.count) || 1;
          const expectedDurSec = Number(
            submission?.durationSec ?? s.flowSpec?.durationSec ?? s.flowDurationSec ?? s.duration,
          );
          for (const candPath of matching) {
            try {
              const candSha = computeSha256File(candPath, coreApi);
              if (localCandidate && localCandidate.sha256 !== candSha) continue;
              if (submission?.savedClip && candSha !== submission.savedClip.sha256) continue;
              if (disqualifiedClipsByScene.get(scNum)?.has(candSha)) continue;
              const probed = validateDownload(candPath);
              timing.firstSavedClipMs ??= Math.max(0, nowFn() - runStartMs);

              // Gate 2B (Save-First): duration lock
              if (
                visualFallback &&
                effectiveVerifyDuration &&
                probed &&
                Number.isFinite(probed.actualDurationSec) &&
                Number.isFinite(expectedDurSec) &&
                expectedDurSec > 0 &&
                Math.abs(probed.actualDurationSec - expectedDurSec) > DURATION_LOCK_TOLERANCE_SEC
              ) {
                recordDisqualifiedClip(scNum, candSha);
                if (visualFallback && submission) {
                  if (submission.tileId) recordKnownProjectTileIds(submission.projectUrl, [submission.tileId]);
                  noteSubmission(scNum, attemptNumber, null, {
                    disposition: 'duration_mismatch',
                    disqualifiedClipSha: candSha,
                    actualDurationSec: probed.actualDurationSec,
                  });
                  if (!collectOnly && attemptNumber < 2) {
                    coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', ...flowScope });
                    recoveryRows.delete(scNum);
                    replacementTargetScene = { ...s, retryReason: 'duration_mismatch' };
                  } else {
                    const failRow = {
                      scene: scNum,
                      code: 'FLOW_DURATION_MISMATCH',
                      reason: `Duración del clip guardado (${probed.actualDurationSec.toFixed(2)}s) fuera de tolerancia respecto a ${expectedDurSec}s (±${DURATION_LOCK_TOLERANCE_SEC}s).`,
                      fallbackEligible: true,
                    };
                    coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', code: failRow.code, reason: failRow.reason, ...flowScope });
                    pendingScenes.push(failRow);
                    recoveryRows.delete(scNum);
                    disqualifiedSubmissionHandled = true;
                  }
                  break;
                }
                continue;
              }

              // Gate 2C (Save-First): burned-in subtitles OCR
              if (effectiveVerifySubtitles) {
                const subCheck = await auditSubtitles(candPath, scNum);
                if (subCheck?.burnedInSubtitles === true) {
                  recordDisqualifiedClip(scNum, candSha);
                  if (visualFallback && submission) {
                    if (submission.tileId) recordKnownProjectTileIds(submission.projectUrl, [submission.tileId]);
                    noteSubmission(scNum, attemptNumber, null, {
                      disposition: 'burned_subtitles',
                      disqualifiedClipSha: candSha,
                    });
                    if (!collectOnly && attemptNumber < 2) {
                      coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', ...flowScope });
                      recoveryRows.delete(scNum);
                      replacementTargetScene = { ...s, retryReason: 'burned_subtitles', burnedSubtitles: true };
                    } else {
                      const failRow = {
                        scene: scNum,
                        code: 'FLOW_BURNED_SUBTITLES',
                        reason: 'El clip contiene subtítulos quemados.',
                        fallbackEligible: true,
                      };
                      coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', code: failRow.code, reason: failRow.reason, ...flowScope });
                      pendingScenes.push(failRow);
                      recoveryRows.delete(scNum);
                      disqualifiedSubmissionHandled = true;
                    }
                    break;
                  }
                  continue;
                }
                if (visualFallback && (subCheck?.burnedInSubtitles !== false || subCheck?.ok === false)) continue;
              }

              // Gate 2D (Save-First): phonetic/Whisper dialogue verification BEFORE registering
              let saveFirstAudit = null;
              const shouldVerifySaveFirstDialogue =
                effectiveVerifyDialogue &&
                Boolean(s.copy) &&
                (visualFallback || verifyDialogue === true || typeof overrides.auditFlowClipDialogue === 'function');
              if (shouldVerifySaveFirstDialogue) {
                const t0 = nowFn();
                saveFirstAudit = await auditClipDialogueFast(candPath, s.copy, scNum).catch(() => null);
                timing.dialogueAuditMs += Math.max(0, Math.round(nowFn() - t0));
                const hasDlg = Boolean(saveFirstAudit && saveFirstAudit.dialogue && saveFirstAudit.dialogue !== 'not_checked');
                if (!hasDlg) {
                  if (visualFallback) continue;
                } else if (needsDialogueRetry(saveFirstAudit)) {
                  recordDisqualifiedClip(scNum, candSha);
                  if (visualFallback && submission) {
                    if (submission.tileId) recordKnownProjectTileIds(submission.projectUrl, [submission.tileId]);
                    const reasonTag = resolveDialogueRetryReason(saveFirstAudit);
                    noteSubmission(scNum, attemptNumber, null, {
                      ...(saveFirstAudit.lipMotion ? { lipMotion: saveFirstAudit.lipMotion } : {}),
                      disposition: 'dialogue_failed',
                      disqualifiedClipSha: candSha,
                    });
                    if (!collectOnly && attemptNumber < 2) {
                      coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', ...flowScope });
                      recoveryRows.delete(scNum);
                      replacementTargetScene = buildDialogueRetryScene(s, expectedDurSec, saveFirstAudit, false);
                    } else {
                      const failRow = {
                        scene: scNum,
                        code: 'FLOW_DIALOGUE_UNVERIFIED',
                        reason: reasonTag === 'no_lip_motion' ? 'La boca permanece cerrada durante la locución de la toma guardada.'
                          : `El clip guardado en disco reprobó el gate fonético (${reasonTag}).`,
                        fallbackEligible: true,
                      };
                      coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', code: failRow.code, reason: failRow.reason, ...flowScope });
                      pendingScenes.push(failRow);
                      recoveryRows.delete(scNum);
                      disqualifiedSubmissionHandled = true;
                    }
                    break;
                  }
                  continue;
                }
              }

              const rec = coreApi.registerFlow(projectId, {
                scene: scNum,
                file: candPath,
                attempt: visualFallback ? attemptNumber : 1,
                skipDialogueCheck: true,
                ...(visualFallback ? { preserveMontage: true, flowScope } : {}),
                ...(Number.isFinite(expectedDurSec) && expectedDurSec > 0 ? { expectedDurationSec: expectedDurSec } : {}),
              });
              let finalSaveFirstRec = rec;
              if (saveFirstAudit && !rec.candidate && typeof coreApi.updateFlowSceneDialogueValidation === 'function') {
                const updated = coreApi.updateFlowSceneDialogueValidation(projectId, {
                  scene: scNum,
                  sha256: rec.sha256 || candSha,
                  dialogue: saveFirstAudit.dialogue,
                  lipMotion: saveFirstAudit.lipMotion,
                  omittedWords: saveFirstAudit.omittedWords || [],
                  repeatedSpans: saveFirstAudit.repeatedSpans || [],
                  coverageRatio: saveFirstAudit.coverageRatio ?? null,
                  tailTruncated: Boolean(saveFirstAudit.tailTruncated),
                  gateTier: saveFirstAudit.gateTier || null,
                  minWordScore: saveFirstAudit.minWordScore ?? null,
                  minWindow3Score: saveFirstAudit.minWindow3Score ?? null,
                  whisperTranscript: saveFirstAudit.whisperTranscript || null,
                });
                if (updated) finalSaveFirstRec = updated;
              }
              if (visualFallback && attemptNumber) {
                const candidate = finalSaveFirstRec.candidate && {
                  file: finalSaveFirstRec.file,
                  sha256: finalSaveFirstRec.sha256,
                  validation: { ...finalSaveFirstRec.validation, ...(saveFirstAudit || {}) },
                };
                noteSubmission(scNum, attemptNumber, 'downloaded');
                noteSubmission(scNum, attemptNumber, 'validated', { recovered: true, ...(candidate || localCandidate ? { candidate: candidate || null } : {}) });
                coreApi.finishFlowVisualAttempt(projectId, { scene: scNum, attempt: attemptNumber, outcome: 'settled', ...flowScope });
              }
              notifyPhaseCStart();
              if (!finalSaveFirstRec.candidate) invokeSafeCallback(onSceneRegistered, finalSaveFirstRec);
              (finalSaveFirstRec.candidate ? candidateScenes : completedScenes).push({
                scene: finalSaveFirstRec.scene,
                file: finalSaveFirstRec.file,
                sha256: finalSaveFirstRec.sha256 || candSha,
                attempt: finalSaveFirstRec.attempt || 1,
                dialogue: saveFirstAudit?.dialogue || finalSaveFirstRec.validation?.dialogue || 'not_checked',
                remoteUrl: finalSaveFirstRec.remoteUrl || null,
                recoveredFromSaveFirst: true,
              });
              recoveryRows.delete(scNum);
              timing.firstApprovedClipMs ??= Math.max(0, nowFn() - runStartMs);
              timing.recoveredScenes += 1;
              recovered = true;
              break;
            } catch (error) {
              if (visualFallback && error?.code !== 'FLOW_INVALID_CONTAINER' && error?.code !== 'FLOW_AUTH_REQUIRED') throw error;
            }
          }
          if (!recovered && !disqualifiedSubmissionHandled) {
            remainingTargets.push(replacementTargetScene);
          }
        }
        targetScenes.splice(0, targetScenes.length, ...remainingTargets);
        if (targetScenes.length === 0) {
          completedScenes.sort((a, b) => a.scene - b.scene);
          pendingScenes.sort((a, b) => a.scene - b.scene);
          timing.totalMs = Math.max(0, nowFn() - runStartMs);
          return {
            ok: pendingScenes.length === 0,
            recoveredFromSaveFirst: completedScenes.length > 0 || candidateScenes.length > 0,
            projectId,
            revision: requestObj.revision,
            completedScenes,
            candidateScenes,
            pendingScenes,
            timing,
            ...visualSummary,
            flowStatus: compactFlowStatusSummary(coreApi.status(projectId).flow),
          };
        }
      }
    }

    if (visualFallback) {
      const remaining = [];
      for (const row of targetScenes) {
        const pending = pendingVisualAttempt(row.scene, row.visualAttempt);
        if (recoveryRows.has(Number(row.scene))) remaining.push(row);
        else if (pending && !retryPresenter) pendingScenes.push(pending);
        else if (!collectOnly) remaining.push(row);
      }
      targetScenes.splice(0, targetScenes.length, ...remaining);
      if (!targetScenes.length) {
        timing.totalMs = Math.max(0, nowFn() - runStartMs);
        return { ok: pendingScenes.length === 0, skippedAll: true, projectId, revision: requestObj.revision,
          completedScenes, candidateScenes, pendingScenes, timing, ...visualSummary, flowStatus: compactFlowStatusSummary(coreApi.status(projectId).flow) };
      }
      if (requestObj.flowBlocker && !recoveryRows.size && !collectOnly) {
        throw Object.assign(new Error(requestObj.flowBlocker.reason), { code: requestObj.flowBlocker.code });
      }
    }

    const state = readFlowState(overrides);
    evaluateCooldownBlock(state, { now: nowFn(), requiresCredits: !collectOnly && !recoveryRows.size });
    const totalRunTargets = completedScenes.length + candidateScenes.length + targetScenes.length + pendingScenes.length;
    flowStepHandle =
      telemetryApi?.beginProjectStep(projectId, {
        stage: 'flow',
        stepKey: 'flow.run',
        label: collectOnly ? 'Recuperando envíos previos de Google Flow' : `Preparando generación (${targetScenes.length} escenas) en Google Flow`,
        detail: `${completedScenes.length}/${totalRunTargets} clips listos`,
      }) || null;

    const browser = await (overrides.launchBrowser || launchFlowBrowser)({
      profileDir: paths.profileDir,
      chromeExecutable: paths.chromeExecutable,
      headless: !headed,
      initialUrl: 'about:blank',
      windowWidth: 800,
      windowHeight: 1000,
      wsEndpoint: overrides.wsEndpoint || null,
    });

    try {
      await requireFlowSession(browser);
      const page = await browser.attachPage();
      if (overrides.sleepFn) page._sleepFn = overrides.sleepFn;

      const existingProjUrl = state.workspaces.byProduction[projectId] || null;
      const recordedProjects = new Set([...recoveryRows.values()].map(row => projectIdentity(row.projectUrl, baseUrl)).filter(Boolean));
      const savedProject = projectIdentity(existingProjUrl, baseUrl);
      const recoveryProject = recordedProjects.has(savedProject) ? savedProject : recordedProjects.size === 1 ? [...recordedProjects][0] : null;
      const isMockLaunch = Boolean(overrides.wsEndpoint || overrides.launchBrowser || overrides.flowBaseUrl);
      const openProjectForGeneration = async () => {
        if (supportJob) {
          const access = await ensureDedicatedFlowProject(page, existingProjUrl || state.workspaces.characterProjectUrl, {
            expectedEmail: state.account.expectedEmail, baseUrl, supportOnly: true,
          });
          diagnosticPage = page;
          return access.url;
        }
        const url = await openPresenterWorkspace(page, state, overrides, { projectUrl: recoveryProject || existingProjUrl });
        diagnosticPage = page;
        writeFlowState(state, overrides);
        return url;
      };
      let activeProjUrl = null;
      const activeSlots = state.workspaces.activeSlots || (state.workspaces.activeSlots = {});
      for (const k of Object.keys(activeSlots)) {
        if (k === projectId || k.startsWith(`${projectId}:`)) delete activeSlots[k];
      }
      writeFlowState(state, overrides);

      const stopHeartbeat = telemetryApi?.startStepHeartbeat?.(flowStepHandle, 3000) || (() => {});
      const sleepFn = overrides.sleepFn || sleep;
      // Budget warnings block Generate, never retrieval of work already paid for.
      // Re-reading the same banner while collecting cannot renew its timer.
      const rememberBudget = signal => {
        if (!generationOnly(signal?.code)) return;
        const active = activeCooldowns(state.pacing, nowFn());
        if ([signal, ...(signal.otherSignals || [])].every(s =>
          active.some(cd => cd.reason === s.cooldownReason && cd.message === s.message))) return;
        handleDriverCooldownError(Object.assign(new Error(signal.message), signal), state, overrides);
      };
      const readGrid = async ({ collecting = false } = {}) => {
        const snap = await listVideoTilesSnapshot(page, { maxTiles: 100 });
        lastGrid = snap;
        providerPauseSeen ||= Boolean(snap.signal && !generationOnly(snap.signal.code));
        if (visualFallback) {
          assertPageHealthyAndCheckSnapAlerts(null, snap, collecting);
          if (collecting) rememberBudget(snap.signal);
          if (snap.projectUrl && projectIdentity(snap.projectUrl, baseUrl) !== projectIdentity(activeProjUrl, baseUrl)) {
            throw Object.assign(new Error('La cuadrícula pertenece a otro proyecto de Flow.'), { code: 'FLOW_COMPOSER_MISSING' });
          }
        }
        return snap;
      };
      let submittedThisSession = false;
      const dialogueAuditReport = [];
      const inFlight = new Map();
      const settleSubmit = (scene, outcome, terminal) => {
        if (!visualFallback || !inFlight.has(Number(scene))) return;
        coreApi.finishFlowVisualAttempt(projectId, {
          scene: Number(scene), attempt: inFlight.get(Number(scene)), outcome, ...flowScope,
          ...(terminal ? { code: terminal.code, reason: terminal.reason } : {}),
        });
        inFlight.delete(Number(scene));
      };
      const pendingVisual = (scene, code, reason, outcome = 'settled') => {
        const row = { scene: Number(scene), code, reason, fallbackEligible: true };
        settleSubmit(scene, outcome, row);
        pendingScenes.push(row);
      };

      // A fresh notice stops new submissions. Checkpoint all identifiable siblings
      // from the same snapshot without another read or a second Generate click.
      const guardCardSignals = (snap, match, collecting = false) => {
        if (!visualFallback || !snap.tiles.some(tile => tile.signal)) return;
        const cards = snap.tiles.map(tile => ({ tile, tracked: match(tile) })).filter(c => c.tracked);
        const fresh = cards.filter(({ tile, tracked }) => {
          if (!tile.signal) return false;
          const prior = tracked.submitIdentity ? null : tracked.recoveredSubmission;
          if (!prior) return true;
          if (prior.signalCode) return prior.signalCode !== tile.signal.code;
          // Old manifests recorded every notice as a rate limit.
          return !prior.rateLimitedAt && !(tracked.visualFallback?.code === 'FLOW_RATE_LIMITED' &&
            Date.parse(prior.observed?.identified) <= Date.parse(state.pacing.lastRateLimitAt));
        });
        // A warning can replace a pending card before Google assigns an ID.
        // Respect it even when the affected scene cannot be established.
        const anonymous = snap.tiles.filter(tile => tile.signal && !tileKey(tile));
        if (anonymous.length) checkSignal(primarySignal(anonymous.map(tile => tile.signal)), collecting);
        if (!fresh.length) return;
        const blocking = primarySignal(fresh.map(({ tile }) => tile.signal));
        const at = new Date(nowFn()).toISOString();
        if (generationOnly(blocking.code)) {
          if (!collecting) checkSignal(blocking);
          rememberBudget(blocking);
          for (const { tile, tracked } of fresh) {
            noteSubmission(Number(tracked.scene), tracked.reservedAttempt, 'identified', {
              ...(tile.tileId ? { tileId: tile.tileId } : {}), signalCode: tile.signal.code, signalAt: at,
            });
          }
          return;
        }
        providerPauseSeen = true;
        for (const { tile, tracked } of cards) {
          const number = Number(tracked.scene);
          if (!inFlight.has(number)) continue;
          noteSubmission(number, tracked.reservedAttempt, 'identified', {
            ...(tile.tileId ? { tileId: tile.tileId } : {}),
            ...(tile.signal ? { signalCode: tile.signal.code, signalAt: at } : {}),
          });
          if (tile.signal) {
            pendingVisual(number, tile.signal.code, tile.signal.message, 'uncertain');
          } else {
            if (tile.hasSpinner || tile.hasReadyVideo) {
              noteSubmission(number, tracked.reservedAttempt, tile.hasSpinner ? 'generating' : 'ready');
            }
            pendingVisual(number, 'FLOW_SUBMIT_UNCERTAIN', 'Toma pendiente de recogida tras la pausa de Flow.', 'uncertain');
          }
        }
        checkSignal(blocking);
      };

      try {
        const envMaxConc = Number(process.env.FABRICA_FLOW_MAX_CONCURRENT);
        const waveSize = Math.max(
          1,
          Math.floor(
            Number.isFinite(Number(maxConcurrent)) && Number(maxConcurrent) > 0
              ? Number(maxConcurrent)
              : Number.isFinite(envMaxConc) && envMaxConc > 0
                ? envMaxConc
                : DEFAULT_MAX_CONCURRENT_SCENES,
          ),
        );

        const auditClipSubtitlesFast = async (videoPath, sceneNum) => {
          if (!effectiveVerifySubtitles) return null;
          return auditSubtitles(videoPath, sceneNum);
        };

        const bestAttemptByScene = new Map();
        const collectSubmittedRound = async ({
          submittedInRound, attempt, retryNextRound, waveTag = '',
          deadline = null, recoveredCards = null, allowRetryInRound = null,
          downloadRecoveryRows = null, preserveMontageOnRegister = null,
        }) => {
          const canQueueRetry = !supportJob && (
            allowRetryInRound === null ? !collectOnly && Array.isArray(retryNextRound) : Boolean(allowRetryInRound && Array.isArray(retryNextRound)));
          const collectionStartMs = nowFn();
          const priorDownloadMs = timing.phaseCMs;
          notifyPhaseCStart();
          const unmatchedScenes = [...submittedInRound];
          const processedTileKeys = new Set();
          const rejectedTiles = [];
          const trackedTile = tile => {
            if (!visualFallback) return null;
            if (!recoveredCards) return matchSubmittedTile(tile, unmatchedScenes, coreApi);
            const recovered = recoveredCards.get(tileKey(tile));
            if (!recovered || !unmatchedScenes.includes(recovered.scene) || !compatibleCard(tile, recovered.scene)) return null;
            if (recovered.verifiedByPromptSha256) {
              if (recovered.verifiedTileId && tile.tileId && tile.tileId !== recovered.verifiedTileId) return null;
              const tags = extractSceneTags(tile.dataPrompt || tile.scopedPrompt);
              return tags.some(num => num !== Number(recovered.scene.scene)) ? null : recovered.scene;
            }
            return matchRecoveryCard(recovered.scene, recovered.submission, [tile], true, coreApi).tile ? recovered.scene : null;
          };

          await scrollFlowGrid(page, { reset: true });

          let scans = 0;
          let finalRead = false;
          const observedSlots = new Set();
          const generatingSeen = new Set();
          while (scans < 40 && unmatchedScenes.length) {
            scans += 1;
            let snap = await readGrid({ collecting: visualFallback });
            if (!visualFallback && !snap.isLiveFlow && !isMockLaunch && activeProjUrl) {
              await page.goto(activeProjUrl).catch(() => {});
              await sleepFn(1200);
              snap = await readGrid();
            }
            let inspectedNewTileInPass = false;
            let attemptedDownload = false;
            const inView = new Set();

            guardCardSignals(snap, trackedTile, true);
            const matches = new Map();
            if (visualFallback) {
              for (const tile of snap.tiles) {
                const scene = trackedTile(tile);
                if (scene) matches.set(scene, matches.has(scene) ? null : tile);
              }
            }
            for (const tile of snap.tiles) {
              const key = tileKey(tile);
              if (!key || processedTileKeys.has(key)) continue;

              const tracked = trackedTile(tile);
              if (visualFallback && (!tracked || matches.get(tracked) !== tile)) continue;
              const isUnhydratedLiveCard = Boolean(
                visualFallback &&
                  !recoveredCards &&
                  snap.isLiveFlow &&
                  !tile.tileId &&
                  !tile.videoSrc &&
                  deadline !== null &&
                  nowFn() < deadline,
              );
              const effectiveReady = Boolean(tile.hasReadyVideo && !isUnhydratedLiveCard);
              if (tracked) {
                inView.add(Number(tracked.scene));
                if (tile.hasSpinner) generatingSeen.add(Number(tracked.scene));
                if (tile.signal) {
                  // guardCardSignals already stopped new limits. This old card
                  // cannot trigger a resend, or hold up its ready siblings.
                  unmatchedScenes.splice(unmatchedScenes.indexOf(tracked), 1);
                  pendingVisual(tracked.scene, tile.signal.code,
                    `Resultado incierto. Se conserva el envío anterior sin solicitar otra generación. ${tile.signal.message}`,
                    'uncertain');
                  continue;
                }
                const phase = effectiveReady ? 'ready' : tile.hasSpinner ? 'generating' : null;
                const observation = `${tracked.scene}:${phase}:${tile.tileId || ''}`;
                if (!observedSlots.has(observation)) {
                  if (tile.tileId) noteSubmission(Number(tracked.scene), tracked.reservedAttempt, 'identified', { tileId: tile.tileId });
                  if (phase) noteSubmission(Number(tracked.scene), tracked.reservedAttempt, phase);
                  observedSlots.add(observation);
                }
              }

              if (tile.policyRejected || (visualFallback && tile.policyForbidsRetry && !effectiveReady && !tile.hasSpinner)) {
                processedTileKeys.add(key);
                inspectedNewTileInPass = true;
                if (visualFallback) {
                  const scNum = Number(tracked.scene);
                  unmatchedScenes.splice(unmatchedScenes.indexOf(tracked), 1);
                  delete activeSlots[`${projectId}:scene-${scNum}`];
                  if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                  const reason = `Rechazado en Google Flow: ${tile.rejectionNotice || 'la tarjeta terminó sin video válido.'}`;
                  if (tile.policyForbidsRetry) pendingVisual(scNum, 'FLOW_TILE_POLICY_REJECTED', reason);
                  else if (canQueueRetry && tracked.reservedAttempt < 2) {
                    noteSubmission(scNum, tracked.reservedAttempt, null, { disposition: 'rejected' });
                    settleSubmit(scNum, 'settled');
                    retryNextRound.push(tracked);
                  } else pendingVisual(scNum, 'FLOW_TILE_REJECTED', reason);
                  continue;
                }
                rejectedTiles.push({
                  notice: tile.rejectionNotice || 'la tarjeta terminó sin video válido.',
                  policyForbidsRetry: Boolean(tile.policyForbidsRetry),
                });
                continue;
              }
              if (!effectiveReady) continue;

              processedTileKeys.add(key);
              inspectedNewTileInPass = true;

              const matchedScene = visualFallback ? tracked : matchSceneFromTilePrompt(
                await readVideoTilePrompt(page, { tileId: tile.tileId, domIndex: tile.domIndex }),
                unmatchedScenes, coreApi, submittedInRound.length,
              );
              if (!matchedScene) continue;

              const matchIdx = unmatchedScenes.findIndex((s) => Number(s.scene) === Number(matchedScene.scene));
              if (matchIdx !== -1) unmatchedScenes.splice(matchIdx, 1);

              const slotKey = `${projectId}:scene-${matchedScene.scene}`;
              const sceneAttempt = visualFallback ? matchedScene.reservedAttempt : attempt;
              const scNum = Number(matchedScene.scene);
              let dl = null;
              const startedDownloadAt = nowFn();
              try {
                attemptedDownload = true;
                telemetryApi?.updateProjectStep(flowStepHandle, {
                  label: `Descargando y sellando Escena ${matchedScene.scene}/${allScenes.length}`,
                  detail: `${completedScenes.length}/${totalRunTargets} clips listos`,
                });

                // Gate 2B: require explicit tileId on recovered cards (never fall back to domIndex)
                if (recoveredCards && !tile.tileId) {
                  delete activeSlots[slotKey];
                  pendingVisual(
                    scNum,
                    'FLOW_SUBMIT_UNCERTAIN',
                    'La tarjeta recuperada carece de identificador estable (tileId) para descarga segura.',
                    'uncertain',
                  );
                  continue;
                }

                dl = await downloadTopVideoTileMp4(page, {
                  domIndex: tile.domIndex ?? 0,
                  tileId: tile.tileId,
                  downloadDir: paths.downloadsDir,
                  strictIdentity: visualFallback,
                  cardPrompt: tile.dataPrompt || tile.scopedPrompt || null,
                  createdAt: tile.createdAt,
                  validateDownload,
                });

                // Save-First: persist verified MP4 into 02-flow/<revision>/ BEFORE registerFlow or trashing in Flow
                const clipSha = computeSha256File(dl.filePath, coreApi);
                if (visualFallback && recoveredCards && disqualifiedClipsByScene.get(scNum)?.has(clipSha)) {
                  fs.rmSync(dl.filePath, { force: true });
                  dl = { ...dl, filePath: null };
                  delete activeSlots[slotKey];
                  if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                  pendingVisual(
                    scNum,
                    'FLOW_DISQUALIFIED_CLIP',
                    'El archivo descargado coincide con una toma previa ya descartada.',
                  );
                  continue;
                }
                const ext = path.extname(dl.filePath).toLowerCase() || '.mp4';
                const saveHashTag = matchedScene.sceneContentHash
                  ? `h${String(matchedScene.sceneContentHash).slice(0, 8)}-`
                  : '';
                const savedClipPath = path.join(
                  resolveRevisionSaveDir(),
                  `scene-${String(Number(matchedScene.scene)).padStart(2, '0')}-${saveHashTag}${clipSha.slice(0, 16)}${ext}`,
                );
                noteSubmission(scNum, sceneAttempt, null, { savedClip: { name: path.basename(savedClipPath), sha256: clipSha } });
                atomicSaveClipFirst(dl.filePath, savedClipPath, clipSha, coreApi);
                noteSubmission(scNum, sceneAttempt, 'downloaded');
                timing.firstSavedClipMs ??= Math.max(0, nowFn() - runStartMs);
                fs.rmSync(dl.filePath, { force: true });
                dl = { ...dl, filePath: null };

                delete activeSlots[slotKey];

                const matchedFlowDurationSec = Number(
                  matchedScene.flowSpec?.durationSec ?? matchedScene.flowDurationSec ?? matchedScene.duration,
                );

                // Gate 2B: enforce physical duration tolerance before OCR/registration
                if (
                  visualFallback &&
                  effectiveVerifyDuration &&
                  Number.isFinite(matchedFlowDurationSec) &&
                  matchedFlowDurationSec > 0 &&
                  typeof coreApi.probeFlowVideo === 'function'
                ) {
                  const probed = coreApi.probeFlowVideo(savedClipPath);
                  if (
                    probed &&
                    Number.isFinite(probed.actualDurationSec) &&
                    Math.abs(probed.actualDurationSec - matchedFlowDurationSec) > DURATION_LOCK_TOLERANCE_SEC
                  ) {
                    recordDisqualifiedClip(scNum, clipSha);
                    if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                    noteSubmission(scNum, sceneAttempt, null, {
                      disposition: 'duration_mismatch',
                      disqualifiedClipSha: clipSha,
                      actualDurationSec: probed.actualDurationSec,
                    });
                    if (canQueueRetry && sceneAttempt < 2) {
                      settleSubmit(scNum, 'settled');
                      retryNextRound.push({ ...matchedScene, retryReason: 'duration_mismatch' });
                    } else {
                      pendingVisual(
                        scNum,
                        'FLOW_DURATION_MISMATCH',
                        `Duración descargada (${probed.actualDurationSec.toFixed(2)}s) fuera de tolerancia respecto a ${matchedFlowDurationSec}s (±${DURATION_LOCK_TOLERANCE_SEC}s).`,
                      );
                    }
                    continue;
                  }
                }

                // Gate 2C: burned-in subtitles OCR
                let checkedSubtitles = null;
                if (visualFallback && effectiveVerifySubtitles) {
                  const t0 = nowFn();
                  checkedSubtitles = await auditClipSubtitlesFast(savedClipPath, scNum);
                  timing.subtitleOcrMs += Math.max(0, Math.round(nowFn() - t0));
                  if (checkedSubtitles?.ok === false || typeof checkedSubtitles?.burnedInSubtitles !== 'boolean') {
                    pendingVisual(scNum, 'FLOW_OCR_UNAVAILABLE', 'No se pudo comprobar que el clip estuviera libre de subtítulos quemados.');
                    continue;
                  }
                  if (checkedSubtitles.burnedInSubtitles) {
                    recordDisqualifiedClip(scNum, clipSha);
                    if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                    noteSubmission(scNum, sceneAttempt, null, {
                      disposition: 'burned_subtitles',
                      disqualifiedClipSha: clipSha,
                    });
                    if (canQueueRetry && sceneAttempt < 2) {
                      settleSubmit(scNum, 'settled');
                      retryNextRound.push({ ...matchedScene, retryReason: 'burned_subtitles', burnedSubtitles: true });
                    } else {
                      pendingVisual(scNum, 'FLOW_BURNED_SUBTITLES', 'El clip contiene subtítulos quemados.');
                    }
                    continue;
                  }
                }

                // Gate 2D (Recovery Fail-Closed): verify phonetic/Whisper dialogue BEFORE registering a recovered clip
                let preVerifiedRecoveryAudit = null;
                if (recoveredCards && effectiveVerifyDialogue && Boolean(matchedScene.copy)) {
                  const t0 = nowFn();
                  preVerifiedRecoveryAudit = await auditClipDialogueFast(savedClipPath, matchedScene.copy, scNum).catch(() => null);
                  timing.dialogueAuditMs += Math.max(0, Math.round(nowFn() - t0));
                  const hasPreDlg = Boolean(
                    preVerifiedRecoveryAudit &&
                      preVerifiedRecoveryAudit.dialogue &&
                      preVerifiedRecoveryAudit.dialogue !== 'not_checked',
                  );
                  if (!hasPreDlg || needsDialogueRetry(preVerifiedRecoveryAudit)) {
                    recordDisqualifiedClip(scNum, clipSha);
                    if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                    const dlgReason = hasPreDlg ? resolveDialogueRetryReason(preVerifiedRecoveryAudit) : 'unverified';
                    noteSubmission(scNum, sceneAttempt, null, {
                      ...(preVerifiedRecoveryAudit?.lipMotion ? { lipMotion: preVerifiedRecoveryAudit.lipMotion } : {}),
                      disposition: 'dialogue_failed',
                      disqualifiedClipSha: clipSha,
                    });
                    const auditEntry = {
                      scene: scNum,
                      attempt: sceneAttempt,
                      ok: false,
                      dialogue: preVerifiedRecoveryAudit?.dialogue || 'not_checked',
                      ...(preVerifiedRecoveryAudit?.lipMotion ? { lipMotion: preVerifiedRecoveryAudit.lipMotion } : {}),
                      burnedInSubtitles: false,
                      ...(preVerifiedRecoveryAudit?.gateTier ? { gateTier: preVerifiedRecoveryAudit.gateTier } : {}),
                      ...(typeof preVerifiedRecoveryAudit?.minWordScore === 'number' ? { minWordScore: preVerifiedRecoveryAudit.minWordScore } : {}),
                      ...(typeof preVerifiedRecoveryAudit?.minWindow3Score === 'number' ? { minWindow3Score: preVerifiedRecoveryAudit.minWindow3Score } : {}),
                      coverageRatio: preVerifiedRecoveryAudit?.coverageRatio ?? null,
                      omittedWords: preVerifiedRecoveryAudit?.omittedWords || [],
                      ...(Array.isArray(preVerifiedRecoveryAudit?.repeatedSpans) && preVerifiedRecoveryAudit.repeatedSpans.length
                        ? { repeatedSpans: preVerifiedRecoveryAudit.repeatedSpans }
                        : {}),
                      tailTruncated: Boolean(preVerifiedRecoveryAudit?.tailTruncated),
                      ...(preVerifiedRecoveryAudit?.whisperTranscript ? { whisperTranscript: preVerifiedRecoveryAudit.whisperTranscript } : {}),
                      ...(canQueueRetry && sceneAttempt === 1 ? { retryQueued: true } : {}),
                    };
                    const prevRepIdx = dialogueAuditReport.findIndex((r) => Number(r.scene) === scNum);
                    if (prevRepIdx >= 0) dialogueAuditReport[prevRepIdx] = auditEntry;
                    else dialogueAuditReport.push(auditEntry);

                    if (canQueueRetry && sceneAttempt === 1 && hasPreDlg) {
                      settleSubmit(scNum, 'settled');
                      retryNextRound.push(buildDialogueRetryScene(matchedScene, matchedFlowDurationSec, preVerifiedRecoveryAudit, false));
                    } else {
                      pendingVisual(
                        scNum,
                        'FLOW_DIALOGUE_UNVERIFIED',
                        dlgReason === 'no_lip_motion' ? 'La boca permanece cerrada durante la locución de la toma recuperada.'
                          : hasPreDlg
                          ? `El clip recuperado reprobó el gate fonético (${dlgReason}).`
                          : 'No se pudo verificar fonéticamente el diálogo del clip recuperado.',
                      );
                    }
                    continue;
                  }
                }

                let auditRes = preVerifiedRecoveryAudit;
                let ocrRes = checkedSubtitles;
                const shouldCheckDialogue =
                  !preVerifiedRecoveryAudit &&
                  effectiveVerifyDialogue &&
                  Boolean(matchedScene.copy);
                const shouldCheckSubtitles = Boolean(effectiveVerifySubtitles && !visualFallback);
                if (shouldCheckDialogue || effectiveVerifySubtitles) {
                  const [dlgOut, ocrOut] = await Promise.all([
                    shouldCheckDialogue
                      ? (async () => {
                          const t0 = nowFn();
                          const r = await auditClipDialogueFast(savedClipPath, matchedScene.copy, scNum).catch(() => null);
                          timing.dialogueAuditMs += Math.max(0, Math.round(nowFn() - t0));
                          return r;
                        })()
                      : Promise.resolve(preVerifiedRecoveryAudit),
                    shouldCheckSubtitles
                      ? (async () => {
                          const t0 = nowFn();
                          const r = await auditClipSubtitlesFast(savedClipPath, scNum).catch(() => null);
                          timing.subtitleOcrMs += Math.max(0, Math.round(nowFn() - t0));
                          return r;
                        })()
                      : Promise.resolve(checkedSubtitles),
                  ]);
                  auditRes = shouldCheckDialogue ? dlgOut : preVerifiedRecoveryAudit;
                  ocrRes = shouldCheckSubtitles ? ocrOut : checkedSubtitles;
                }

                const effectivePreserveMontage =
                  preserveMontageOnRegister === null ? Boolean(recoveredCards) : Boolean(preserveMontageOnRegister);
                let finalAudit = auditRes;
                let finalOcr = ocrRes;
                let keptBetterAttempt = null;
                let queuedForDialogueRetry = false;
                let winningClipPath = savedClipPath;
                let winningClipSha = clipSha;
                let winningRemoteUrl = dl.remoteUrl || activeProjUrl;
                let winningExpectedDurationSec =
                  Number.isFinite(matchedFlowDurationSec) && matchedFlowDurationSec > 0 ? matchedFlowDurationSec : null;
                let winningAttempt = sceneAttempt;
                let winningPreserveMontage = effectivePreserveMontage;
                const hasDialogueCheck = Boolean(auditRes && auditRes.dialogue && auditRes.dialogue !== 'not_checked');
                const hasBurnedSubs = Boolean(ocrRes?.burnedInSubtitles);
                const dialogueNeedsRetry = hasDialogueCheck && needsDialogueRetry(auditRes);
                const dialogueFailedGate = hasDialogueCheck && isDialogueGateFailed(auditRes);

                if (hasDialogueCheck || ocrRes) {
                  const alternative = !recoveredCards && sceneAttempt === 1 && !hasBurnedSubs &&
                    !dialogueNeedsRetry && !dialogueFailedGate && auditRes?.dialogue === 'verified' &&
                    typeof matchedScene.direction?.alternative === 'string' && Boolean(matchedScene.direction.alternative.trim());
                  const currentScore = scoreFlowMultimodalAttempt(auditRes, ocrRes, matchedScene);
                  const needsRetry = hasBurnedSubs || dialogueNeedsRetry || alternative;
                  const prevBest = bestAttemptByScene.get(scNum);
                  const prevBestEligible = Boolean(
                    prevBest &&
                      !prevBest.burnedInSubtitles &&
                      !prevBest.dialogueFailed &&
                      !isDialogueGateFailed(prevBest.audit) &&
                      Number.isFinite(prevBest.score),
                  );
                  if (canQueueRetry && sceneAttempt === 1 && needsRetry) {
                    bestAttemptByScene.set(scNum, {
                      savedClipPath,
                      sha256: clipSha,
                      remoteUrl: dl.remoteUrl || activeProjUrl,
                      expectedDurationSec: winningExpectedDurationSec,
                      attempt: 1,
                      audit: auditRes,
                      ocr: ocrRes,
                      burnedInSubtitles: hasBurnedSubs,
                      dialogueFailed: dialogueFailedGate,
                      preserveMontage: effectivePreserveMontage,
                      score: currentScore,
                    });
                    const retry = buildDialogueRetryScene(
                      matchedScene, matchedFlowDurationSec, dialogueNeedsRetry ? auditRes : null, hasBurnedSubs);
                    if (alternative) retry.retryReason = 'alternate_performance';
                    retryNextRound.push(retry);
                    queuedForDialogueRetry = true;
                  } else if (
                    sceneAttempt > 1 &&
                    prevBestEligible &&
                    (hasBurnedSubs || dialogueFailedGate || currentScore < prevBest.score)
                  ) {
                    // Save-Best Multimodal: only restore prevBest when it passed both subtitle OCR and phonetic quality gates
                    keptBetterAttempt = prevBest.attempt;
                    finalAudit = prevBest.audit;
                    finalOcr = prevBest.ocr || null;
                    winningClipPath = prevBest.savedClipPath;
                    winningClipSha = prevBest.sha256;
                    winningRemoteUrl = prevBest.remoteUrl;
                    winningExpectedDurationSec = prevBest.expectedDurationSec;
                    winningAttempt = prevBest.attempt;
                    winningPreserveMontage = Boolean(prevBest.preserveMontage || effectivePreserveMontage);
                  }
                  const finalBurnedForReport = Boolean(finalOcr?.burnedInSubtitles);
                  const finalDialogueCheckForReport = Boolean(
                    finalAudit && finalAudit.dialogue && finalAudit.dialogue !== 'not_checked',
                  );
                  const finalDialogueFailedForReport =
                    finalDialogueCheckForReport && isDialogueGateFailed(finalAudit);
                  const auditEntry = {
                    scene: scNum,
                    attempt: keptBetterAttempt || sceneAttempt,
                    ok: !finalBurnedForReport && !finalDialogueFailedForReport,
                    dialogue: finalAudit?.dialogue || 'not_checked',
                    ...(finalAudit?.lipMotion ? { lipMotion: finalAudit.lipMotion } : {}),
                    ...(finalOcr ? { burnedInSubtitles: finalBurnedForReport } : {}),
                    ...(finalOcr && Array.isArray(finalOcr.samples) && finalOcr.samples.length
                      ? { ocrSamples: finalOcr.samples }
                      : {}),
                    ...(finalAudit?.gateTier ? { gateTier: finalAudit.gateTier } : {}),
                    ...(typeof finalAudit?.minWordScore === 'number' ? { minWordScore: finalAudit.minWordScore } : {}),
                    ...(typeof finalAudit?.minWindow3Score === 'number' ? { minWindow3Score: finalAudit.minWindow3Score } : {}),
                    coverageRatio: finalAudit?.coverageRatio ?? null,
                    omittedWords: finalAudit?.omittedWords || [],
                    ...(Array.isArray(finalAudit?.repeatedSpans) && finalAudit.repeatedSpans.length
                      ? { repeatedSpans: finalAudit.repeatedSpans }
                      : {}),
                    tailTruncated: Boolean(finalAudit?.tailTruncated),
                    ...(finalAudit?.whisperTranscript ? { whisperTranscript: finalAudit.whisperTranscript } : {}),
                    ...(keptBetterAttempt ? { saveBestKeptAttempt: keptBetterAttempt } : {}),
                    ...(queuedForDialogueRetry ? { retryQueued: true } : {}),
                  };
                  const prevRepIdx = dialogueAuditReport.findIndex((r) => Number(r.scene) === scNum);
                  if (prevRepIdx >= 0) dialogueAuditReport[prevRepIdx] = auditEntry;
                  else dialogueAuditReport.push(auditEntry);
                }

                if (queuedForDialogueRetry) {
                  if (auditRes?.lipMotion && !hasBurnedSubs && !dialogueFailedGate) {
                    noteSubmission(scNum, sceneAttempt, null, { lipMotion: auditRes.lipMotion });
                  }
                  if (hasBurnedSubs || dialogueFailedGate) {
                    recordDisqualifiedClip(scNum, clipSha);
                    noteSubmission(scNum, sceneAttempt, null, {
                      ...(auditRes?.lipMotion ? { lipMotion: auditRes.lipMotion } : {}),
                      disposition: hasBurnedSubs ? 'burned_subtitles' : 'dialogue_failed',
                      disqualifiedClipSha: clipSha,
                    });
                  }
                  if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                  if (visualFallback) settleSubmit(scNum, 'settled');
                } else {
                  const finalBurned = Boolean(finalOcr?.burnedInSubtitles);
                  const finalHasDialogueCheck = Boolean(
                    finalAudit && finalAudit.dialogue && finalAudit.dialogue !== 'not_checked',
                  );
                  const finalDialogueFailed = finalHasDialogueCheck && isDialogueGateFailed(finalAudit);
                  if (finalBurned || finalDialogueFailed) {
                    recordDisqualifiedClip(scNum, clipSha);
                    if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                    const failCode = finalBurned ? 'FLOW_BURNED_SUBTITLES' : 'FLOW_DIALOGUE_UNVERIFIED';
                    const dlgTag = finalDialogueFailed
                      ? `${finalAudit?.dialogue || 'dialogue_failed'}:${resolveDialogueRetryReason(finalAudit)}`
                      : null;
                    const failMsg = finalBurned
                      ? 'El clip generado en Google Flow sigue conteniendo subtítulos o texto quemado en cuadro tras el reintento.'
                      : finalAudit?.lipMotion?.status === 'static'
                        ? 'La boca permanece cerrada durante la locución de Flow tras agotar los intentos.'
                        : `El clip generado en Google Flow reprobó el gate fonético (${dlgTag}) tras agotar los intentos.`;
                    if (visualFallback) {
                      noteSubmission(scNum, sceneAttempt, null, {
                        ...(finalAudit?.lipMotion ? { lipMotion: finalAudit.lipMotion } : {}),
                        disposition: finalBurned ? 'burned_subtitles' : 'dialogue_failed',
                        disqualifiedClipSha: clipSha,
                      });
                      pendingVisual(scNum, failCode, failMsg);
                    } else {
                      if (typeof coreApi.recordMissingFlowScene === 'function') {
                        try {
                          coreApi.recordMissingFlowScene(projectId, {
                            scene: scNum,
                            reason: failMsg,
                            code: failCode,
                            force: true,
                          });
                        } catch {}
                      }
                      pendingScenes.push({
                        scene: scNum,
                        reason: failMsg,
                        code: failCode,
                        recordedMissing: true,
                      });
                    }
                  } else {
                    const rec = coreApi.registerFlow(projectId, {
                      scene: Number(matchedScene.scene),
                      file: winningClipPath,
                      remoteUrl: winningRemoteUrl,
                      attempt: winningAttempt,
                      skipDialogueCheck: true,
                      ...(keptBetterAttempt
                        ? { flowScope, preserveMontage: visualFallback ? Boolean(winningPreserveMontage) : false }
                        : visualFallback
                          ? { flowScope, preserveMontage: effectivePreserveMontage }
                          : {}),
                      ...(winningExpectedDurationSec ? { expectedDurationSec: winningExpectedDurationSec } : {}),
                    });
                    if (tile.tileId) recordKnownProjectTileIds(activeProjUrl, [tile.tileId]);
                    let finalRec = rec;
                    if (
                      (finalHasDialogueCheck || finalOcr) &&
                      !rec.candidate &&
                      typeof coreApi.updateFlowSceneDialogueValidation === 'function'
                    ) {
                      const ocrSamples = Array.isArray(finalOcr?.samples) ? finalOcr.samples : [];
                      const updatedRec = coreApi.updateFlowSceneDialogueValidation(projectId, {
                        scene: scNum,
                        sha256: rec.sha256 || winningClipSha,
                        lipMotion: finalAudit?.lipMotion,
                        dialogue: finalHasDialogueCheck
                          ? finalAudit.dialogue
                          : (rec.validation?.dialogue || 'not_checked'),
                        omittedWords: finalAudit?.omittedWords || [],
                        repeatedSpans: finalAudit?.repeatedSpans || [],
                        coverageRatio: finalAudit?.coverageRatio ?? null,
                        tailTruncated: Boolean(finalAudit?.tailTruncated),
                        gateTier: finalAudit?.gateTier || null,
                        minWordScore: finalAudit?.minWordScore ?? null,
                        minWindow3Score: finalAudit?.minWindow3Score ?? null,
                        whisperTranscript: finalAudit?.whisperTranscript || null,
                        ...(finalOcr ? { burnedInSubtitles: false, ocrSamples } : {}),
                      });
                      if (updatedRec) finalRec = updatedRec;
                    }

                    if (visualFallback) {
                      const candidate = finalRec.candidate && {
                        file: finalRec.file,
                        sha256: finalRec.sha256,
                        validation: { ...finalRec.validation, ...(finalAudit || {}), burnedInSubtitles: false },
                      };
                      noteSubmission(scNum, sceneAttempt, 'validated', {
                        ...(auditRes?.lipMotion ? { lipMotion: auditRes.lipMotion } : {}),
                        ...(recoveredCards ? { recovered: true } : {}),
                        ...(keptBetterAttempt ? { saveBestKeptAttempt: keptBetterAttempt } : {}),
                        ...(candidate ? { candidate } : {}),
                      });
                      settleSubmit(scNum, 'settled');
                    }

                    if (!finalRec.candidate) invokeSafeCallback(onSceneRegistered, finalRec);
                    if (recoveredCards) timing.recoveredScenes += 1;
                    timing.firstApprovedClipMs ??= Math.max(0, nowFn() - runStartMs);
                    const completedEntry = {
                      scene: finalRec.scene,
                      file: finalRec.file,
                      sha256: finalRec.sha256 || winningClipSha,
                      attempt: finalRec.attempt || keptBetterAttempt || sceneAttempt,
                      dialogue: finalAudit?.dialogue || finalRec.validation?.dialogue || 'not_checked',
                      ...(finalOcr ? { burnedInSubtitles: false } : {}),
                      ...(finalAudit?.gateTier ? { gateTier: finalAudit.gateTier } : {}),
                      ...(typeof finalAudit?.coverageRatio === 'number' ? { coverageRatio: finalAudit.coverageRatio } : {}),
                      ...(Array.isArray(finalAudit?.omittedWords) && finalAudit.omittedWords.length
                        ? { omittedWords: finalAudit.omittedWords }
                        : {}),
                      ...(Array.isArray(finalAudit?.repeatedSpans) && finalAudit.repeatedSpans.length
                        ? { repeatedSpans: finalAudit.repeatedSpans }
                        : {}),
                      ...(finalAudit?.tailTruncated ? { tailTruncated: true } : {}),
                      ...(keptBetterAttempt ? { saveBestKeptAttempt: keptBetterAttempt } : {}),
                      ...(Number.isFinite(matchedFlowDurationSec) && matchedFlowDurationSec > 0
                        ? { flowDurationSec: matchedFlowDurationSec }
                        : {}),
                      ...(finalRec.validation?.durationSec !== undefined
                        ? {
                            durationSec: finalRec.validation.durationSec,
                            width: finalRec.validation.width ?? null,
                            height: finalRec.validation.height ?? null,
                            fps: finalRec.validation.fps ?? null,
                            hasAudio: Boolean(finalRec.validation.hasAudio),
                            ...(finalRec.validation.durationMismatch ? { durationMismatch: true } : {}),
                          }
                        : {}),
                      remoteUrl: finalRec.remoteUrl || winningRemoteUrl,
                      ...(recoveredCards ? { recoveredFromFlow: true } : {}),
                    };
                    const inventory = finalRec.candidate ? candidateScenes : completedScenes;
                    const existingCompIdx = inventory.findIndex((c) => Number(c.scene) === scNum);
                    if (existingCompIdx >= 0) inventory[existingCompIdx] = completedEntry;
                    else inventory.push(completedEntry);
                  }
                }

              } catch (dlOrRegErr) {
                if (visualFallback) typeFlowTransportError(dlOrRegErr);
                delete activeSlots[slotKey];
                handleDriverCooldownError(dlOrRegErr, state, overrides);
                if (fatal(dlOrRegErr)) {
                  writeFlowState(state, overrides);
                  throw dlOrRegErr;
                }
                if (visualFallback) {
                  if (FLOW_DOWNLOAD_FAILURES.has(dlOrRegErr.code)) {
                    if (
                      dlOrRegErr.code === 'FLOW_DOWNLOAD_FAILED' &&
                      !recoveredCards &&
                      downloadRecoveryRows instanceof Map &&
                      matchedScene.reservation &&
                      !downloadRecoveryRows.has(scNum) &&
                      (deadline === null || nowFn() < deadline)
                    ) {
                      downloadRecoveryRows.set(scNum, {
                        row: {
                          ...matchedScene.reservation,
                          attempt: sceneAttempt,
                          ...(tile.tileId ? { tileId: tile.tileId } : {}),
                        },
                        error: { code: dlOrRegErr.code, message: dlOrRegErr.message },
                      });
                      continue;
                    }
                    pendingVisual(scNum, dlOrRegErr.code, dlOrRegErr.message);
                    continue;
                  }
                  settleSubmit(scNum, 'uncertain');
                  throw dlOrRegErr;
                }
                // Technical/local post-download error: keep scene in `pending` (do NOT mark `missing_video`) and do NOT trash tile
                await dismissOverlays(page).catch(() => {});
                pendingScenes.push({
                  scene: matchedScene.scene,
                  reason: dlOrRegErr.message,
                  code: dlOrRegErr.code || 'FLOW_SCENE_FAILED',
                });
              } finally {
                timing.phaseCMs += Math.max(0, Math.round(nowFn() - startedDownloadAt));
                if (dl?.filePath) {
                  fs.rmSync(dl.filePath, { force: true });
                }
              }
            }

            if (unmatchedScenes.length === 0) break;
            if (deadline !== null && nowFn() >= deadline) {
              if (attemptedDownload && !finalRead) {
                finalRead = true;
                continue;
              }
              break;
            }

            const needsScroll = !visualFallback || unmatchedScenes.some(s => !inView.has(Number(s.scene)));
            const scrolledMore = needsScroll && await scrollFlowGrid(page);
            if (scrolledMore) {
              await sleepFn(deadline === null ? 160 : Math.max(0, Math.min(160, deadline - nowFn())));
              continue;
            }
            if (!visualFallback && inspectedNewTileInPass) continue;
            if (deadline === null || nowFn() >= deadline) break;
            telemetryApi?.updateProjectStep(flowStepHandle, {
              label: `Recogiendo tomas de Google Flow${waveTag}`,
              detail: `${completedScenes.length}/${totalRunTargets} listas · ${unmatchedScenes.length} en espera`,
            });
            await sleepFn(Math.min(600, deadline - nowFn()));
            if (page._sleepFn) await new Promise(resolve => setImmediate(resolve));
            if (needsScroll) await scrollFlowGrid(page, { reset: true });
            scans = 0;
          }

          // Isolate rejections per card (never let one unrelated tile silently block retry of other scenes)
          for (let ui = 0; ui < unmatchedScenes.length; ui += 1) {
            const leftoverScene = unmatchedScenes[ui];
            delete activeSlots[`${projectId}:scene-${leftoverScene.scene}`];
            if (visualFallback) {
              pendingVisual(leftoverScene.scene, 'FLOW_SUBMIT_UNCERTAIN',
                generatingSeen.has(Number(leftoverScene.scene)) ? 'La tarjeta seguía generándose al terminar la ventana de Flow.'
                  : 'No se pudo vincular con certeza una tarjeta terminada al envío original.', 'uncertain');
              continue;
            }
            const assignedRej = rejectedTiles[ui] || rejectedTiles[rejectedTiles.length - 1] || null;
            const retryDecision = canRetryRejectedVideo({
              attempt,
              policyForbidsRetry: Boolean(assignedRej?.policyForbidsRetry),
            });
            if (attempt === 1 && retryDecision.allowed) {
              retryNextRound.push(leftoverScene);
              continue;
            }
            if (assignedRej) {
              const rejMsg = `Rechazado en Google Flow: ${assignedRej.notice}`;
              if (typeof coreApi.recordMissingFlowScene === 'function') {
                try {
                  coreApi.recordMissingFlowScene(projectId, {
                    scene: Number(leftoverScene.scene),
                    reason: rejMsg,
                    code: 'FLOW_TILE_REJECTED',
                  });
                } catch {}
              }
              pendingScenes.push({
                scene: leftoverScene.scene,
                reason: rejMsg,
                code: 'FLOW_TILE_REJECTED',
                recordedMissing: true,
              });
            } else {
              pendingScenes.push({
                scene: leftoverScene.scene,
                reason: 'No se encontró tarjeta de video lista con la instrucción correspondiente en Google Flow.',
                code: 'FLOW_PROMPT_MATCH_MISSING',
              });
            }
          }
          writeFlowState(state, overrides);
          timing.phaseBMs += Math.max(0, Math.round(nowFn() - collectionStartMs) - (timing.phaseCMs - priorDownloadMs));
          return unmatchedScenes.length;
        };
        const verifyAndAcceptRecoveryCandidate = async (recoveredScene, submission, candidates, spinningScenes) => {
          const directVerified = candidates.filter((c) => !c.requiresFullPromptVerification);
          const needsRedo = candidates.filter((c) => c.requiresFullPromptVerification);

          if (needsRedo.length > 0) {
            if (needsRedo.some((c) => c.tile.hasSpinner && !c.tile.hasReadyVideo)) {
              spinningScenes.add(Number(recoveredScene.scene));
              return { status: 'spinning', candidate: null };
            }
            const readyNeedsRedo = needsRedo.filter((c) => c.tile.hasReadyVideo || c.tile.policyRejected);
            if (readyNeedsRedo.length === 0) {
              return { status: 'none', candidate: null };
            }
            if (readyNeedsRedo.length > 4) {
              return { status: 'ambiguous', candidate: null };
            }
            for (const cand of readyNeedsRedo) {
              const restored = await readFullRestoredTilePrompt(page, cand.tile);
              const check = verifyFullRestoredPromptMatch(restored, recoveredScene, submission);
              if (check.ok) {
                directVerified.push({ ...cand, verifiedByPromptSha256: true });
              }
            }
          }

          if (directVerified.length > 1) return { status: 'ambiguous', candidate: null };
          if (directVerified.length === 0) return { status: 'none', candidate: null };
          return { status: 'matched', candidate: directVerified[0] };
        };

        const findRecoveryCards = async (rows, deadline) => {
          const observed = new Map();
          const known = new Map();
          for (const [scene, row] of rows) {
            if (row.tileId) known.set(row.tileId, { ...allScenes.find(s => s.scene === scene),
              reservedAttempt: row.attempt, recoveredSubmission: row });
          }
          let fullyScanned = false;
          let truncated = false;
          await scrollFlowGrid(page, { reset: true });
          for (let view = 0; view < 40; view += 1) {
            const snap = await readGrid({ collecting: true });
            guardCardSignals(snap, tile => {
              const matched = known.get(tile.tileId);
              return matched && !extractSceneTags(tile.dataPrompt || tile.scopedPrompt)
                .some(num => num !== Number(matched.scene)) ? matched : null;
            }, true);
            truncated ||= Boolean(snap.truncated);
            for (const tile of snap.tiles) if (tileKey(tile)) observed.set(tileKey(tile), tile);
            const haveAllIds = [...rows.values()].every(row => row.tileId && observed.has(row.tileId));
            if (haveAllIds) break;
            if (!(await scrollFlowGrid(page))) {
              fullyScanned = !truncated;
              break;
            }
            if (deadline !== null && nowFn() >= deadline) break;
            await sleepFn(160);
          }
          const matchedCards = new Map();
          const absent = new Set();
          const conflictingCards = new Set();
          const ambiguous = new Set();
          const spinningScenes = new Set();
          const claimedInPass = new Set();
          const occupied = new Map();
          for (const [number, submission] of rows) {
            const spec = allScenes.find(s => Number(s.scene) === number);
            const recoveredScene = { ...spec, reservedAttempt: submission.attempt, recoveredSubmission: submission };
            const priorIds = new Set([
              ...(Array.isArray(submission.baselineTileIds) ? submission.baselineTileIds : []),
              ...((spec?.visualAttempt?.submissions || [])
                .filter((sub) => Number(sub?.attempt) < Number(submission.attempt))
                .map((sub) => sub?.tileId)
                .filter(Boolean)),
            ]);
            const { candidates } = discoverRecoveryCandidates(
              recoveredScene,
              submission,
              [...observed.values()].filter(tile => compatibleCard(tile, recoveredScene)),
              fullyScanned,
              coreApi,
              { knownProjectTileIds: priorIds, claimedTileKeys: claimedInPass,
                projectUrl: projectIdentity(activeProjUrl, baseUrl) },
            );
            if (!candidates.length) {
              if (fullyScanned && observed.size && ![...observed.values()].some(tile =>
                tile.hasSpinner || extractSceneTags(tile.dataPrompt || tile.scopedPrompt).includes(number))) {
                absent.add(number);
              }
              continue;
            }

            let verified;
            try {
              verified = await verifyAndAcceptRecoveryCandidate(recoveredScene, submission, candidates, spinningScenes);
            } catch (error) {
              if (error.code !== 'FLOW_COMPOSER_OCCUPIED') throw error;
              occupied.set(number, error);
              continue;
            }
            if (verified.status === 'ambiguous') {
              ambiguous.add(number);
              continue;
            }
            if (verified.status !== 'matched' || !verified.candidate) {
              continue;
            }
            const matchTile = verified.candidate.tile;
            const key = tileKey(matchTile);
            const conflict = matchedCards.get(key);
            if (conflict || conflictingCards.has(key)) {
              if (conflict) ambiguous.add(Number(conflict.scene.scene));
              ambiguous.add(number);
              matchedCards.delete(key);
              conflictingCards.add(key);
            } else {
              claimedInPass.add(key);
              matchedCards.set(key, {
                scene: recoveredScene,
                submission,
                verifiedByPromptSha256: true,
                verifiedTileId: matchTile.tileId || null,
              });
            }
          }
          return { matchedCards, ambiguous, spinningScenes, occupied, absent };
        };

        const recoverExistingCards = async (rows, deadline = null, { allowRetry = false, preserveMontage = true, fallbackErrors = null } = {}) => {
          const remaining = new Map();
          const recoveredRetryScenes = [];
          const everSpinning = new Set();
          for (const [number, row] of rows) {
            inFlight.set(number, row.attempt);
            const earlierPending = pendingScenes.findIndex(p => p.scene === number);
            if (earlierPending >= 0) pendingScenes.splice(earlierPending, 1);
            if (projectIdentity(row.projectUrl, baseUrl) === projectIdentity(activeProjUrl, baseUrl)) remaining.set(number, row);
            else pendingVisual(number, 'FLOW_SUBMIT_UNCERTAIN', 'El registro del envío apunta a otro proyecto de Flow.', 'uncertain');
          }
          while (remaining.size) {
            const { matchedCards, ambiguous, spinningScenes, occupied, absent } = await findRecoveryCards(remaining, deadline);
            if (retryScene && allowRetry && deadline === null && !fallbackErrors) {
              const number = Number(retryScene);
              const item = targetScenes.find(s => Number(s.scene) === number);
              const missingSend = { reservedAt: remaining.get(number)?.reservedAt, checkedAt: nowFn() };
              if (absent.has(number) && canRetryPresenterAttempt(item?.visualAttempt, missingSend)) {
                remaining.delete(number);
                inFlight.delete(number);
                recoveredRetryScenes.push({ ...item, missingSend });
              }
            }
            for (const [number, error] of occupied) {
              remaining.delete(number);
              pendingVisual(number, error.code, error.message, 'uncertain');
            }
            for (const scNum of spinningScenes) everSpinning.add(scNum);
            for (const number of ambiguous) {
              remaining.delete(number);
              pendingVisual(number, 'FLOW_CARD_AMBIGUOUS', 'Hay varias tarjetas compatibles con el envío. Falta una identificación verificable.', 'uncertain');
            }
            if (matchedCards.size) {
              const matchedScenes = [...matchedCards.values()].map(item => item.scene);
              for (const item of matchedScenes) remaining.delete(Number(item.scene));
              triggerDialogueWarmup();
              await collectSubmittedRound({
                submittedInRound: matchedScenes,
                recoveredCards: matchedCards,
                retryNextRound: recoveredRetryScenes,
                allowRetryInRound: allowRetry,
                preserveMontageOnRegister: preserveMontage,
                deadline,
              });
            }
            if (deadline === null || nowFn() >= deadline || !remaining.size) break;
            await sleepFn(Math.min(600, deadline - nowFn()));
            if (page._sleepFn) await new Promise(resolve => setImmediate(resolve));
          }
          for (const number of remaining.keys()) {
            const fbErr = fallbackErrors?.get(number);
            if (fbErr && !everSpinning.has(number)) {
              pendingVisual(number, fbErr.code, fbErr.message);
            } else {
              pendingVisual(
                number,
                'FLOW_SUBMIT_UNCERTAIN',
                everSpinning.has(number)
                  ? 'La tarjeta seguía generándose al terminar la ventana de Flow.'
                  : 'Falta una tarjeta identificable del envío previo en el proyecto de Flow.',
                'uncertain',
              );
            }
          }
          return recoveredRetryScenes;
        };

        let setupFailure = null;
        let recoveredRetries = [];
        if (recoveryRows.size) {
          if (recoveryProject) {
            await page.goto(recoveryProject);
            assertPageHealthyAndCheckSnapAlerts(await inspectPageSecurityAndAccount(page), null);
            await waitForFlowProjectHydrated(page, {
              timeoutMs: isMockLaunch ? 500 : 20000,
              gridWaitMs: isMockLaunch ? 0 : 10000,
            });
            const currentUrl = await page.evaluate(() => String(window.location.href));
            assertPageHealthyAndCheckSnapAlerts(await inspectPageSecurityAndAccount(page), null);
            if (projectIdentity(currentUrl, baseUrl) !== recoveryProject) {
              throw Object.assign(new Error('Flow no abrió el proyecto original de los envíos pendientes.'), { code: 'FLOW_COMPOSER_MISSING' });
            }
            activeProjUrl = recoveryProject;
            await verifyActiveAccount(page, state.account.expectedEmail, { baseUrl });
            diagnosticPage = page;
            const originalDeadline = Math.max(...[...recoveryRows.values()]
              .map(row => Date.parse(row.reservedAt || '') + generationTimeoutMs).filter(Number.isFinite));
            recoveredRetries = await recoverExistingCards(
              recoveryRows,
              !collectOnly && originalDeadline > nowFn() ? originalDeadline : null,
              { allowRetry: !collectOnly },
            );
          } else {
            for (const number of recoveryRows.keys()) {
              pendingVisual(number, 'FLOW_SUBMIT_UNCERTAIN', 'Falta una identidad verificable del proyecto de Flow para recuperar el envío.', 'uncertain');
            }
          }
        }
        const generationTargets = collectOnly
          ? []
          : [
              ...targetScenes.filter(item => !recoveryRows.has(Number(item.scene)) && (retryPresenter || !item.visualFallback)),
              ...recoveredRetries,
            ];
        if (generationTargets.length) {
          if (visualFallback && requestObj.flowBlocker) {
            throw Object.assign(new Error(requestObj.flowBlocker.reason), { code: requestObj.flowBlocker.code });
          }
          evaluateCooldownBlock(state, { now: nowFn(), requiresCredits: true });
          activeProjUrl = await openProjectForGeneration();
          await assertComposerEmpty(page);
          if (visualFallback) {
            const initialScan = await scanAllProjectTileIds(page);
            recordKnownProjectTileIds(activeProjUrl, initialScan.tileIds);
          }
          const firstScene = generationTargets[0];
          const firstSpec = firstScene.flowSpec || {};
          const firstDurationSec = Number(firstSpec.durationSec ?? firstScene.flowDurationSec ?? firstScene.duration);
          await setupSessionVideoMode(page, {
            durationSec: Number.isFinite(firstDurationSec) && firstDurationSec > 0 ? firstDurationSec : null,
            requireExactDuration: false,
          }).catch((error) => {
            if (!supportJob) state.account.configurationCheck = {
              checkedAt: new Date(nowFn()).toISOString(), configuration: error.configuration || null,
              issue: error.code || 'FLOW_SETTINGS_POPOVER_UNAVAILABLE',
            };
            if (!visualFallback || !FLOW_SAFE_PRE_SUBMIT_FAILURES.has(error.code)) throw error;
            setupFailure = error;
            for (const item of generationTargets) pendingVisual(item.scene, error.code, error.message);
          });
        }
        let batchToSubmit = (setupFailure ? [] : generationTargets).map((s) =>
          antiSubtitles || s?.validation?.burnedInSubtitles === true
            ? { ...s, burnedSubtitles: true }
            : s,
        );
        let attempt = 1;

        while (batchToSubmit.length > 0 && attempt <= 2) {
          if (attempt > 1 && !isMockLaunch) {
            const hasBox = await page.evaluate(() => Boolean(document.querySelector('flow-prompt-box'))).catch(() => false);
            if (!hasBox && activeProjUrl) {
              await page.goto(activeProjUrl).catch(() => {});
              await sleepFn(1200);
            }
            await verifyActiveAccount(page, state.account.expectedEmail, { baseUrl });
          }
          if (attempt > 1 && visualFallback) {
            const retryScan = await scanAllProjectTileIds(page);
            recordKnownProjectTileIds(activeProjUrl, retryScan.tileIds);
          }
          if (attempt === 1) {
            timing.bootMs = Math.max(0, Math.round(nowFn() - runStartMs));
          }

          const retryNextRound = [];
          const totalWaves = Math.ceil(batchToSubmit.length / waveSize);
          for (let waveStart = 0; waveStart < batchToSubmit.length; waveStart += waveSize) {
            const waveScenes = batchToSubmit.slice(waveStart, waveStart + waveSize);
            const waveNum = Math.floor(waveStart / waveSize) + 1;
            const waveTag = totalWaves > 1 ? ` · ola ${waveNum}/${totalWaves}` : '';
            const submittedInRound = [];
            let deferredBudgetError = null;
            let deferredGenerationTimeout = null;
            let deferredUncertainSubmit = null;
            const unconfirmedRows = new Map();

            // Phase A: Submit scenes in this concurrency-capped wave (max 4 concurrent by default)
            const phaseAStartMs = nowFn();
            for (let idx = 0; idx < waveScenes.length; idx += 1) {
              const sceneItem = waveScenes[idx];
              const slotKey = `${projectId}:scene-${sceneItem.scene}`;
              let reservedAttempt = attempt;
              let reservation = null;
              telemetryApi?.updateProjectStep(flowStepHandle, {
                label: `Enviando Escena ${sceneItem.scene}/${allScenes.length} (${idx + 1}/${waveScenes.length}${waveTag})`,
                detail: `${completedScenes.length}/${totalRunTargets} clips listos${attempt > 1 ? ` · reintento ${attempt}` : ''}`,
              });

              try {
                evaluateCooldownBlock(state, { now: nowFn() });
                // One account-wide clock, including later waves, retries and restarts.
                const delay = computePacingDelayMs(state, { now: nowFn() });
                if (delay > 0) {
                  await sleepFn(delay);
                  if (waveStart > 0 && idx === 0) {
                    timing.interWavePausesMs.push(delay);
                    timing.interWavePauseMs += delay;
                  } else timing.interSubmitPausesMs.push(delay);
                }
                if (submittedInRound.length) {
                  const recent = await readGrid();
                  assertPageHealthyAndCheckSnapAlerts(null, recent);
                  guardCardSignals(recent, tile => matchSubmittedTile(tile, submittedInRound, coreApi));
                }
                await dismissOverlays(page);

                const reqFlowDurationSec = Number(
                  sceneItem.flowSpec?.durationSec ?? sceneItem.flowDurationSec ?? sceneItem.duration,
                );
                await setExactSceneDuration(page, reqFlowDurationSec, FLOW_PRESENTER_SPEC);

                let effectivePromptScaffold = sceneItem.promptScaffoldEn;
                if ((sceneItem.retryReason || sceneItem.burnedSubtitles) && typeof coreApi.buildFlowPromptScaffoldEn === 'function') {
                  const retryBlueprint =
                    Array.isArray(sceneItem.blueprintUnions) && sceneItem.blueprintUnions.length
                      ? { uniones: sceneItem.blueprintUnions }
                      : null;
                  const totalBlueprintCount = Number(requestObj.totalBlueprintScenes) || allScenes.length;
                  effectivePromptScaffold = coreApi.buildFlowPromptScaffoldEn(
                    {
                      escena: sceneItem.scene,
                      duracion_seg: sceneItem.duration,
                      flow_duracion_seg: reqFlowDurationSec,
                      copy: sceneItem.copy,
                      direction: sceneItem.direction,
                      emocion_principal: sceneItem.emotion,
                      palabras_enfasis: sceneItem.palabrasEnfasis,
                      ...(sceneItem.emocionDetalle ? { emocion: sceneItem.emocionDetalle } : {}),
                      ...(sceneItem.framingHint ? { framingHint: sceneItem.framingHint } : {}),
                      ...(sceneItem.hookCameraPreset ? { hookCameraPreset: sceneItem.hookCameraPreset } : {}),
                    },
                    retryBlueprint,
                    Math.max(0, Number(sceneItem.scene) - 1),
                    totalBlueprintCount,
                    {
                      emotionOverride: sceneItem.emotion,
                      emphasisOverride: sceneItem.palabrasEnfasis,
                      backdrop: requestObj.background,
                      visualStyle: sceneItem.flowSpec?.visualStyle,
                      flowDurationSec: reqFlowDurationSec,
                      retryReason: sceneItem.retryReason,
                      burnedSubtitles: Boolean(sceneItem.burnedSubtitles),
                      ...(sceneItem.hookCameraPreset ? { hookCameraPreset: sceneItem.hookCameraPreset } : {}),
                      ...(Array.isArray(sceneItem.omittedWords) && sceneItem.omittedWords.length
                        ? { omittedWords: sceneItem.omittedWords }
                        : {}),
                    },
                  );
                }
                if (
                  sceneItem.burnedSubtitles &&
                  typeof effectivePromptScaffold === 'string' &&
                  !effectivePromptScaffold.includes(FLOW_ANTI_SUBTITLES_REINFORCEMENT_EN)
                ) {
                  effectivePromptScaffold = `${effectivePromptScaffold}\n${FLOW_ANTI_SUBTITLES_REINFORCEMENT_EN}`;
                }
                const bodyAfterMention = stripLeadingCharacterMention(
                  effectivePromptScaffold,
                  sceneItem.flowSpec?.characterMention || '@personaje_ciro',
                );
                const expectedSpokenCopy =
                  !sceneItem.direction?.acting && typeof coreApi.formatFlowSpokenDialogue === 'function'
                    ? coreApi.formatFlowSpokenDialogue(sceneItem.copy)
                    : sceneItem.copy;
                const expectedVisualBlock =
                  typeof coreApi.resolveFlowVisualBlockEn === 'function'
                    ? coreApi.resolveFlowVisualBlockEn(sceneItem, { idx: Math.max(0, Number(sceneItem.scene) - 1) })
                    : (coreApi.FLOW_FIXED_VISUAL_BLOCK_EN || '');

                const appendDiag = supportJob
                  ? await prepareSupportPrompt(page, bodyAfterMention, reqFlowDurationSec)
                  : await preparePresenterPrompt(page, state, overrides, bodyAfterMention,
                    [expectedVisualBlock.slice(0, 80), expectedSpokenCopy].filter(Boolean), reqFlowDurationSec);
                if (appendDiag.flattenedToSingleLine) {
                  timing.flattenedToSingleLineCount += 1;
                }

                // Take the baseline immediately before reserving and clicking Generate.
                await verifyActiveAccount(page, state.account.expectedEmail, { baseUrl });
                const beforeSnap = await readGrid();
                assertPageHealthyAndCheckSnapAlerts(null, beforeSnap);
                guardCardSignals(beforeSnap, tile => matchSubmittedTile(tile, submittedInRound, coreApi));
                const submitPt = await waitForSubmitButtonReady(page);
                if (supportJob) await assertSupportPrompt(page, bodyAfterMention);
                else await assertSavedCharacterChip(page, appendDiag.characterName, appendDiag.entityId);
                activeSlots[slotKey] = {
                  scene: sceneItem.scene,
                  title: sceneItem.sceneTitle || null,
                  projectUrl: activeProjUrl,
                  attempt,
                  startedAt: new Date(nowFn()).toISOString(),
                };
                // Bind the episode before the first reservation, including
                // silent support shots and interrupted/uncertain submissions.
                if (state.workspaces.byProduction[projectId] !== activeProjUrl) {
                  state.workspaces.byProduction[projectId] = activeProjUrl;
                  writeFlowState(state, overrides);
                }
                if (visualFallback) {
                  const knownForProj = getKnownProjectTileIds(activeProjUrl);
                  const disqualifiedForScene = disqualifiedClipsByScene.get(Number(sceneItem.scene));
                  reservation = {
                    accountId: overrides.accountId,
                    ...(sceneItem.missingSend ? { missingSend: sceneItem.missingSend } : {}),
                    projectUrl: projectIdentity(activeProjUrl, baseUrl),
                    promptSha256: promptDigest(bodyAfterMention, sceneItem.flowSpec?.characterMention),
                    baselineTileIds: [
                      ...new Set([
                        ...knownForProj,
                        ...beforeSnap.tiles.map(tile => tile.tileId).filter(Boolean),
                      ]),
                    ],
                    ...(disqualifiedForScene?.size ? { disqualifiedClipShas: [...disqualifiedForScene] } : {}),
                    reservedAt: new Date(nowFn()).toISOString(), durationSec: reqFlowDurationSec,
                  };
                  reservedAttempt = coreApi.reserveFlowVisualAttempt(projectId, { scene: Number(sceneItem.scene), reservation, ...flowScope });
                  if (!reservedAttempt) {
                    delete activeSlots[slotKey];
                    pendingScenes.push(pendingVisualAttempt(sceneItem.scene, sceneItem.visualAttempt) || {
                      scene: sceneItem.scene, code: 'FLOW_ATTEMPTS_EXHAUSTED',
                      reason: 'Flow ya no admite otro intento seguro para esta escena.', fallbackEligible: true,
                    });
                    continue;
                  }
                  inFlight.set(Number(sceneItem.scene), reservedAttempt);
                }
                // Persist immediately before dispatch so an interrupted click is
                // still subject to spacing and the reservation cannot be spent twice.
                state.pacing.lastStartedAt = new Date(nowFn()).toISOString();
                writeFlowState(state, overrides);
                await page.clickPoint(submitPt.x, submitPt.y);
                submittedThisSession = true;
                noteSubmission(Number(sceneItem.scene), reservedAttempt, 'submitted');
                const spawn = await awaitBurstCardSpawn(page, {
                  beforeSnap,
                  notStartedTimeoutMs,
                  nowFn,
                  sleepFn,
                  trackedScene: visualFallback ? sceneItem : null,
                  coreApi,
                  observe: visualFallback ? (snap, submitIdentity) => {
                    lastGrid = snap;
                    if (snap.signal || snap.pageSecurityStatus !== 'ok') return;
                    const current = { ...sceneItem, reservedAttempt, submitIdentity };
                    guardCardSignals(snap, tile => matchSubmittedTile(tile, [...submittedInRound, current], coreApi));
                  } : null,
                });
                if (visualFallback) noteSubmission(Number(sceneItem.scene), reservedAttempt, 'identified', { tileId: spawn.tileId });
                submittedInRound.push(visualFallback ? {
                  ...sceneItem,
                  submitIdentity: spawn,
                  reservedAttempt,
                  reservation: reservation ? { ...reservation, attempt: reservedAttempt, ...(spawn?.tileId ? { tileId: spawn.tileId } : {}) } : null,
                } : sceneItem);
              } catch (submitErr) {
                if (visualFallback) typeFlowTransportError(submitErr);
                delete activeSlots[slotKey];
                writeFlowState(state, overrides);
                handleDriverCooldownError(submitErr, state, overrides);

                if (visualFallback && inFlight.has(Number(sceneItem.scene))) {
                  if (fatal(submitErr)) settleSubmit(sceneItem.scene, 'uncertain');
                  else if (submitErr.code === 'FLOW_NOT_STARTED') {
                    pendingVisual(sceneItem.scene, 'FLOW_SUBMIT_UNCERTAIN',
                      'Flow no confirmó el resultado del envío. Se evita repetir una solicitud incierta.', 'uncertain');
                    unconfirmedRows.set(Number(sceneItem.scene), { ...reservation, attempt: reservedAttempt });
                    // A late tile must not be mistaken for the next scene's submission.
                    deferredUncertainSubmit = Object.assign(new Error('Flow no confirmó el envío anterior.'), { code: 'FLOW_NOT_STARTED' });
                    break;
                  } else throw submitErr;
                }

                if (generationOnly(submitErr.code) && submittedInRound.length > 0 && !providerPauseSeen) {
                  // An empty credit balance still allows collection. A rate limit stops all browser work.
                  deferredBudgetError = submitErr;
                  break;
                }
                if (fatal(submitErr)) {
                  throw submitErr;
                }
                if (visualFallback && FLOW_SAFE_PRE_SUBMIT_FAILURES.has(submitErr.code)) {
                  pendingVisual(sceneItem.scene, submitErr.code, submitErr.message);
                  continue;
                }
                if (!visualFallback && submitErr.code === 'FLOW_NOT_STARTED' && attempt === 1) {
                  retryNextRound.push(sceneItem);
                  continue;
                }
                if (visualFallback) throw submitErr;
                await dismissOverlays(page).catch(() => {});
                pendingScenes.push({
                  scene: sceneItem.scene,
                  reason: submitErr.message,
                  code: submitErr.code || 'FLOW_SCENE_FAILED',
                });
              }
            }
            timing.phaseAMs += Math.max(0, Math.round(nowFn() - phaseAStartMs));

            const collectionDeadline = nowFn() + generationTimeoutMs;
            if (submittedInRound.length > 0) {
              triggerDialogueWarmup();
              const phaseBStartMs = nowFn();
              if (!visualFallback) await awaitBurstGenerationComplete(page, {
                expectedCount: submittedInRound.length,
                generationTimeoutMs,
                collecting: Boolean(deferredBudgetError),
                nowFn,
                sleepFn,
                onProgress: ({ readyCount, activeSpinners }) => {
                  telemetryApi?.updateProjectStep(flowStepHandle, {
                    label: `Generando ${submittedInRound.length} clips en paralelo${waveTag}`,
                    detail: `${readyCount}/${submittedInRound.length} generados · ${activeSpinners} en curso`,
                  });
                },
              });
              timing.phaseBMs += Math.max(0, Math.round(nowFn() - phaseBStartMs));

              const downloadRecoveryEntries = visualFallback ? new Map() : null;
              const unfinished = await collectSubmittedRound({
                submittedInRound, attempt, retryNextRound, waveTag,
                deadline: visualFallback ? collectionDeadline : null,
                downloadRecoveryRows: downloadRecoveryEntries,
              });
              if (visualFallback && downloadRecoveryEntries && downloadRecoveryEntries.size > 0 && !deferredBudgetError) {
                const retryWaitMs = Math.min(1500, Math.max(0, collectionDeadline - nowFn()));
                if (retryWaitMs > 0) await sleepFn(retryWaitMs);
                const retryRows = new Map();
                const retryFallbackErrors = new Map();
                for (const [scNum, entry] of downloadRecoveryEntries.entries()) {
                  retryRows.set(scNum, entry.row);
                  retryFallbackErrors.set(scNum, entry.error);
                }
                const recRetries = await recoverExistingCards(
                  retryRows,
                  collectionDeadline > nowFn() ? collectionDeadline : null,
                  { allowRetry: true, preserveMontage: false, fallbackErrors: retryFallbackErrors },
                );
                if (recRetries.length) retryNextRound.push(...recRetries);
              }
              if (visualFallback && unfinished) {
                deferredGenerationTimeout = Object.assign(new Error('Se agotó la ventana de generación de Google Flow.'), { code: 'FLOW_GENERATION_TIMEOUT' });
              }
            }

            if (deferredBudgetError) {
              throw deferredBudgetError;
            }
            if (deferredGenerationTimeout) throw deferredGenerationTimeout;
            if (deferredUncertainSubmit) {
              await recoverExistingCards(unconfirmedRows);
              throw deferredUncertainSubmit;
            }
          }

          batchToSubmit = retryNextRound;
          attempt += 1;
        }
        // If any scene queued for dialogue retry failed in attempt 2 (e.g. rejected/unmatched), preserve its attempt 1 Save-Best clip ONLY if it passed both subtitle OCR and phonetic quality gates!
        for (const [scNum, prevBest] of bestAttemptByScene.entries()) {
          if (
            completedScenes.some((c) => Number(c.scene) === scNum) ||
            candidateScenes.some((c) => Number(c.scene) === scNum)
          ) {
            continue;
          }
          const prevDialogueFailed = Boolean(prevBest.dialogueFailed || isDialogueGateFailed(prevBest.audit));
          if (prevBest.burnedInSubtitles || prevDialogueFailed) {
            const failCode = prevBest.burnedInSubtitles ? 'FLOW_BURNED_SUBTITLES' : 'FLOW_DIALOGUE_UNVERIFIED';
            const failReason = prevBest.burnedInSubtitles
              ? 'El intento 1 tenía subtítulos quemados y el reintento en Google Flow no produjo un clip limpio.'
              : prevBest.audit?.lipMotion?.status === 'static'
                ? 'La boca permanecía cerrada durante la locución y el reintento no produjo una toma válida.'
                : `El intento 1 reprobó el gate fonético (${prevBest.audit?.dialogue || resolveDialogueRetryReason(prevBest.audit)}) y el reintento en Google Flow no produjo un clip válido.`;
            if (visualFallback) {
              if (!pendingScenes.some((p) => Number(p.scene) === scNum)) {
                pendingVisual(scNum, failCode, failReason);
              }
            } else {
              if (typeof coreApi.recordMissingFlowScene === 'function') {
                try {
                  coreApi.recordMissingFlowScene(projectId, {
                    scene: scNum,
                    reason: failReason,
                    code: failCode,
                    force: true,
                  });
                } catch {}
              }
              const existingPendingIdx = pendingScenes.findIndex((p) => Number(p.scene) === scNum);
              if (existingPendingIdx < 0) {
                pendingScenes.push({
                  scene: scNum,
                  reason: failReason,
                  code: failCode,
                  recordedMissing: true,
                });
              }
            }
            continue;
          }
          const restored = coreApi.registerFlow(projectId, {
            scene: scNum,
            file: prevBest.savedClipPath,
            remoteUrl: prevBest.remoteUrl,
            attempt: prevBest.attempt,
            skipDialogueCheck: true,
            flowScope,
            preserveMontage: visualFallback ? Boolean(prevBest.preserveMontage) : false,
            ...(prevBest.expectedDurationSec ? { expectedDurationSec: prevBest.expectedDurationSec } : {}),
          });
          let finalRec = restored;
          if (!restored.candidate && typeof coreApi.updateFlowSceneDialogueValidation === 'function' && (prevBest.audit || prevBest.ocr)) {
            const updatedPrev = coreApi.updateFlowSceneDialogueValidation(projectId, {
              scene: scNum,
              sha256: prevBest.sha256,
              dialogue: prevBest.audit?.dialogue || 'not_checked',
              lipMotion: prevBest.audit?.lipMotion,
              omittedWords: prevBest.audit?.omittedWords || [],
              repeatedSpans: prevBest.audit?.repeatedSpans || [],
              coverageRatio: prevBest.audit?.coverageRatio ?? null,
              tailTruncated: Boolean(prevBest.audit?.tailTruncated),
              gateTier: prevBest.audit?.gateTier || null,
              minWordScore: prevBest.audit?.minWordScore ?? null,
              minWindow3Score: prevBest.audit?.minWindow3Score ?? null,
              whisperTranscript: prevBest.audit?.whisperTranscript || null,
              ...(prevBest.ocr
                ? {
                    burnedInSubtitles: false,
                    ocrSamples: Array.isArray(prevBest.ocr.samples) ? prevBest.ocr.samples : [],
                  }
                : {}),
            });
            if (updatedPrev) finalRec = updatedPrev;
          }
          if (!finalRec.candidate) invokeSafeCallback(onSceneRegistered, finalRec);
          timing.firstApprovedClipMs ??= Math.max(0, nowFn() - runStartMs);
          const restoredEntry = {
            scene: finalRec.scene,
            file: finalRec.file,
            sha256: finalRec.sha256 || prevBest.sha256,
            attempt: prevBest.attempt,
            dialogue: prevBest.audit?.dialogue || 'not_checked',
            ...(prevBest.ocr ? { burnedInSubtitles: false } : {}),
            ...(prevBest.audit?.gateTier ? { gateTier: prevBest.audit.gateTier } : {}),
            ...(typeof prevBest.audit?.coverageRatio === 'number' ? { coverageRatio: prevBest.audit.coverageRatio } : {}),
            ...(Array.isArray(prevBest.audit?.omittedWords) && prevBest.audit.omittedWords.length
              ? { omittedWords: prevBest.audit.omittedWords }
              : {}),
            ...(Array.isArray(prevBest.audit?.repeatedSpans) && prevBest.audit.repeatedSpans.length
              ? { repeatedSpans: prevBest.audit.repeatedSpans }
              : {}),
            ...(prevBest.audit?.tailTruncated ? { tailTruncated: true } : {}),
            saveBestKeptAttempt: prevBest.attempt,
            remoteUrl: finalRec.remoteUrl || prevBest.remoteUrl,
          };
          const inventory = finalRec.candidate ? candidateScenes : completedScenes;
          inventory.push(restoredEntry);
          const pendingIdx = pendingScenes.findIndex((p) => Number(p.scene) === scNum);
          if (pendingIdx >= 0) pendingScenes.splice(pendingIdx, 1);
        }
        if (submittedThisSession && !providerPauseSeen) {
          await refreshCreditBalance(page, state, overrides);
        }
      } finally {
        stopHeartbeat();
        for (const sceneNumber of inFlight.keys()) settleSubmit(sceneNumber, 'uncertain');
        for (const k of Object.keys(activeSlots)) {
          if (k === projectId || k.startsWith(`${projectId}:`)) delete activeSlots[k];
        }
        writeFlowState(state, overrides);
        releasePhoneticWorkerResources();
      }

      completedScenes.sort((a, b) => a.scene - b.scene);
      candidateScenes.sort((a, b) => a.scene - b.scene);
      pendingScenes.sort((a, b) => a.scene - b.scene);
      dialogueAuditReport.sort((a, b) => a.scene - b.scene);

      timing.totalMs = Math.max(0, Math.round(nowFn() - runStartMs));
      if (pendingScenes.length) await saveDiagnostic(pendingScenes.at(-1).code).catch(() => {});
      const fmtSec = (ms) => `${(ms / 1000).toFixed(1)}s`;
      telemetryApi?.endProjectStep(flowStepHandle, {
        status: pendingScenes.length === 0 ? 'ok' : 'partial',
        label: collectOnly ? `Recuperación de Google Flow (${timing.recoveredScenes} tomas)` : `Generación Google Flow (${completedScenes.length}/${totalRunTargets} clips)`,
        detail: `${completedScenes.length}/${totalRunTargets} clips listos · boot ${fmtSec(timing.bootMs)} · A ${fmtSec(timing.phaseAMs)} · B ${fmtSec(timing.phaseBMs)} · C ${fmtSec(timing.phaseCMs)}${timing.dialogueAuditMs ? ` · audit ${fmtSec(timing.dialogueAuditMs)}` : ''}`,
        meta: { timing },
      });
      flowStepHandle = null;

      const finalFlow = coreApi.status(projectId).flow;
      return {
        ok: pendingScenes.length === 0,
        projectId,
        revision: requestObj.revision,
        remoteProjectUrl: activeProjUrl,
        timing,
        completedScenes,
        ...(collectOnly || candidateScenes.length ? { candidateScenes } : {}),
        ...(dialogueAuditReport.length > 0 ? { dialogueAudit: dialogueAuditReport } : {}),
        pendingScenes,
        ...visualSummary,
        ...(visualFallback && finalFlow?.flowOutcome ? { flowOutcome: finalFlow.flowOutcome } : {}),
        flowStatus: compactFlowStatusSummary(finalFlow),
      };
    } catch (err) {
      handleDriverCooldownError(err, state, overrides);
      typeFlowTransportError(err);
      await saveDiagnostic(err.code || 'FLOW_INTERNAL_ERROR').catch(() => {});
      throw err;
    } finally {
      await browser.close();
    }
  } catch (outerErr) {
    if (visualFallback) {
      typeFlowTransportError(outerErr);
      timing.totalMs = Math.max(0, Math.round(nowFn() - runStartMs));
      outerErr.timing = timing;
      await saveDiagnostic(outerErr.code || 'FLOW_INTERNAL_ERROR').catch(() => {});
      if (outerErr?.code && (fatal(outerErr) || ['FLOW_GENERATION_TIMEOUT', 'FLOW_NOT_STARTED'].includes(outerErr.code))) {
        outerErr.completedScenes = [...completedScenes].sort((a, b) => a.scene - b.scene);
        outerErr.candidateScenes = [...candidateScenes].sort((a, b) => a.scene - b.scene);
        outerErr.pendingScenes = [...pendingScenes].sort((a, b) => a.scene - b.scene);
      }
    }
    if (flowStepHandle) {
      telemetryApi?.endProjectStep(flowStepHandle, { status: 'failed', detail: outerErr?.message || 'Error', meta: { timing } });
      flowStepHandle = null;
    }
    throw outerErr;
  } finally {
    releasePhoneticWorkerResources();
  }
}

module.exports = {
  flowProviderBlocker,
  FLOW_ANTI_SUBTITLES_REINFORCEMENT_EN,
  scoreFlowDialogueAudit,
  scoreFlowMultimodalAttempt,
  inspectClipBurnedSubtitles,
  summarizeLipMotion,
  inspectClipLipMotion,
  needsDialogueRetry,
  isDialogueGateFailed,
  readFlowDoctorState,
  inspectFlowAccount,
  loginFlowAccount,
  runProjectFlow,
};
