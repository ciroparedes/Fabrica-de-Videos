'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync, spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const baseCfg = require('../packages/core/config.cjs');
const stateMod = require('../packages/core/flow/state.cjs');
const accounts = require('../packages/core/flow/accounts.cjs');
const policyMod = require('../packages/core/flow/policy.cjs');
const cdpMod = require('../packages/core/flow/cdp.cjs');
const driverMod = require('../packages/core/flow/page-driver.cjs');
const flowMod = require('../packages/core/flow/index.cjs');
const { probeFlowVideo } = require('../packages/core/projects.cjs');

const studioRequire = createRequire(path.join(baseCfg.studioRoot, 'package.json'));
const ffmpegPath = studioRequire('ffmpeg-static');

function makeValidMp4(filePath, { color = 'navy', durationSec = 0.25, size = '64x96' } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  execFileSync(
    ffmpegPath,
    [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=${size}:r=24:d=${durationSec}`,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=16000:cl=mono',
      '-t',
      String(durationSec),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      filePath,
    ],
    { env: { ...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpegPath) }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return filePath;
}

/**
 * Dependency-free RFC-6455 WebSocket server + miniature stateful Google Flow CDP simulator.
 * Supports both legacy `<div class="flow-composer">` and realistic Live Flow `<flow-prompt-box>`
 * (ProseMirror `[contenteditable="true"]`, settings popover + `<input type="range">`,
 * `<flow-character-ingredient-chip>`, historical `<flow-tile-container>` cards, and `.cdk-overlay-container`).
 */
async function startMockFlowCdpServer(simConfig = {}) {
  const liveMode = Boolean(simConfig.liveMode);
  const initialHistoricalCount = Number(simConfig.historicalTileCount || 0);
  const initialTiles = [];
  for (let i = 1; i <= initialHistoricalCount; i += 1) {
    initialTiles.push({
      id: `hist-tile-${i}`,
      polls: 99,
      mode: 'ready',
      videoSrc: `https://flow.google.com/media/historical-${i}.mp4`,
      prompt: `Historical old video ${i}`,
    });
  }
  if (liveMode && simConfig.characterAvailable !== false) {
    initialTiles.push({
      id: 'char-ciro-tile',
      polls: 99,
      mode: 'character',
      videoSrc: '',
      prompt: '',
    });
  }

  const state = {
    liveMode,
    cookiesPolls: 0,
    networkCookiesPolls: 0,
    storageCookiesErrors: 0,
    cookiesReadyAfterPolls: simConfig.cookiesReadyAfterPolls ?? 0,
    browserContextManagementUnsupported: Boolean(simConfig.browserContextManagementUnsupported),
    pageStorageCookiesSupported: Boolean(simConfig.pageStorageCookiesSupported),
    failNetworkGetCookies: Boolean(simConfig.failNetworkGetCookies),
    transientTargetFailurePolls: new Set(simConfig.transientTargetFailurePolls || []),
    extraTargets: Array.isArray(simConfig.extraTargets) ? simConfig.extraTargets : [],
    noOpenPageTargets: Boolean(simConfig.noOpenPageTargets),
    navigatedUrls: [],
    sessionCounter: 0,
    activeSessions: new Set(),
    activeEmail: simConfig.activeEmail ?? 'demo1@example.com',
    accountMenuOpen: false,
    accountMenuReads: 0,
    creditBalance: simConfig.creditBalance ?? 50,
    creditLabel: simConfig.creditLabel,
    hasCaptcha: Boolean(simConfig.hasCaptcha),
    loginRedirect: Boolean(simConfig.loginRedirect),
    publicLanding: Boolean(simConfig.publicLanding),
    missingEditor: Boolean(simConfig.missingEditor),
    characterAvailable: simConfig.characterAvailable !== false,
    creditExhaustedBanner: simConfig.creditExhaustedBanner ?? null,
    shuffleTilesOnSettle: Boolean(simConfig.shuffleTilesOnSettle),
    shuffledOnce: false,
    rejectFirstSubmit: Boolean(simConfig.rejectFirstSubmit),
    alwaysRejectScene: simConfig.alwaysRejectScene ?? null,
    policyRejectScene: simConfig.policyRejectScene ?? null,
    neverSettleScene: simConfig.neverSettleScene ?? null,
    neverSpawnScene: simConfig.neverSpawnScene ?? null,
    failFirstDownloadMenuWithStuckOverlay: Boolean(simConfig.failFirstDownloadMenuWithStuckOverlay),
    downloadAttempts: 0,
    downloadTileIds: [],
    settingsButtonClicks: 0,
    escapeKeyCount: 0,
    trashedTileIds: [],
    url: 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1',
    viewport: null,
    settingsOpen: false,
    addDialogOpen: false,
    contextMenuOpen: false,
    contextMenuTargetTileId: null,
    submode: 'ingredients',
    aspectRatio: '9:16',
    selectedModel: 'Omni 1.2 Flash',
    selectedResolution: '720p',
    selectedOutputs: 'x1',
    selectedDurationSec: simConfig.initialDurationSec ?? 8,
    availableDurations: simConfig.availableDurations || [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    promptValue: '',
    showCharacterSuggestion: false,
    boundCharacterChip: null,
    bindingAttempts: 0,
    projectUploadedAssets: ['Personaje_Ciro'],
    uploadedFilesCurrent: [],
    submissions: [],
    tiles: initialTiles,
    downloadPath: null,
    mp4Templates: Array.isArray(simConfig.mp4Templates) && simConfig.mp4Templates.length
      ? simConfig.mp4Templates
      : [simConfig.mp4TemplatePath].filter(Boolean),
    downloadCounter: 0,
  };

  const sockets = new Set();

  function sendWsText(socket, text) {
    if (socket.destroyed) return;
    const payload = Buffer.from(text, 'utf8');
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    socket.write(Buffer.concat([header, payload]));
  }

  function triggerBrowserDownload(emitEvent) {
    state.downloadAttempts += 1;
    state.downloadTileIds.push(state.contextMenuTargetTileId);
    if (state.failFirstDownloadMenuWithStuckOverlay && state.downloadAttempts === 1) {
      // Simulate a stuck overlay menu where no browser download starts
      state.contextMenuOpen = true;
      return;
    }
    const guid = `guid-${crypto.randomUUID()}`;
    emitEvent('Browser.downloadWillBegin', {
      guid,
      suggestedFilename: 'flow-result.mp4',
      url: 'https://flow.google.com/download/mock.mp4',
    });
    if (state.downloadPath) {
      fs.mkdirSync(state.downloadPath, { recursive: true });
      const dest = path.join(state.downloadPath, guid);
      if (simConfig.downloadContentBuffer) {
        fs.writeFileSync(dest, simConfig.downloadContentBuffer);
      } else {
        const targetTile = state.contextMenuTargetTileId
          ? state.tiles.find((t) => t.id === state.contextMenuTargetTileId)
          : null;
        const picked =
          targetTile?.templatePath || state.mp4Templates[state.downloadCounter % state.mp4Templates.length];
        state.downloadCounter += 1;
        if (simConfig.corruptDownloadScene && targetTile?.prompt.includes(simConfig.corruptDownloadScene)) {
          fs.writeFileSync(dest, fs.readFileSync(picked).subarray(0, 128));
        } else fs.copyFileSync(picked, dest);
      }
    }
    state.contextMenuOpen = false;
    state.contextMenuTargetTileId = null;
    setImmediate(() => {
      emitEvent('Browser.downloadProgress', { guid, state: 'completed' });
    });
  }

  function recordSubmission() {
    const subIndex = state.submissions.length + 1;
    const promptSnapshot = state.promptValue;
    const assignedTemplate = state.mp4Templates.length
      ? state.mp4Templates[(subIndex - 1) % state.mp4Templates.length]
      : null;
    state.submissions.push({
      subIndex,
      submode: state.submode,
      aspectRatio: state.aspectRatio,
      model: state.selectedModel,
      resolution: state.selectedResolution,
      duration: `${state.selectedDurationSec}s`,
      durationSec: state.selectedDurationSec,
      boundCharacterChip: state.boundCharacterChip,
      uploadedFiles: [...state.uploadedFilesCurrent],
      prompt: promptSnapshot,
    });
    const matchesAlwaysReject =
      state.alwaysRejectScene && promptSnapshot.includes(String(state.alwaysRejectScene));
    const policyRejected = state.policyRejectScene && promptSnapshot.includes(state.policyRejectScene);
    if (policyRejected || matchesAlwaysReject || (state.rejectFirstSubmit && subIndex === 1)) {
      state.tiles.unshift({
        id: `tile-${subIndex}`,
        polls: 0,
        mode: 'reject',
        policyRejected,
        videoSrc: '',
        prompt: promptSnapshot,
      });
    } else if (!state.neverSpawnScene || !promptSnapshot.includes(state.neverSpawnScene)) {
      state.tiles.unshift({
        id: `tile-${subIndex}`,
        polls: 0,
        mode: state.neverSettleScene && promptSnapshot.includes(state.neverSettleScene) ? 'never-settles' : 'success',
        videoSrc: `blob:https://flow.google.com/generated-tile-${subIndex}`,
        prompt: promptSnapshot,
        templatePath: assignedTemplate,
        ...(simConfig.nowFn ? {
          createdAt: new Date(simConfig.nowFn() + 1).toISOString(),
          shownAt: simConfig.nowFn() + (simConfig.showAfterMs ?? 0),
          readyAt: simConfig.nowFn() + (simConfig.generationDelayMs?.(promptSnapshot) ?? 0),
        } : {}),
      });
    }
    if (state.liveMode) {
      state.promptValue = '';
      state.boundCharacterChip = null;
      state.uploadedFilesCurrent = [];
    }
  }

  const avatarRect = { left: 730, top: 12, width: 36, height: 36 };
  const hitActions = [
    {
      name: 'account_menu',
      rect: avatarRect,
      run: () => {
        state.accountMenuOpen = true;
        state.accountMenuReads++;
      },
    },
    {
      name: 'live_settings_btn',
      rect: { left: 520, top: 540, width: 120, height: 36 },
      active: () => state.liveMode,
      run: () => {
        if (state.contextMenuOpen || state.addDialogOpen) {
          // Backdrop absorbs click if foreign overlay wasn't dismissed!
          state.contextMenuOpen = false;
          state.addDialogOpen = false;
          return;
        }
        state.settingsButtonClicks += 1;
        state.settingsOpen = !state.settingsOpen;
      },
    },
    {
      name: 'live_add_btn',
      rect: { left: 24, top: 540, width: 40, height: 36 },
      active: () => state.liveMode && !state.settingsOpen,
      run: () => {
        state.addDialogOpen = !state.addDialogOpen;
      },
    },
    {
      name: 'live_clear_btn',
      rect: { left: 460, top: 540, width: 44, height: 36 },
      active: () => state.liveMode && Boolean(state.promptValue || state.boundCharacterChip || state.uploadedFilesCurrent.length),
      run: () => {
        state.promptValue = '';
        state.boundCharacterChip = null;
        state.uploadedFilesCurrent = [];
      },
    },
    {
      name: 'live_dialog_upload',
      rect: { left: 60, top: 340, width: 140, height: 36 },
      active: () => state.liveMode && state.addDialogOpen,
      run: (emitEvent) => {
        emitEvent('Page.fileChooserOpened', { mode: 'selectSingle', backendNodeId: 77 });
      },
    },
    {
      name: 'live_dialog_char_ciro',
      rect: { left: 60, top: 390, width: 180, height: 36 },
      active: () => state.liveMode && (state.addDialogOpen || state.showCharacterSuggestion) && state.characterAvailable,
      run: () => {
        state.bindingAttempts += 1;
        state.boundCharacterChip = simConfig.dropFirstBinding && state.bindingAttempts === 1
          ? null : simConfig.wrongChip || 'Personaje_Ciro';
        state.showCharacterSuggestion = false;
        state.addDialogOpen = false;
        state.promptValue = state.promptValue.replace(/^@personaje_ciro\b/i, '').replace(/^@$/, '').trim();
      },
    },
    {
      name: 'live_dialog_uploaded_asset',
      rect: { left: 260, top: 390, width: 200, height: 36 },
      active: () => state.liveMode && state.addDialogOpen && state.projectUploadedAssets.length > 1,
      run: () => {
        const latestAsset = state.projectUploadedAssets[state.projectUploadedAssets.length - 1];
        if (!state.uploadedFilesCurrent.includes(latestAsset)) {
          state.uploadedFilesCurrent.push(latestAsset);
        }
        state.addDialogOpen = false;
      },
    },
    {
      name: 'videocam',
      rect: { left: 20, top: 60, width: 40, height: 30 },
      active: () => !state.liveMode || state.settingsOpen,
      run: () => {},
    },
    {
      name: 'chrome_extension',
      rect: { left: 70, top: 60, width: 40, height: 30 },
      active: () => !state.liveMode || state.settingsOpen,
      run: () => {
        state.submode = 'ingredients';
      },
    },
    {
      name: 'crop_9_16',
      rect: { left: 220, top: 60, width: 40, height: 30 },
      active: () => !state.liveMode || state.settingsOpen,
      run: () => {
        state.aspectRatio = '9:16';
      },
    },
    {
      name: 'prompt',
      rect: { left: 20, top: 480, width: 600, height: 55 },
      run: () => {},
    },
    {
      name: 'char_suggestion_legacy',
      rect: { left: 40, top: 420, width: 220, height: 36 },
      active: () => !state.liveMode && state.showCharacterSuggestion && state.characterAvailable,
      run: () => {
        state.boundCharacterChip = 'Personaje_Ciro';
        state.showCharacterSuggestion = false;
        state.promptValue = state.promptValue.replace(/@personaje_ciro/gi, '').trim();
      },
    },
    {
      name: 'submit',
      rect: { left: 700, top: 540, width: 50, height: 40 },
      run: () => recordSubmission(),
    },
    {
      name: 'more_vert_any_tile',
      rect: { left: 120, top: 200, width: 36, height: 3200 },
      active: () => state.liveMode && state.tiles.length > 0,
      run: (_emitEvent, clickPt) => {
        const idx = Math.max(0, Math.min(state.tiles.length - 1, Math.floor((clickPt.y - 200) / 80)));
        state.contextMenuTargetTileId = state.tiles[idx]?.id || null;
        state.contextMenuOpen = true;
      },
    },
    {
      name: 'menu_download_item',
      rect: { left: 140, top: 245, width: 160, height: 34 },
      active: () => state.contextMenuOpen,
      run: (emitEvent) => triggerBrowserDownload(emitEvent),
    },
    {
      name: 'menu_trash_item',
      rect: { left: 140, top: 285, width: 160, height: 34 },
      active: () => state.contextMenuOpen,
      run: () => {
        if (state.contextMenuTargetTileId) {
          const rmIdx = state.tiles.findIndex((t) => t.id === state.contextMenuTargetTileId);
          if (rmIdx !== -1) {
            state.trashedTileIds.push(state.tiles[rmIdx].id);
            state.tiles.splice(rmIdx, 1);
          }
        }
        state.contextMenuOpen = false;
        state.contextMenuTargetTileId = null;
      },
    },
    {
      name: 'download_tile_direct',
      rect: { left: 60, top: 200, width: 44, height: 3200 },
      active: () => !state.liveMode && state.tiles.length > 0,
      run: (emitEvent, clickPt) => {
        const idx = Math.max(0, Math.min(state.tiles.length - 1, Math.floor((clickPt.y - 200) / 80)));
        state.contextMenuTargetTileId = state.tiles[idx]?.id || null;
        triggerBrowserDownload(emitEvent);
      },
    },
  ];

  function createVirtualDom() {
    class MockElement {
      constructor({
        tagName,
        attrs = {},
        textContent = '',
        rect = { left: 10, top: 10, width: 50, height: 24 },
        children = [],
        options = null,
        onValueSet = null,
        onClick = null,
      }) {
        this.tagName = tagName.toUpperCase();
        this.attrs = { ...attrs };
        this._text = textContent;
        this._rect = rect;
        this.children = children;
        this.parentElement = null;
        for (const c of children) c.parentElement = this;
        this.options = options;
        this._value = attrs.value !== undefined ? String(attrs.value) : '';
        this._onValueSet = onValueSet;
        this._onClick = onClick;
        this.disabled = false;
        this.files = [];
        this.min = attrs.min !== undefined ? String(attrs.min) : '';
        this.max = attrs.max !== undefined ? String(attrs.max) : '';
        this.step = attrs.step !== undefined ? String(attrs.step) : '';
        this.classList = {
          contains: (cls) => String(this.attrs.class || '').split(/\s+/).includes(cls),
        };
      }
      get value() {
        return this._value;
      }
      set value(v) {
        this._value = String(v);
        if (this._onValueSet) this._onValueSet(String(v));
      }
      get textContent() {
        if (this.children.length > 0 && !this._text) {
          return this.children.map((c) => c.textContent).join(' ');
        }
        return this._text;
      }
      set textContent(v) {
        this._text = String(v);
      }
      get innerText() {
        return this.textContent;
      }
      get currentSrc() {
        return this.attrs.src || '';
      }
      get href() {
        return this.attrs.href || '';
      }
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
      }
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      }
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(this.attrs, k);
      }
      getBoundingClientRect() {
        return { ...this._rect };
      }
      scrollIntoView() {}
      focus() {}
      click() {
        if (typeof this._onClick === 'function') this._onClick();
      }
      dispatchEvent() {
        return true;
      }
      closest(selectorGroup) {
        let cur = this;
        while (cur) {
          if (matchesAny(cur, selectorGroup)) return cur;
          cur = cur.parentElement;
        }
        return null;
      }
      querySelectorAll(selectorGroup) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (matchesAny(child, selectorGroup)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
      querySelector(selectorGroup) {
        return this.querySelectorAll(selectorGroup)[0] || null;
      }
    }

    function matchesSingleSimple(el, rawSimple) {
      let s = rawSimple.trim();
      if (!s) return false;
      s = s.replace(/:not\([^)]*\)/g, '');
      const attrRe = /\[\s*([a-zA-Z0-9_-]+)(?:\s*(\*=|=)\s*["']?([^"'\]]+?)["']?(?:\s+i)?)?\s*\]/g;
      let m;
      while ((m = attrRe.exec(s)) !== null) {
        const [, attrName, op, expected] = m;
        const actual = el.getAttribute(attrName);
        if (actual === null) return false;
        if (op === '=' && actual.toLowerCase() !== String(expected).toLowerCase()) return false;
        if (op === '*=' && !actual.toLowerCase().includes(String(expected).toLowerCase())) return false;
      }
      const stripped = s.replace(attrRe, '').trim();
      if (!stripped) return true;
      if (stripped.startsWith('#')) return el.getAttribute('id') === stripped.slice(1);
      if (stripped.startsWith('.')) return el.classList.contains(stripped.slice(1));
      const [tagPart, ...classes] = stripped.split('.');
      if (tagPart && tagPart !== '*' && el.tagName !== tagPart.toUpperCase()) return false;
      for (const cls of classes) {
        if (cls && !el.classList.contains(cls)) return false;
      }
      return true;
    }

    function matchesCompound(el, selector) {
      const parts = selector.trim().match(/(?:[^\s[]+|\[[^\]]*\])+/g) || [];
      if (!parts.length) return false;
      if (!matchesSingleSimple(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && !matchesSingleSimple(cur, parts[i])) {
          cur = cur.parentElement;
        }
        if (!cur) return false;
        cur = cur.parentElement;
      }
      return true;
    }

    function matchesAny(el, selectorGroup) {
      return String(selectorGroup)
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .some((sel) => {
          if (sel.includes(':has(')) return false;
          return matchesCompound(el, sel);
        });
    }

    const iconBtn = (iconName, rect, selected = false, extraAttrs = {}) =>
      new MockElement({
        tagName: 'button',
        attrs: { role: 'radio', 'aria-checked': selected ? 'true' : 'false', ...extraAttrs },
        rect,
        children: [new MockElement({ tagName: 'mat-icon', textContent: iconName, rect })],
      });

    const headerEl = new MockElement({
      tagName: 'header',
      children: [
        new MockElement({
          tagName: 'button',
          attrs: { 'data-email': state.activeEmail, 'data-account-menu': 'true' },
          textContent: state.activeEmail,
          rect: avatarRect,
        }),
        new MockElement({
          tagName: 'span',
          attrs: { 'data-credit-balance': 'true' },
          textContent: `${state.creditBalance} credits`,
        }),
      ],
    });

    const bodyChildren = [headerEl];
    if (state.accountMenuOpen) {
      const label = state.creditLabel ?? `${state.creditBalance} Google Flow credits`;
      bodyChildren.push(new MockElement({
        tagName: 'div', attrs: { role: 'dialog' },
        textContent: `${state.panelEmail ?? state.activeEmail}\n${label}\nCredits refresh daily at 10:55 AM`,
      }));
    }

    if (state.liveMode) {
      const proseEditorChildren =
        simConfig.batchContainerMode && state.boundCharacterChip
          ? [
              new MockElement({
                tagName: 'flow-character-ingredient-chip',
                attrs: { contenteditable: 'false' },
                textContent: `${state.boundCharacterChip} close`,
              }),
              new MockElement({
                tagName: 'span',
                textContent: state.promptValue,
              }),
            ]
          : [];
      if (simConfig.entityBinding && state.boundCharacterChip) {
        proseEditorChildren.push(new MockElement({
          tagName: 'span',
          attrs: {
            class: 'mention-chip', contenteditable: 'false', 'data-reference-type': 'entity',
            'data-entity-id': 'ciro-entity', 'data-mention-id': simConfig.badEntityId ? 'other' : 'ciro-entity',
          },
          textContent: state.boundCharacterChip,
        }), new MockElement({ tagName: 'span', textContent: state.promptValue }));
      }
      const proseEditor = new MockElement({
        tagName: 'div',
        attrs: { contenteditable: 'true', role: 'textbox' },
        textContent: proseEditorChildren.length ? '' : state.promptValue,
        children: proseEditorChildren,
        rect: { left: 20, top: 480, width: 600, height: 55 },
      });
      const promptBoxChildren = [
        new MockElement({
          tagName: 'button',
          attrs: {
            class: 'add-menu-trigger',
            'aria-label': 'Agregar ingrediente',
            'aria-expanded': state.addDialogOpen ? 'true' : 'false',
          },
          textContent: 'add_2',
          rect: { left: 24, top: 540, width: 40, height: 36 },
        }),
        proseEditor,
        new MockElement({
          tagName: 'button',
          attrs: { 'aria-label': 'Botón de configuración' },
          textContent: `${state.selectedModel} crop_9_16 ${state.selectedResolution} ${state.selectedOutputs} ${state.selectedDurationSec}s`,
          rect: { left: 520, top: 540, width: 120, height: 36 },
        }),
        new MockElement({
          tagName: 'span',
          attrs: { 'data-credit-cost': 'true' },
          textContent: `${state.creditCost} créditos`,
        }),
        iconBtn('arrow_forward', { left: 700, top: 540, width: 50, height: 40 }, false, {
          'aria-label': 'Iniciar generación',
        }),
      ];

      if (state.promptValue || state.boundCharacterChip || state.uploadedFilesCurrent.length) {
        promptBoxChildren.push(
          new MockElement({
            tagName: 'button',
            attrs: { 'aria-label': 'Borrar instrucción' },
            textContent: 'close',
            rect: { left: 460, top: 540, width: 44, height: 36 },
          }),
        );
      }
      if (state.boundCharacterChip) {
        promptBoxChildren.push(
          new MockElement({
            tagName: 'flow-character-ingredient-chip',
            textContent: simConfig.entityBinding ? 'cancel accessibility_new' : state.boundCharacterChip,
            rect: { left: 80, top: 540, width: 120, height: 28 },
          }),
        );
      }
      for (const up of state.uploadedFilesCurrent) {
        promptBoxChildren.push(
          new MockElement({
            tagName: 'flow-ingredient-chip',
            attrs: { 'aria-label': `Ingrediente ${path.basename(up)}` },
            textContent: path.basename(up),
            rect: { left: 210, top: 540, width: 110, height: 28 },
          }),
        );
      }

      bodyChildren.push(
        new MockElement({
          tagName: 'flow-prompt-box',
          rect: { left: 16, top: 470, width: 760, height: 120 },
          children: promptBoxChildren,
        }),
      );

      const overlayChildren = [];
      if (state.settingsOpen) {
        const sliderIdx = Math.max(0, state.selectedDurationSec - 3);
        const rangeSlider = new MockElement({
          tagName: 'input',
          attrs: {
            type: 'range',
            'aria-label': 'Longitud del video',
            min: '0',
            max: '12',
            step: '1',
            value: String(sliderIdx),
          },
          rect: { left: 100, top: 180, width: 220, height: 24 },
          onValueSet: (rawVal) => {
            const candidateSec = Number(rawVal) + 3;
            if (state.availableDurations.includes(candidateSec)) {
              state.selectedDurationSec = candidateSec;
            }
          },
        });
        const durationWrap = new MockElement({
          tagName: 'div',
          attrs: { 'data-duration-control': 'true' },
          textContent: `Longitud: ${state.selectedDurationSec}s`,
          rect: { left: 90, top: 170, width: 260, height: 44 },
          children: [rangeSlider],
        });
        overlayChildren.push(
          new MockElement({
            tagName: 'div',
            attrs: { class: 'cdk-overlay-pane' },
            rect: { left: 16, top: 50, width: 420, height: 220 },
            children: [
              iconBtn('videocam', { left: 20, top: 60, width: 40, height: 30 }, true),
              iconBtn('chrome_extension', { left: 70, top: 60, width: 40, height: 30 }, state.submode === 'ingredients'),
              iconBtn('crop_9_16', { left: 220, top: 60, width: 40, height: 30 }, state.aspectRatio === '9:16'),
              new MockElement({
                tagName: 'button',
                attrs: { 'aria-label': 'Modelo seleccionado' },
                textContent: `${state.selectedModel} arrow_drop_down`,
                rect: { left: 20, top: 110, width: 180, height: 32 },
              }),
              new MockElement({
                tagName: 'button',
                attrs: { role: 'radio', 'aria-checked': 'true' },
                textContent: state.selectedResolution,
                rect: { left: 210, top: 110, width: 70, height: 32 },
              }),
              new MockElement({
                tagName: 'button',
                attrs: { role: 'radio', 'aria-checked': 'true' },
                textContent: state.selectedOutputs,
                rect: { left: 290, top: 110, width: 50, height: 32 },
              }),
              durationWrap,
            ],
          }),
        );
      }

      if (state.addDialogOpen || state.showCharacterSuggestion) {
        const dlgButtons = [
          new MockElement({
            tagName: 'button',
            attrs: { 'aria-label': 'Subir contenido' },
            textContent: 'Subir',
            rect: { left: 60, top: 340, width: 140, height: 36 },
          }),
        ];
        if (state.characterAvailable) {
          dlgButtons.push(
            new MockElement({
              tagName: 'button',
              textContent: simConfig.entityBinding ? '' : 'Personaje_Ciro',
              attrs: { role: 'option' },
              children: simConfig.entityBinding ? [
                new MockElement({ tagName: 'span', attrs: { class: 'asset-title' }, textContent: 'Personaje_Ciro' }),
                new MockElement({ tagName: 'span', attrs: { class: 'type-subtitle' }, textContent: 'Carácter' }),
                new MockElement({ tagName: 'span', textContent: 'favorite Se agregó a favoritos' }),
              ] : [],
              rect: { left: 60, top: 390, width: 180, height: 36 },
            }),
          );
        }
        if (state.projectUploadedAssets.length > 1) {
          const latestName = path.basename(state.projectUploadedAssets[state.projectUploadedAssets.length - 1]);
          dlgButtons.push(
            new MockElement({
              tagName: 'button',
              textContent: latestName,
              rect: { left: 260, top: 390, width: 200, height: 36 },
            }),
          );
        }
        overlayChildren.push(
          new MockElement({
            tagName: 'div',
            attrs: { role: 'dialog', class: 'cdk-overlay-pane' },
            rect: { left: 40, top: 320, width: 460, height: 140 },
            children: dlgButtons,
          }),
        );
      }

      if (state.contextMenuOpen) {
        overlayChildren.push(
          new MockElement({
            tagName: 'div',
            attrs: { class: 'cdk-overlay-backdrop' },
            rect: { left: 0, top: 0, width: 800, height: 1000 },
          }),
          new MockElement({
            tagName: 'div',
            attrs: { role: 'menu', class: 'cdk-overlay-pane' },
            rect: { left: 130, top: 235, width: 180, height: 100 },
            children: [
              new MockElement({
                tagName: 'button',
                attrs: { role: 'menuitem' },
                textContent: 'Descargar (720p)',
                rect: { left: 140, top: 245, width: 160, height: 34 },
              }),
              new MockElement({
                tagName: 'button',
                attrs: { role: 'menuitem', 'aria-label': 'Mover a la papelera' },
                textContent: 'delete Mover a la papelera',
                rect: { left: 140, top: 285, width: 160, height: 34 },
              }),
            ],
          }),
        );
      }

      if (overlayChildren.length > 0) {
        bodyChildren.push(
          new MockElement({
            tagName: 'div',
            attrs: { class: 'cdk-overlay-container' },
            rect: { left: 0, top: 0, width: 800, height: 1000 },
            children: overlayChildren,
          }),
        );
      }
    } else {
      const promptTextarea = new MockElement({
        tagName: 'textarea',
        attrs: { 'data-flow-prompt': 'true', value: state.promptValue },
        rect: { left: 20, top: 480, width: 600, height: 55 },
        onValueSet: (val) => {
          state.promptValue = val;
        },
      });
      promptTextarea._value = state.promptValue;

      const modelSelect = new MockElement({
        tagName: 'select',
        attrs: { 'data-control': 'model', value: state.selectedModel },
        options: ['Omni 1.2 Flash', 'example-sample-model - Lite'].map((t) => ({ value: t, textContent: t })),
        onValueSet: (val) => {
          state.selectedModel = val;
        },
      });
      const resSelect = new MockElement({
        tagName: 'select',
        attrs: { 'data-control': 'resolution', value: state.selectedResolution },
        options: ['720p', '1080p'].map((t) => ({ value: t, textContent: t })),
        onValueSet: (val) => {
          state.selectedResolution = val;
        },
      });
      const outSelect = new MockElement({
        tagName: 'select',
        attrs: { 'data-control': 'outputs', value: state.selectedOutputs },
        options: ['x1', 'x2'].map((t) => ({ value: t, textContent: t })),
        onValueSet: (val) => {
          state.selectedOutputs = val;
        },
      });
      const durSelect = new MockElement({
        tagName: 'select',
        attrs: { 'data-control': 'duration', value: `${state.selectedDurationSec}s` },
        options: state.availableDurations.map((d) => ({ value: `${d}s`, textContent: `${d}s` })),
        onValueSet: (val) => {
          state.selectedDurationSec = Number(String(val).replace(/[^\d]/g, '')) || state.selectedDurationSec;
        },
      });

      const fileInput = new MockElement({
        tagName: 'input',
        attrs: { type: 'file' },
      });
      fileInput.files = state.uploadedFilesCurrent.map((f) => ({ name: path.basename(f) }));

      const composerChildren = [
        iconBtn('videocam', { left: 20, top: 60, width: 40, height: 30 }, true),
        iconBtn('chrome_extension', { left: 70, top: 60, width: 40, height: 30 }, state.submode === 'ingredients'),
        iconBtn('crop_9_16', { left: 220, top: 60, width: 40, height: 30 }, state.aspectRatio === '9:16'),
        modelSelect,
        resSelect,
        outSelect,
        durSelect,
        fileInput,
        promptTextarea,
        new MockElement({
          tagName: 'span',
          attrs: { 'data-credit-cost': 'true' },
          textContent: `${state.creditCost} credits`,
        }),
        iconBtn('arrow_forward', { left: 700, top: 540, width: 50, height: 40 }, false),
      ];

      if (state.boundCharacterChip) {
        composerChildren.push(
          new MockElement({
            tagName: 'span',
            attrs: { 'data-character-chip': state.boundCharacterChip },
            textContent: state.boundCharacterChip,
          }),
        );
      }
      for (const up of state.uploadedFilesCurrent) {
        composerChildren.push(
          new MockElement({
            tagName: 'span',
            attrs: { 'data-ingredient-chip': path.basename(up) },
            textContent: path.basename(up),
          }),
        );
      }

      bodyChildren.push(
        new MockElement({
          tagName: 'div',
          attrs: { class: 'flow-composer', 'data-flow-composer': 'true' },
          textContent: `${state.selectedModel} ${state.selectedResolution} ${state.selectedDurationSec}s`,
          children: composerChildren,
        }),
      );

      if (state.showCharacterSuggestion && state.characterAvailable) {
        bodyChildren.push(
          new MockElement({
            tagName: 'div',
            attrs: { class: 'cdk-overlay-container' },
            children: [
              new MockElement({
                tagName: 'div',
                attrs: { role: 'option', 'data-character-option': 'true' },
                textContent: 'Personaje_Ciro',
                rect: { left: 40, top: 420, width: 220, height: 36 },
              }),
            ],
          }),
        );
      }
    }

    if (state.creditExhaustedBanner) {
      bodyChildren.push(
        new MockElement({
          tagName: 'flow-credit-banner',
          attrs: { role: 'alert' },
          rect: { left: 20, top: 120, width: 520, height: 40 },
          textContent: String(state.creditExhaustedBanner),
        }),
      );
    }

    if (state.hasCaptcha) {
      bodyChildren.push(
        new MockElement({
          tagName: 'iframe',
          attrs: { src: 'https://www.google.com/recaptcha/api2/anchor' },
        }),
      );
    }

    // Optionally shuffle settled video tiles out of order (preserving character tile) to prove prompt-read ordering!
    if (
      state.shuffleTilesOnSettle &&
      !state.shuffledOnce &&
      state.submissions.length >= 6 &&
      state.tiles.filter((t) => t.mode !== 'character').every((t) => t.polls >= 2)
    ) {
      state.shuffledOnce = true;
      const charTiles = state.tiles.filter((t) => t.mode === 'character');
      const vidTiles = state.tiles.filter((t) => t.mode !== 'character');
      // Deterministic out-of-order permutation: reverse half + interleave
      const permuted = [vidTiles[3], vidTiles[0], vidTiles[5], vidTiles[1], vidTiles[4], vidTiles[2]].filter(Boolean);
      state.tiles = [...permuted, ...vidTiles.slice(6), ...charTiles];
    }

    for (let idx = 0; idx < state.tiles.length; idx += 1) {
      const tile = state.tiles[idx];
      if (tile.shownAt && simConfig.nowFn?.() < tile.shownAt) continue;
      tile.polls += 1;
      const topY = 200 + idx * 80;
      if (tile.mode === 'character') {
        bodyChildren.push(
          new MockElement({
            tagName: 'flow-tile-container',
            attrs: { 'data-tile-id': tile.id },
            rect: { left: 20, top: topY, width: 220, height: 70 },
            textContent: 'Personaje_Ciro accessibility_new favorite',
            children: [
              new MockElement({
                tagName: 'flow-character-tile',
                textContent: 'Personaje_Ciro',
                rect: { left: 20, top: topY, width: 180, height: 60 },
              }),
              new MockElement({
                tagName: 'mat-icon',
                textContent: 'accessibility_new',
                rect: { left: 180, top: topY, width: 24, height: 24 },
              }),
            ],
          }),
        );
      } else if (tile.mode === 'reject' || tile.mode === 'limited') {
        const inProgress = tile.polls === 1;
        bodyChildren.push(
          new MockElement({
            tagName: 'flow-tile-container',
            attrs: { 'data-tile-id': tile.id },
            rect: { left: 20, top: topY, width: 220, height: 70 },
            textContent: tile.mode === 'limited' ? (tile.notice || 'Too many requests. Please try again later.') : inProgress
              ? '35%'
              : `No se pudo generar este video por una posible infracción de política.${tile.policyRejected ? ' No reenviar.' : ''}`,
          }),
        );
      } else {
        const inProgress = tile.mode === 'never-settles' || (tile.mode !== 'ready' && tile.polls === 1) ||
          (tile.readyAt && simConfig.nowFn?.() < tile.readyAt);
        const redoBtn = new MockElement({
          tagName: 'button',
          attrs: { 'aria-label': 'Volver a usar la instrucción' },
          textContent: 'redo',
          rect: { left: 0, top: 0, width: 0, height: 0 },
          onClick: () => {
            state.promptValue = tile.prompt || '';
            state.boundCharacterChip = 'Personaje_Ciro';
          },
        });
        const tileChildren = inProgress
          ? []
          : state.liveMode
            ? [
                new MockElement({
                  tagName: 'flow-video-tile',
                  rect: { left: 20, top: topY, width: 140, height: 64 },
                }),
                new MockElement({
                  tagName: 'video',
                  attrs: { src: tile.videoSrc },
                  rect: { left: 20, top: topY, width: 140, height: 64 },
                }),
                redoBtn,
                iconBtn('more_vert', { left: 120, top: topY, width: 36, height: 32 }, false, {
                  'aria-label': 'Más opciones',
                }),
              ]
            : [
                new MockElement({
                  tagName: 'video',
                  attrs: { src: tile.videoSrc },
                  rect: { left: 20, top: topY, width: 100, height: 60 },
                }),
                iconBtn('play_arrow', { left: 20, top: topY, width: 32, height: 32 }),
                iconBtn('download', { left: 60, top: topY, width: 44, height: 36 }),
              ];
        const tileEl = new MockElement({
          tagName: 'flow-tile-container',
          attrs: {
            ...(simConfig.batchContainerMode ? {} : { 'data-tile-id': tile.id }),
            ...(inProgress ? {} : { 'data-state': 'ready' }),
            ...(!simConfig.batchContainerMode && (!state.liveMode || simConfig.showCardPrompt) && tile.prompt
              ? { 'data-prompt': tile.prompt }
              : {}),
            ...(!simConfig.batchContainerMode && tile.createdAt ? { 'data-created-at': tile.createdAt } : {}),
          },
          rect: { left: 20, top: topY, width: 220, height: 70 },
          // Realistic Live Flow hides raw prompt and shows only AI summary title on the tile!
          textContent: inProgress ? '55%' : 'Presenter speaking about ChatGPT…',
          children: tileChildren,
        });
        if (simConfig.batchContainerMode) {
          const truncatedUiPrompt =
            tile.scopedPrompt ||
            (tile.prompt
              ? `Personaje_Ciro ${String(tile.prompt).slice(0, 110)}... Fecha de creación: ${tile.dateLabel || '3 dic. 2026'}`
              : '');
          bodyChildren.push(
            new MockElement({
              tagName: 'div',
              attrs: { class: 'batch-container' },
              rect: { left: 16, top: topY - 4, width: 250, height: 78 },
              children: [
                tileEl,
                new MockElement({
                  tagName: 'div',
                  attrs: { class: 'batch-prompt-caption' },
                  textContent: truncatedUiPrompt,
                }),
              ],
            }),
          );
        } else {
          bodyChildren.push(tileEl);
        }
      }
    }

    // The public welcome page also contains a project link, even when Google
    // has signed the user out and the browser still has cookies.
    const landing = state.publicLanding;
    const body = new MockElement({
      tagName: 'body',
      textContent: landing ? 'Create with Google Flow' : `${state.selectedModel} ${state.selectedResolution} ${state.selectedDurationSec}s`,
      children: landing
        ? [
            new MockElement({ tagName: 'button', textContent: 'Create with Google Flow' }),
            new MockElement({ tagName: 'a', attrs: { href: '/project/test-00' }, textContent: 'Featured' }),
          ]
        : state.missingEditor
          ? [headerEl, new MockElement({ tagName: 'a', attrs: { href: state.url }, textContent: 'Proyecto' })]
          : bodyChildren,
    });

    const href = state.loginRedirect ? 'https://accounts.google.com/ServiceLogin' : state.url;
    const parsedUrl = new URL(href);
    class SimpleEvent {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
    }
    const windowObj = {
      location: parsedUrl,
      HTMLTextAreaElement: { prototype: {} },
      HTMLInputElement: { prototype: {} },
      Event: SimpleEvent,
      InputEvent: SimpleEvent,
      getSelection: () => ({
        removeAllRanges() {},
        addRange() {},
      }),
    };
    const documentObj = {
      readyState: 'complete',
      body,
      querySelector: (s) => body.querySelector(s),
      querySelectorAll: (s) => body.querySelectorAll(s),
      createRange: () => ({
        selectNodeContents() {},
        collapse() {},
      }),
      createTextNode: (t) => new MockElement({ tagName: 'span', textContent: t }),
    };
    return { window: windowObj, document: documentObj, Event: SimpleEvent, InputEvent: SimpleEvent, URL };
  }

  function handleCdpCommand(msg, emitEvent) {
    const { method, params = {} } = msg;
    switch (method) {
      case 'Storage.getCookies': {
        if (
          state.browserContextManagementUnsupported &&
          (!msg.sessionId || !state.pageStorageCookiesSupported)
        ) {
          state.storageCookiesErrors += 1;
          throw new Error('Browser context management is not supported.');
        }
        state.cookiesPolls += 1;
        if (state.cookiesPolls <= state.cookiesReadyAfterPolls) {
          return { cookies: [] };
        }
        return {
          cookies: [
            { name: 'SAPISID', value: 'mock-sapisid', domain: '.google.com' },
            { name: 'OSID', value: 'mock-osid', domain: 'flow.google.com' },
          ],
        };
      }
      case 'Network.getCookies': {
        if (!msg.sessionId) {
          throw new Error("'Network.getCookies' wasn't found");
        }
        if (state.failNetworkGetCookies) {
          throw new Error('Network domain unavailable on target');
        }
        state.networkCookiesPolls += 1;
        if (state.transientTargetFailurePolls.has(state.networkCookiesPolls)) {
          throw new Error('Inspected target navigated or closed');
        }
        const effectivePollCount = state.browserContextManagementUnsupported
          ? state.networkCookiesPolls
          : state.cookiesPolls;
        if (effectivePollCount <= state.cookiesReadyAfterPolls) {
          return { cookies: [] };
        }
        const candidateUrls =
          Array.isArray(params.urls) && params.urls.length > 0 ? params.urls.map(String) : [state.url];
        const allMockCookies = [
          { name: 'SAPISID', value: 'mock-sapisid', domain: '.google.com' },
          { name: 'OSID', value: 'mock-osid', domain: 'flow.google.com' },
        ];
        const matched = allMockCookies.filter((c) => {
          const dom = c.domain.replace(/^\./, '');
          return candidateUrls.some((u) => {
            try {
              const host = new URL(u).hostname.toLowerCase();
              return host === dom || host.endsWith(`.${dom}`);
            } catch {
              return false;
            }
          });
        });
        return { cookies: matched };
      }
      case 'Target.getTargets':
        return {
          targetInfos: [
            ...state.extraTargets,
            ...(state.noOpenPageTargets
              ? []
              : [{ targetId: 'target-1', type: 'page', url: state.url, browserContextId: 'mock-bctx-1' }]),
          ],
        };
      case 'Target.getTargetInfo':
        return {
          targetInfo: {
            targetId: params.targetId || 'target-1',
            type: 'page',
            url: state.url,
            browserContextId: 'mock-bctx-1',
          },
        };
      case 'Target.attachToTarget': {
        if (String(params.targetId || '').startsWith('internal-top-chrome')) {
          throw new Error('Not allowed to attach to internal top-chrome target');
        }
        const sid = `session-${(state.sessionCounter += 1)}`;
        state.activeSessions.add(sid);
        return { sessionId: sid };
      }
      case 'Target.detachFromTarget': {
        if (params.sessionId) {
          state.activeSessions.delete(params.sessionId);
        }
        return {};
      }
      case 'Page.enable':
      case 'Runtime.enable':
      case 'DOM.enable':
      case 'Page.setInterceptFileChooserDialog':
        return {};
      case 'Page.captureScreenshot':
        return { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1gAAAAASUVORK5CYII=' };
      case 'Emulation.setDeviceMetricsOverride':
        state.viewport = { width: params.width, height: params.height };
        return {};
      case 'Browser.getWindowForTarget':
        return { windowId: 1 };
      case 'Browser.setWindowBounds':
        return {};
      case 'Page.navigate':
        if (params.url) {
          state.navigatedUrls.push(params.url);
        }
        if (params.url && params.url !== 'about:blank') {
          if (params.url.includes('accounts.google.')) {
            if (!params.url.includes('ServiceLogin')) {
              state.url = params.url;
            }
          } else if (state.publicLanding) {
            state.url = 'https://flow.google.com/about';
          } else {
            state.url = params.url.includes('/project/')
              ? params.url
              : 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1';
          }
        }
        return { frameId: 'frame-1' };
      case 'Input.insertText': {
        if (simConfig.driftAfterBinding && state.boundCharacterChip) state.selectedOutputs = 'x4';
        const txt = String(params.text || '');
        state.promptValue += txt;
        if (txt === '@' || txt.toLowerCase().includes('@personaje_ciro')) {
          state.showCharacterSuggestion = true;
        }
        return {};
      }
      case 'Input.dispatchKeyEvent': {
        if (params.type === 'rawKeyDown') {
          if (params.key === 'Escape') {
            state.escapeKeyCount += 1;
            state.accountMenuOpen = false;
            state.showCharacterSuggestion = false;
            state.settingsOpen = false;
            state.addDialogOpen = false;
            state.contextMenuOpen = false;
          } else if (params.key === 'Backspace') {
            state.promptValue = '';
          }
        }
        return {};
      }
      case 'Input.dispatchMouseEvent': {
        if (params.type === 'mousePressed' && params.button === 'right') {
          const y = Number(params.y);
          const idx = Math.max(0, Math.min(state.tiles.length - 1, Math.floor((y - 200) / 80)));
          state.contextMenuTargetTileId = params._mockTileId || state.tiles[idx]?.id || null;
          state.contextMenuOpen = true;
          return {};
        }
        if (params.type === 'mousePressed') {
          const x = Number(params.x);
          const y = Number(params.y);
          for (const hit of hitActions) {
            if (hit.active && !hit.active()) continue;
            const r = hit.rect;
            if (x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height) {
              hit.run(emitEvent, { x, y });
              break;
            }
          }
        }
        return {};
      }
      case 'DOM.getDocument':
        return { root: { nodeId: 1 } };
      case 'DOM.querySelector':
        return { nodeId: params.selector === 'input[type="file"]' ? 42 : 0 };
      case 'DOM.setFileInputFiles':
        if (params.backendNodeId === 77) {
          for (const f of params.files || []) {
            if (!state.projectUploadedAssets.includes(f)) {
              state.projectUploadedAssets.push(f);
            }
          }
        } else {
          state.uploadedFilesCurrent = [...(params.files || [])];
        }
        return {};
      case 'Browser.setDownloadBehavior':
        if (state.browserContextManagementUnsupported && !params.browserContextId) {
          throw new Error('Browser context management is not supported.');
        }
        state.downloadPath = params.downloadPath;
        return {};
      case 'Browser.close':
        state.activeSessions.clear();
        return {};
      case 'Runtime.evaluate': {
        const beforePrompt = state.promptValue;
        const dom = createVirtualDom();
        const value = vm.runInNewContext(params.expression, dom, { timeout: 3000 });
        if (!state.liveMode && beforePrompt !== '' && state.promptValue === '') {
          state.uploadedFilesCurrent = [];
          state.boundCharacterChip = null;
        }
        return { result: { type: typeof value, value } };
      }
      default:
        return {};
    }
  }

  const server = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      const port = server.address().port;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/mock` }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}00000000-0000-4000-8000-000000000000`)
      .digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n'),
    );
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        const data = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
        buf = buf.subarray(offset + maskLen + len);
        if (opcode === 0x08) {
          try {
            socket.write(Buffer.from([0x88, 0x00]));
          } catch {}
          socket.end();
          return;
        }
        if (masked && mask) {
          for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        }
        if (opcode === 0x01) {
          const msg = JSON.parse(data.toString('utf8'));
          const emitEvent = (method, eventParams) => {
            sendWsText(socket, JSON.stringify({ method, params: eventParams, sessionId: msg.sessionId || null }));
          };
          try {
            if (state.dropNextCommand) {
              state.dropNextCommand = false;
              socket.destroy();
              return;
            }
            const before = state.submissions.length;
            const result = handleCdpCommand(msg, emitEvent);
            if (simConfig.dropAfterFirstSubmit && before === 0 && state.submissions.length === 1) {
              socket.destroy();
              return;
            }
            sendWsText(
              socket,
              JSON.stringify({
                id: msg.id,
                result,
                ...(msg.sessionId ? { sessionId: msg.sessionId } : {}),
              }),
            );
          } catch (err) {
            sendWsText(
              socket,
              JSON.stringify({
                id: msg.id,
                error: { message: err.message },
                ...(msg.sessionId ? { sessionId: msg.sessionId } : {}),
              }),
            );
          }
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    state,
    wsEndpoint: `ws://127.0.0.1:${port}/devtools/browser/mock`,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function loadIsolatedCore(customCfg, extraRequires = {}) {
  const reqFromCore = createRequire(path.join(root, 'packages/core/projects.cjs'));
  const modBox = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'packages/core/projects.cjs'), 'utf8'),
    {
      module: modBox,
      exports: modBox.exports,
      require: (id) => {
        if (id === './config.cjs') return customCfg;
        if (Object.prototype.hasOwnProperty.call(extraRequires, id)) return extraRequires[id];
        return reqFromCore(id);
      },
      process,
      Buffer,
      console,
      URL,
      Array,
      Object,
      Number,
      String,
      Boolean,
      RegExp,
      Math,
      Date,
      JSON,
      Error,
      setTimeout,
      clearTimeout,
    },
    { filename: path.join(root, 'packages/core/projects.cjs') },
  );
  return modBox.exports;
}

test('detectContainerMagic and assertValidMp4File verify binary MP4 headers, reject HTML/JSON/truncated files, and remove dead B-roll fingerprint exports', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-magic-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  assert.equal(policyMod.HUELLA_VERSION, undefined);
  assert.equal(policyMod.sidecarHuellaPath, undefined);
  assert.equal(policyMod.computeVideoFingerprint, undefined);
  assert.equal(policyMod.verifySidecarFingerprint, undefined);
  assert.equal(policyMod.writeSidecarFingerprint, undefined);

  const validMp4 = makeValidMp4(path.join(tmp, 'valid.mp4'));
  const verified = policyMod.assertValidMp4File(validMp4);
  assert.ok(verified.size > 200);
  assert.equal(typeof verified.brand, 'string');

  const htmlFile = path.join(tmp, 'expired-login.mp4');
  fs.writeFileSync(
    htmlFile,
    '<!DOCTYPE html><html><body>Sign in to Google Accounts — session expired for Flow service login redirect</body></html>',
  );
  assert.throws(
    () => policyMod.assertValidMp4File(htmlFile),
    (err) => err.code === 'FLOW_AUTH_REQUIRED' && err.containerKind === 'html',
  );

  const jsonFile = path.join(tmp, 'error-json.mp4');
  fs.writeFileSync(
    jsonFile,
    JSON.stringify({ error: { code: 403, message: 'Forbidden payload instead of binary video stream' } }),
  );
  assert.throws(
    () => policyMod.assertValidMp4File(jsonFile),
    (err) => err.code === 'FLOW_INVALID_CONTAINER' && err.containerKind === 'text',
  );

  const tinyFile = path.join(tmp, 'tiny.mp4');
  fs.writeFileSync(tinyFile, Buffer.alloc(12));
  assert.throws(
    () => policyMod.assertValidMp4File(tinyFile),
    (err) => err.code === 'FLOW_INVALID_CONTAINER',
  );
});

test('Flow pacing, escalation for frequency only, cooldowns, retry policy, and state schema pruning', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-policy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const now = Date.parse('2026-11-13T15:00:00.000Z');
  const st = stateMod.defaultFlowState('demo1@example.com');
  assert.equal(Object.prototype.hasOwnProperty.call(st.account, 'rightsConfirmedAt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(st.workspaces, 'workerProjects'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(st.workspaces, 'brollProjectUrl'), false);

  // Legacy state.json dead keys are stripped on normalizeFlowState
  const normalizedLegacy = stateMod.normalizeFlowState({
    account: { expectedEmail: 'demo1@example.com', rightsConfirmedAt: '2026-11-01T00:00:00Z' },
    workspaces: {
      byProduction: { proj_alive: 'https://flow.google.com/project/p1', proj_dead: 'https://flow.google.com/project/p1' },
      workerProjects: { 'proj_dead:slot-1': 'https://flow.google.com/project/p1' },
      brollProjectUrl: 'https://flow.google.com/project/broll',
      characterProjectUrl: 'https://flow.google.com/project/ciro',
    },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(normalizedLegacy.account, 'rightsConfirmedAt'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(normalizedLegacy.workspaces, 'workerProjects'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(normalizedLegacy.workspaces, 'brollProjectUrl'), false);
  assert.equal(normalizedLegacy.workspaces.characterProjectUrl, 'https://flow.google.com/project/ciro');

  assert.equal(policyMod.computePacingDelayMs(st, { now }), 0);
  st.pacing.lastStartedAt = new Date(now - 5000).toISOString();
  assert.equal(policyMod.computePacingDelayMs(st, { now }), 5000);
  assert.equal(policyMod.computePacingDelayMs(st, { now: now + 5001 }), 0);

  const cd1 = policyMod.recordCooldown(st, 'frenada', { now, message: 'Rate limit #1' });
  assert.equal(Date.parse(cd1.until) - now, 5 * 60 * 1000);
  const sameNotice = policyMod.recordCooldown(st, 'frenada', { now: now + 90000 });
  assert.equal(Date.parse(sameNotice.until) - now, 5 * 60 * 1000);
  assert.equal(st.pacing.consecutiveRateLimits, 1);
  assert.throws(
    () => policyMod.evaluateCooldownBlock(st, { now: now + 1000 }),
    (err) => err.code === 'FLOW_RATE_LIMITED',
  );

  const after31m = now + 31 * 60 * 1000;
  policyMod.evaluateCooldownBlock(st, { now: after31m });
  assert.equal(st.pacing.cooldown, null);
  st.pacing.lastStartedAt = new Date(after31m - 4000).toISOString();
  assert.equal(policyMod.computePacingDelayMs(st, { now: after31m }), 16000);

  const cd2 = policyMod.recordCooldown(st, 'frenada', { now: after31m });
  assert.equal(Date.parse(cd2.until) - after31m, 10 * 60 * 1000);

  policyMod.recordCooldown(st, 'creditos', { now, renewalAt: new Date(now + 7200_000).toISOString() });
  assert.throws(
    () => policyMod.evaluateCooldownBlock(st, { now: now + 60_000, requiresCredits: true }),
    (err) => err.code === 'FLOW_CREDITS_EXHAUSTED',
  );
  policyMod.evaluateCooldownBlock(st, { now: now + 7201_000, requiresCredits: true });
  assert.equal(st.pacing.cooldown, null);

  assert.equal(Object.prototype.hasOwnProperty.call(st, 'credits'), false);
  assert.equal(policyMod.recordCreditSpend, undefined);
  assert.deepEqual(policyMod.canRetryRejectedVideo({ attempt: 1 }), { allowed: true });
  assert.equal(policyMod.canRetryRejectedVideo({ attempt: 2 }).allowed, false);
  assert.equal(policyMod.canRetryRejectedVideo({ attempt: 1, policyForbidsRetry: true }).allowed, false);

  const lock1 = stateMod.acquireFlowLock('test.op1', { runtimeRoot: tmp });
  assert.throws(
    () => stateMod.acquireFlowLock('test.op2', { runtimeRoot: tmp }),
    (err) => err.code === 'FLOW_LOCK_BUSY',
  );
  lock1();
  fs.writeFileSync(path.join(tmp, '.flow.lock'), JSON.stringify({ pid: 99999999, action: 'dead.proc', token: 'old' }));
  const lock2 = stateMod.acquireFlowLock('test.recovered', { runtimeRoot: tmp });
  lock2();
});

test('Flow conserva las pausas solapadas al recuperar clips y renovar sesión', (t) => {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-overlap-'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  const now = Date.parse('2026-12-13T15:00:00.000Z');
  const st = stateMod.defaultFlowState();
  const budget = policyMod.recordCooldown(st, 'cuota', { now, retryAfterMs: 7200000 });
  const outage = policyMod.recordCooldown(st, 'servicio', { now, retryAfterMs: 90000 });
  policyMod.recordCooldown(st, 'sesion', { now });
  stateMod.writeFlowState(st, { runtimeRoot });
  const restored = stateMod.readFlowState({ runtimeRoot });
  assert.deepEqual(stateMod.readFlowDoctorState({ runtimeRoot, now }).cooldown, budget);
  assert.throws(() => policyMod.evaluateCooldownBlock(restored, { now, requiresCredits: false }),
    { code: 'FLOW_AUTH_REQUIRED' });
  policyMod.clearSessionCooldown(restored, now);
  assert.throws(() => policyMod.evaluateCooldownBlock(restored, { now, requiresCredits: false }),
    { code: 'FLOW_SERVICE_UNAVAILABLE', until: outage.until });
  policyMod.evaluateCooldownBlock(restored, { now: now + 90001, requiresCredits: false });
  assert.throws(() => policyMod.evaluateCooldownBlock(restored, { now: now + 90001 }),
    { code: 'FLOW_QUOTA_EXHAUSTED', until: budget.until });
  policyMod.evaluateCooldownBlock(restored, { now: now + 7200000 });
  assert.equal(restored.pacing.cooldown, null);
  assert.deepEqual(restored.pacing.otherCooldowns, []);
});

test('Flow conserva el origen de un plazo relativo y acepta un plazo posterior explícito', () => {
  const now = Date.parse('2026-12-13T15:00:00.000Z');
  const st = stateMod.defaultFlowState();
  const note = { message: 'Espera 5 minutos.', retryAfterMs: 300000 };
  const first = { ...policyMod.recordCooldown(st, 'frenada', { ...note, now }) };
  assert.deepEqual(policyMod.recordCooldown(st, 'frenada', { ...note, now: now + 120000 }), first);
  const renewalAt = new Date(now + 600000).toISOString();
  assert.equal(policyMod.recordCooldown(st, 'frenada', { ...note, now: now + 180000, renewalAt }).until, renewalAt);
  assert.equal(st.pacing.consecutiveRateLimits, 1);
});

test('allocateFreeLocalPort returns an explicit TCP port > 0 and loginFlowAccount verifies cookies + email over CDP', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-login-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const port = await cdpMod.allocateFreeLocalPort();
  assert.ok(Number.isInteger(port) && port > 0);

  const mock = await startMockFlowCdpServer({
    liveMode: true,
    cookiesReadyAfterPolls: 2,
    activeEmail: 'demo1@example.com',
    creditBalance: 185,
  });
  t.after(() => mock.close());

  const loginRes = await flowMod.loginFlowAccount({
    email: 'demo1@example.com',
    timeoutSec: 15,
    overrides: {
      runtimeRoot: path.join(tmp, 'runtime'),
      wsEndpoint: mock.wsEndpoint,
      sleepFn: async () => {},
    },
  });
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.email, 'demo1@example.com');
  assert.equal(loginRes.lastKnownBalance, undefined);
  assert.ok(mock.state.cookiesPolls >= 3);

  mock.state.activeEmail = 'demo3@example.com';
  await assert.rejects(
    () =>
      flowMod.inspectFlowAccount({
        verifyLive: true,
        overrides: {
          runtimeRoot: path.join(tmp, 'runtime'),
          wsEndpoint: mock.wsEndpoint,
          sleepFn: async () => {},
        },
      }),
    (err) => err.code === 'FLOW_WRONG_ACCOUNT',
  );
});

test('Flow acceso CDP · una cuenta antigua sin editor comprobado necesita verificación', () => {
  const email = 'ciro@example.org';
  const account = {
    expectedEmail: email, verifiedEmail: email, sessionStatus: 'ready',
    lastVerifiedAt: new Date().toISOString(), characterCiroVerified: true,
  };
  const saved = stateMod.normalizeFlowState({ account }, email);
  assert.equal(saved.account.sessionStatus, 'unverified');
  assert.equal(saved.account.verifiedEmail, null);
  assert.equal(saved.account.editorVerified, false);
  assert.equal(saved.account.characterCiroVerified, false);
});

test('Flow acceso CDP · el cierre normal deja que Chrome guarde el perfil sin interrumpirlo', async (t) => {
  const { chromeExecutable } = stateMod.resolveFlowPaths();
  if (!fs.existsSync(chromeExecutable)) return t.skip('Chrome local no disponible');
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-graceful-'));
  t.after(() => fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }));
  const browser = await cdpMod.launchFlowBrowser({ profileDir, chromeExecutable, initialUrl: 'about:blank' });
  try {
    await browser.attachPage();
  } finally {
    await browser.close();
  }
  assert.equal(browser.child.killed, false);
  assert.equal(browser.child.exitCode, 0);
});

test('Flow acceso CDP · espera el editor aunque la barra lateral del proyecto aparezca primero', async (t) => {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-sidebar-'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  const mock = await startMockFlowCdpServer({ liveMode: true, missingEditor: true });
  t.after(() => mock.close());
  const project = 'https://flow.google.com/project/test-04';
  let elapsed = 0;
  const overrides = {
    runtimeRoot, wsEndpoint: mock.wsEndpoint, defaultEmail: mock.state.activeEmail,
    sleepFn: async (ms) => {
      elapsed += ms;
      if (elapsed >= 2800) mock.state.missingEditor = false;
    },
  };
  const state = stateMod.readFlowState(overrides);
  state.workspaces.characterProjectUrl = project;
  stateMod.writeFlowState(state, overrides);
  const access = await flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  assert.equal(access.liveVerified, true);
  assert.equal(access.editorVerified, true);
  assert.equal(access.characterCiroVerified, true);
  assert.deepEqual(mock.state.navigatedUrls, [project]);
  assert.deepEqual(mock.state.submissions, []);
});

test('Flow acceso CDP · renovar una sesión conserva los límites de uso de Flow', async (t) => {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-limits-'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  const mock = await startMockFlowCdpServer({ liveMode: true, publicLanding: true });
  t.after(() => mock.close());
  const overrides = { runtimeRoot, wsEndpoint: mock.wsEndpoint, sleepFn: async () => {} };
  const state = stateMod.readFlowState(overrides);
  const cooldown = { reason: 'frenada', until: new Date(Date.now() + 60000).toISOString() };
  state.pacing.cooldown = cooldown;
  stateMod.writeFlowState(state, overrides);
  await assert.rejects(flowMod.inspectFlowAccount({ verifyLive: true, overrides }), { code: 'FLOW_AUTH_REQUIRED' });
  mock.state.publicLanding = false;
  const result = await flowMod.loginFlowAccount({ overrides });
  assert.equal(result.liveVerified, true);
  assert.deepEqual(stateMod.readFlowState(overrides).pacing.cooldown, cooldown);
  assert.deepEqual(mock.state.submissions, []);
});

for (const [label, change, error, status] of [
  ['bienvenida pública con cookies y enlace de proyecto', { publicLanding: true }, 'FLOW_AUTH_REQUIRED', 'expired'],
  ['sin cookies', { cookiesReadyAfterPolls: 999 }, 'FLOW_AUTH_REQUIRED', 'expired'],
  ['redirección al login de Google', { loginRedirect: true }, 'FLOW_AUTH_REQUIRED', 'expired'],
  ['cuenta sin correo visible', { activeEmail: '' }, 'FLOW_ACCOUNT_UNVERIFIED', 'unverified'],
  ['otra cuenta', { activeEmail: 'other@example.org' }, 'FLOW_WRONG_ACCOUNT', 'wrong_account'],
  ['proyecto sin editor', { missingEditor: true }, 'FLOW_COMPOSER_MISSING', 'ready'],
  ['proyecto sin Ciro', { characterAvailable: false, tiles: [] }, 'FLOW_CHARACTER_NOT_BOUND', 'ready'],
  ['verificación humana', { hasCaptcha: true }, 'FLOW_CHALLENGE_BLOCKED', 'unverified'],
]) {
  test(`Flow acceso CDP · ${label} invalida la verificación anterior sin generar contenido`, async (t) => {
    const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-access-'));
    t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
    const defaultEmail = 'ciro@example.org';
    const mock = await startMockFlowCdpServer({ liveMode: true, activeEmail: defaultEmail });
    t.after(() => mock.close());
    let clock = Date.now();
    const overrides = {
      defaultEmail, runtimeRoot, chromeExecutable: process.execPath, wsEndpoint: mock.wsEndpoint,
      nowFn: () => clock,
      sleepFn: async (ms) => { clock += ms; },
    };
    const { profileDir } = stateMod.resolveFlowPaths(overrides);
    fs.mkdirSync(profileDir);
    fs.writeFileSync(path.join(profileDir, 'Local State'), '{}');
    const verify = () => flowMod.inspectFlowAccount({ verifyLive: true, overrides });
    const checkReady = (live) => {
      assert.equal(live.sessionStatus, 'ready');
      assert.equal(live.verifiedEmail, defaultEmail);
      assert.equal(live.liveVerified, true);
      assert.equal(live.editorVerified, true);
      assert.equal(live.characterCiroVerified, true);
      assert.equal(live.bindingVerified, true);
      assert.equal(live.prepared, true);
      assert.equal(live.cooldownActive, false);
    };
    checkReady(await verify());
    assert.equal((await flowMod.inspectFlowAccount({ overrides })).liveVerified, false);
    Object.assign(mock.state, change);
    await assert.rejects(verify, { code: error });
    const cached = await flowMod.inspectFlowAccount({ overrides });
    assert.equal(cached.sessionStatus, status);
    assert.equal(cached.prepared, false);
    assert.equal(cached.verifiedEmail, status === 'ready' ? defaultEmail : null);
    assert.equal(cached.editorVerified, error === 'FLOW_CHARACTER_NOT_BOUND');
    assert.equal(cached.bindingVerified, false);
    assert.equal(cached.bindingIssue, status === 'ready' ? error : null);
    assert.equal(cached.characterCiroVerified, false);
    assert.equal(cached.liveVerified, false);
    if (status === 'expired') {
      mock.state.publicLanding = mock.state.loginRedirect = false;
      mock.state.cookiesReadyAfterPolls = 0;
      checkReady(await verify());
    }
    assert.deepEqual(mock.state.submissions, []);
    assert.deepEqual(mock.state.trashedTileIds, []);
    assert.equal(mock.state.downloadAttempts, 0);
    assert.equal(mock.state.promptValue, '');
    assert.equal(mock.state.boundCharacterChip, null);
    assert.equal(mock.state.activeSessions.size, 0);
  });
}

test('flow module removes retired helpers/B-roll subcommands and ignores needsFlow:false scenes', async (t) => {
  assert.equal(flowMod.generateFlowBrollVideo, undefined);
  assert.equal(flowMod.routeClipToCandidateScene, undefined);
  assert.equal(flowMod.matchCandidateByPromptText, undefined);
  assert.equal(flowMod.buildFlowTileTitle, undefined);
  assert.equal(driverMod.readTilesSnapshot, undefined);
  assert.equal(driverMod.submitAndDownloadMp4, undefined);
  assert.equal(driverMod.readTileCreationPrompt, undefined);
  assert.equal(driverMod.renameVideoTile, undefined);
  assert.equal(driverMod.readOnceCostAndBalance, undefined);
  assert.equal(driverMod.readStableCostAndBalance, undefined);

  const cliRes = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'assets', 'flow-video', '--prompt', 'test'],
    { cwd: root, encoding: 'utf8', env: { ...process.env, VOZ_CIRO_DISABLE_DOTENV: '1' } },
  );
  assert.notEqual(cliRes.status, 0);
  const helpOut = spawnSync(process.execPath, [path.join(root, 'scripts/fabrica.mjs'), 'help'], {
    cwd: root,
    encoding: 'utf8',
  }).stdout;
  assert.doesNotMatch(helpOut, /flow-video/);
  assert.match(helpOut, /flow prepare \| status \| reset --project ID/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-exclusivity-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  fs.mkdirSync(studioData, { recursive: true });
  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    studioData,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    flowRuntimeRoot: path.join(tmp, 'runtime'),
  };
  const isolatedCore = loadIsolatedCore(customCfg);

  const projectId = 'proj_bookend_only';
  const scriptText = 'Hook inicial. Desarrollo visual largo en Remotion. Cierre con Ciro.';
  const voiceId = 'voice-ciro';
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, voiceId])).digest('hex');
  fs.writeFileSync(path.join(studioData, 'master.wav'), Buffer.alloc(256, 1));
  fs.writeFileSync(
    path.join(studioData, 'blueprint.json'),
    JSON.stringify({
      escenas: [
        { escena: 1, needsFlow: true, copy: 'Hook inicial.', duracion_seg: 4, emocion_principal: 'intriga' },
        { escena: 2, needsFlow: false, copy: 'Desarrollo visual largo en Remotion.', duracion_seg: 16.5, emocion_principal: 'normal' },
        { escena: 3, needsFlow: true, copy: 'Cierre con Ciro.', duracion_seg: 4, emocion_principal: 'determinado' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Exclusividad Presentador',
        scriptText,
        voiceId,
        masterWavFileName: 'master.wav',
        jsonFileName: 'blueprint.json',
        calibration: { status: 'ready', fingerprint: fp },
      },
    ]),
  );

  const flowList = isolatedCore.flowScenes(isolatedCore.context(projectId));
  assert.deepEqual(flowList.map((s) => s.scene), [1, 3]);

  const dry = await flowMod.runProjectFlow(projectId, {
    dryRun: true,
    overrides: {
      core: isolatedCore,
      cfg: customCfg,
      runtimeRoot: customCfg.flowRuntimeRoot,
    },
  });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.targetScenes.map((s) => s.scene), [1, 3]);
});

test('manual Flow preserves 30 old videos and Personaje_Ciro, submits 6 scenes in one burst, and maps out-of-order tiles 1-to-1 via Volver a usar la instrucción', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-live-6scenes-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(studioData, { recursive: true });

  const templates = ['navy', 'darkgreen', 'maroon', 'purple', 'teal', 'olive'].map((c, idx) =>
    makeValidMp4(path.join(tmp, `tpl-${idx + 1}.mp4`), { color: c, durationSec: 0.25 }),
  );
  const scenarioPng = path.join(tmp, 'editorial-set.png');
  fs.writeFileSync(scenarioPng, Buffer.from('shared-set-png'));

  const mock = await startMockFlowCdpServer({
    liveMode: true,
    historicalTileCount: 30,
    shuffleTilesOnSettle: true,
    mp4Templates: templates,
  });
  t.after(() => mock.close());

  let phoneticCalled = 0;
  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    studioData,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    flowRuntimeRoot: runtimeRoot,
  };
  const workerPath = path.join(baseCfg.studioRoot, 'lib/phonetic-align-worker.cjs');
  const isolatedCore = loadIsolatedCore(customCfg, {
    [workerPath]: {
      auditFlowClipDialogueSync: () => {
        phoneticCalled += 1;
        return { dialogue: 'verified', omittedWords: [], coverageRatio: 1.0 };
      },
    },
  });

  const projectId = 'proj_chatgpt_6';
  const durations = [14, 15, 10, 15, 14, 14];
  const escenas = durations.map((dur, i) => ({
    escena: i + 1,
    needsFlow: true,
    copy:
      i === 1
        ? `Y encima te responde: "Tienes toda la razón, disculpa por la confusión". Escena ${i + 1} (${dur} segundos).`
        : `Escena ${i + 1}: diálogo estipulado exacto con ChatGPT y Claude (${dur} segundos).`,
    duracion_seg: dur,
    emocion_principal: 'normal',
  }));
  const scriptText = escenas.map((e) => e.copy).join(' ');
  const voiceId = 'voice-ciro';
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, voiceId])).digest('hex');
  fs.writeFileSync(path.join(studioData, 'master.wav'), Buffer.alloc(256, 1));
  fs.writeFileSync(
    path.join(studioData, 'blueprint.json'),
    JSON.stringify({
      escenario_primera_y_ultima_escena: {
        nombre_escenario: 'Modern Editorial Studio',
        escenas_que_lo_usan: [1, 6],
        descripcion_escenario: 'Clean contemporary studio backdrop. Empty set without people.',
      },
      escenas,
    }),
  );
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Insultar a ChatGPT no sirve',
        scriptText,
        voiceId,
        masterWavFileName: 'master.wav',
        jsonFileName: 'blueprint.json',
        calibration: { status: 'ready', fingerprint: fp },
      },
    ]),
  );

  let browserLaunches = 0;
  const overrides = {
    core: isolatedCore,
    cfg: customCfg,
    runtimeRoot,
    sleepFn: async () => {},
    launchBrowser: (opts) => {
      browserLaunches += 1;
      return cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint });
    },
  };

  overrides.auditFlowClipSubtitles = async () => ({ok:true, burnedInSubtitles:false});
  const runRes = await flowMod.runProjectFlow(projectId, {
    overrides,
  });

  assert.equal(runRes.ok, true, JSON.stringify(runRes.pendingScenes));
  assert.equal(browserLaunches, 1);
  assert.equal(phoneticCalled, 0, 'flow run must register with skipDialogueCheck:true (zero cold wav2vec2 spawns)');
  assert.equal(mock.state.viewport.width, 800);
  assert.equal(mock.state.viewport.height, 1000);
  assert.deepEqual(mock.state.trashedTileIds, []);
  assert.ok(mock.state.tiles.some(t => t.id === 'char-ciro-tile'));
  assert.equal(mock.state.tiles.length, 37, 'Keep character, all previous videos and all new videos');
  assert.equal(driverMod.clearProjectVideoTiles, undefined);
  assert.equal(driverMod.trashVideoTile, undefined);
  assert.equal(mock.state.shuffledOnce, true, 'Mock tiles settled out of order to prove prompt-read scene matching');
  assert.equal(mock.state.submissions.length, 6);
  assert.equal(runRes.completedScenes.length, 6);
  assert.equal(runRes.creditsSpent, undefined, 'Zero credit spend accounting');

  // Verify exact stipulated durations [14s, 15s, 10s, 15s, 14s, 14s] and ONLY Personaje_Ciro (zero scenario image uploads!)
  assert.deepEqual(
    mock.state.submissions.map((s) => [s.duration, s.boundCharacterChip, s.uploadedFiles]),
    [
      ['14s', 'Personaje_Ciro', []],
      ['15s', 'Personaje_Ciro', []],
      ['10s', 'Personaje_Ciro', []],
      ['15s', 'Personaje_Ciro', []],
      ['14s', 'Personaje_Ciro', []],
      ['14s', 'Personaje_Ciro', []],
    ],
  );

  // Session setup, four duration changes, one read-only configuration check per submission.
  assert.equal(mock.state.settingsButtonClicks, 11);

  // Every submitted prompt contains [Escena 0X/06], modern neon cyan-indigo backdrop (#0B1224 + #00E5FF), clean spoken dialogue, and zero "Empty set without people"
  assert.ok(runRes.timing && typeof runRes.timing.bootMs === 'number' && typeof runRes.timing.phaseAMs === 'number' && typeof runRes.timing.phaseBMs === 'number' && typeof runRes.timing.phaseCMs === 'number' && typeof runRes.timing.totalMs === 'number', 'runProjectFlow must report sub-phase timing breakdown');
  assert.equal(driverMod.attachLocalReferenceImages, undefined, 'Dead scenario upload helper must be purged');
  for (let i = 0; i < 6; i += 1) {
    const cleanSpoken = isolatedCore.formatFlowSpokenDialogue(escenas[i].copy);
    assert.ok(mock.state.submissions[i].prompt.includes(`[Escena 0${i + 1}/06]`));
    assert.ok(mock.state.submissions[i].prompt.includes(isolatedCore.resolveFlowBackdropForStyle(isolatedCore.visualStyles.getDefaultStyleId(isolatedCore.cfg)).promptEn));
    assert.ok(mock.state.submissions[i].prompt.includes(cleanSpoken));
    assert.equal(/Empty set without people/i.test(mock.state.submissions[i].prompt), false);
  }
  assert.equal(mock.state.submissions[1].prompt.includes('"Tienes toda la razón'), false);

  // Even though tiles finished out of order, every scene 1..6 received its EXACT matching MP4 template hash (tpl-1..6.mp4) and ffprobe metadata!
  for (let i = 0; i < 6; i += 1) {
    const item = runRes.completedScenes[i];
    assert.equal(item.scene, i + 1);
    assert.equal(item.width, 64);
    assert.equal(item.height, 96);
    assert.equal(item.hasAudio, true);
    assert.ok(item.durationSec > 0);
    assert.equal(
      item.sha256,
      isolatedCore.fileHash(templates[i]),
      `Scene ${i + 1} must match template ${i + 1} despite out-of-order tile completion`,
    );
    assert.match(item.file, new RegExp(`02-flow/.+/scene-0${item.scene}-[0-9a-f]{16}\\.mp4$`));
    assert.equal(fs.existsSync(isolatedCore.resolveFile(item.file)), true);
  }
  assert.deepEqual(fs.readdirSync(path.join(runtimeRoot, 'downloads')), []);

  // Re-running when all 6 scenes are ready skips immediately without launching Chrome
  const secondRun = await flowMod.runProjectFlow(projectId, {
    overrides,
  });
  const selectiveRun = await flowMod.runProjectFlow(projectId, { scene: 2, overrides });
  assert.equal(selectiveRun.skippedAll, true, 'Selecting a valid scene cannot silently pay for another generation');
  assert.equal(secondRun.skippedAll, true);
  assert.equal(browserLaunches, 1);
});

test('Save-First persists MP4 before registerFlow, Escape cleans stuck overlays, technical errors stay pending (not missing_video), and 0-spend policy rejections retry once', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-savefirst-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const clip1 = makeValidMp4(path.join(tmp, 's1.mp4'), { color: 'navy' });
  const clip2 = makeValidMp4(path.join(tmp, 's2.mp4'), { color: 'darkgreen' });
  const runtimeRoot = path.join(tmp, 'runtime');
  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  fs.mkdirSync(studioData, { recursive: true });

  const mock = await startMockFlowCdpServer({
    liveMode: true,
    failFirstDownloadMenuWithStuckOverlay: true,
    rejectFirstSubmit: true,
    spendOnReject: 0,
    alwaysRejectScene: 'Escena tres rechazada siempre',
    creditCost: 10,
    creditBalance: 200,
    mp4Templates: [clip1, clip2],
  });
  t.after(() => mock.close());

  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    studioData,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    flowRuntimeRoot: runtimeRoot,
  };
  const realIsolatedCore = loadIsolatedCore(customCfg);

  const projectId = 'proj_resilience';
  const escenas = [
    { escena: 1, needsFlow: true, copy: 'Escena uno con reintento de rechazo cero gasto.', duracion_seg: 14 },
    { escena: 2, needsFlow: true, copy: 'Escena dos prueba Save-First ante fallo posterior.', duracion_seg: 15 },
    { escena: 3, needsFlow: true, copy: 'Escena tres rechazada siempre por filtro.', duracion_seg: 10 },
  ];
  const scriptText = escenas.map((e) => e.copy).join(' ');
  const voiceId = 'voice-ciro';
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, voiceId])).digest('hex');
  fs.writeFileSync(path.join(studioData, 'master.wav'), Buffer.alloc(256, 1));
  fs.writeFileSync(path.join(studioData, 'blueprint.json'), JSON.stringify({ escenas }));
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Resiliencia Save-First',
        scriptText,
        voiceId,
        masterWavFileName: 'master.wav',
        jsonFileName: 'blueprint.json',
        calibration: { status: 'ready', fingerprint: fp },
      },
    ]),
  );

  // Wrap registerFlow to throw on Scene 2 AFTER Flow downloaded the MP4
  const wrappedCore = {
    ...realIsolatedCore,
    registerFlow: (pid, payload) => {
      if (Number(payload.scene) === 2) {
        throw Object.assign(new Error('Fallo local simulado posterior a descarga'), { code: 'SIMULATED_POST_DL_ERROR' });
      }
      return realIsolatedCore.registerFlow(pid, payload);
    },
  };

  const res = await flowMod.runProjectFlow(projectId, {
    visualFallback: false,
    notStartedTimeoutMs: 2000,
    overrides: {
      core: wrappedCore,
      cfg: customCfg,
      runtimeRoot,
      sleepFn: async () => {},
      launchBrowser: (opts) =>
        cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint }).then(async (b) => {
          const origAttach = b.attachPage;
          b.attachPage = async (...a) => {
            const p = await origAttach(...a);
            const origAwaitDl = p.awaitDownload.bind(p);
            p.awaitDownload = (fn, dir, dlOpts) => origAwaitDl(fn, dir, { ...dlOpts, timeoutMs: 250 });
            return p;
          };
          return b;
        }),
    },
  });

  assert.equal(res.ok, false);
  // Scene 1 succeeded on attempt 2 (after 0-spend rejection + stuck menu Escape recovery on download try 1 -> try 2)
  assert.equal(res.completedScenes.length, 1, JSON.stringify(res.pendingScenes));
  assert.equal(res.completedScenes[0].scene, 1);
  assert.equal(res.completedScenes[0].attempt, 2);
  assert.equal(mock.state.contextMenuOpen, false, 'Escape in finally must close stuck overlay');
  assert.ok(mock.state.escapeKeyCount >= 2);

  // Save-First proof: Scene 2 MP4 is ALREADY saved inside 02-flow/<revision>/scene-02-<sha16>.mp4 and NEVER deleted!
  const revDir = path.join(projectsRoot, projectId, '02-flow', res.revision);
  const revFiles = fs.readdirSync(revDir);
  const scene2SavedFile = revFiles.find((f) => f.startsWith('scene-02-') && f.endsWith('.mp4'));
  assert.ok(scene2SavedFile, `Expected scene-02-*.mp4 preserved by Save-First in ${revDir}, got ${revFiles.join(', ')}`);
  assert.equal(
    realIsolatedCore.fileHash(path.join(revDir, scene2SavedFile)),
    realIsolatedCore.fileHash(clip2),
  );
  assert.deepEqual(fs.readdirSync(path.join(runtimeRoot, 'downloads')), []);

  // Error policy proof: Scene 2 (technical post-download error) stays `pending` (NOT `missing_video`),
  // while Scene 3 (2x real policy rejection) IS recorded as `missing_video`.
  const stAfter = realIsolatedCore.status(projectId);
  const sc1 = stAfter.flow.scenes.find((s) => s.scene === 1);
  const sc2 = stAfter.flow.scenes.find((s) => s.scene === 2);
  const sc3 = stAfter.flow.scenes.find((s) => s.scene === 3);
  assert.equal(sc1.status, 'ready');
  assert.equal(sc2.status, 'pending');
  assert.equal(sc3.status, 'missing_video');
  assert.equal(sc3.missingCode, 'FLOW_TILE_REJECTED');

  // Resume recovery proof: re-running with real registerFlow recovers Scene 2 directly from 02-flow/<rev>/ without resubmitting Scene 2 to Flow!
  const submissionsBeforeResume = mock.state.submissions.length;
  const resumedRes = await flowMod.runProjectFlow(projectId, {
    visualFallback: false,
    notStartedTimeoutMs: 2000,
    overrides: {
      core: realIsolatedCore,
      cfg: customCfg,
      runtimeRoot,
      sleepFn: async () => {},
      launchBrowser: (opts) => cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint }),
    },
  });
  const s2Recovered = resumedRes.completedScenes.find((s) => s.scene === 2);
  assert.ok(s2Recovered, 'Expected Scene 2 to be recovered from Save-First MP4 on resume');
  assert.equal(s2Recovered.recoveredFromSaveFirst, true);
  assert.equal(realIsolatedCore.status(projectId).flow.scenes.find((s) => s.scene === 2).status, 'ready');
  // Only Scene 3 (which was missing_video) was attempted on resume, NOT Scene 2
  const resumedPrompts = mock.state.submissions.slice(submissionsBeforeResume).map((s) => s.prompt);
  assert.equal(resumedPrompts.some((p) => p.includes('Escena dos prueba Save-First')), false);

  // Reset only this production while preserving its voice, story and shared Flow resources.
  const epId = 'resiliencia-ep-a1b2c3d4';
  const epDir = path.join(customCfg.episodesRoot, epId);
  fs.mkdirSync(path.join(epDir, 'data'), { recursive: true });
  const voiceClockBytes = Buffer.from(JSON.stringify({ clockKind: 'voice-clock', durationMs: 39000 }, null, 2));
  const historiaBytes = Buffer.from('# Historia Visual\n\n### [0.0s - 39.0s] 1. Bloque\n- **Modo:** presenter-hook\n');
  fs.writeFileSync(path.join(epDir, 'data/voice-clock.json'), voiceClockBytes);
  fs.writeFileSync(path.join(epDir, 'data/historia-visual.md'), historiaBytes);
  const ctxBeforeReset = realIsolatedCore.context(projectId);
  realIsolatedCore.save(projectId, { ...ctxBeforeReset.manifest, episodeId: epId });
  realIsolatedCore.telemetry.recordCompletedProjectStep(projectId, {
    stage: 'voice',
    stepKey: 'voice.prepare',
    label: 'Voz 1.0x',
    durationMs: 12000,
  });
  fs.writeFileSync(path.join(runtimeRoot, 'downloads', 'orphan-guid'), 'leftover-bytes');
  const dirtyState = stateMod.readFlowState({ runtimeRoot });
  dirtyState.workspaces.byProduction.proj_deleted_orphan = 'https://flow.google.com/project/old';
  stateMod.writeFlowState(dirtyState, { runtimeRoot });

  const resetOut = execFileSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'reset', '--project', projectId],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        FABRICA_PROJECTS_ROOT: projectsRoot,
        VOZ_CIRO_DATA_DIR: studioData,
        FABRICA_FLOW_RUNTIME_DIR: runtimeRoot,
        VOZ_CIRO_DISABLE_DOTENV: '1',
      },
    },
  );
  const resetJson = JSON.parse(resetOut);
  assert.equal(resetJson.ok, true);
  assert.equal(resetJson.flowStatus, 'pending');
  assert.equal(resetJson.telemetryStageTotalsMs.flow, 0);
  assert.equal(resetJson.telemetryStageTotalsMs.montage, 0);
  assert.equal(resetJson.telemetryStageTotalsMs.voice, 12000);
  assert.equal(fs.existsSync(path.join(projectsRoot, projectId, '02-flow')), false);
  assert.equal(fs.readFileSync(path.join(runtimeRoot, 'downloads', 'orphan-guid'), 'utf8'), 'leftover-bytes');

  const stateAfterReset = stateMod.readFlowState({ runtimeRoot });
  assert.equal(stateAfterReset.workspaces.byProduction[projectId], undefined);
  assert.equal(stateAfterReset.workspaces.byProduction.proj_deleted_orphan, dirtyState.workspaces.byProduction.proj_deleted_orphan);
  assert.equal(stateAfterReset.pacing.lastStartedAt, dirtyState.pacing.lastStartedAt);

  const stClean = realIsolatedCore.status(projectId);
  assert.deepEqual(
    Array.from(stClean.stages, (s) => [s.id, s.status]),
    [
      ['research','skipped'],
      ['voice','ready'],
      ['direction','pending'],
      ['production','pending'],
      ['review','pending'],
      ['render','pending'],
    ],
  );
  assert.equal(stClean.flow.scenes.every((s) => s.status === 'pending'), true);
  assert.deepEqual(fs.readFileSync(path.join(epDir, 'data/voice-clock.json')), voiceClockBytes);
  assert.deepEqual(fs.readFileSync(path.join(epDir, 'data/historia-visual.md')), historiaBytes);
});

test('safety gates abort before submission on credit cap, reserve floor, unavailable duration, or CAPTCHA challenge, and purge cleans Flow orphans while preserving .runtime/flow/profile', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-safety-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const templateMp4 = makeValidMp4(path.join(tmp, 'template.mp4'));
  const mock = await startMockFlowCdpServer({
    liveMode: true,
    creditCost: 100,
    creditBalance: 150,
    availableDurations: [3, 4, 5, 6, 7, 8], // 14s intentionally unavailable for boundary test
    mp4TemplatePath: templateMp4,
  });
  t.after(() => mock.close());

  const runtimeRoot = path.join(tmp, 'runtime');
  const FIXED_BLOCK = 'Studio cinematic portrait lighting with steady medium camera framing and natural gesture.';
  let requestedDuration = 4;
  const safetyCore = {
    FLOW_FIXED_VISUAL_BLOCK_EN: FIXED_BLOCK,
    context: () => ({ id: 'proj_safety', root: path.join(tmp, 'proj_safety') }),
    voiceStatus: () => 'ready',
    prepareFlow: () => ({
      name: 'Safety Gate Test',
      revision: 'rev-safety',
      scenes: [
        {
          scene: 1,
          duration: requestedDuration,
          sceneTitle: 'Hook',
          copy: 'Apertura de seguridad.',
          promptScaffoldEn: `@personaje_ciro ${FIXED_BLOCK}\nDialogue:\nApertura de seguridad.`,
          emotion: 'intriga',
          attachesScenarioImage: false,
          status: 'pending',
        },
      ],
    }),
    resolveFile: (p) => p,
    status: () => ({ flow: { status: 'pending', message: '0/1', scenes: [] } }),
  };
  const overrides = {
    core: safetyCore,
    runtimeRoot,
    wsEndpoint: mock.wsEndpoint,
    sleepFn: async () => {},
  };

  // 1. Passive credit-exhausted banner in Google Flow aborts cleanly with FLOW_CREDITS_EXHAUSTED (without polling balances)
  mock.state.creditExhaustedBanner = 'No tienes suficientes créditos disponibles para generar este video.';
  await assert.rejects(
    () => flowMod.runProjectFlow('proj_safety', { visualFallback: false, overrides }),
    (err) => err.code === 'FLOW_CREDITS_EXHAUSTED' && /falta de créditos/i.test(err.message),
  );
  assert.equal(mock.state.submissions.length, 0);
  // Reset cooldown recorded by passive credit error before testing duration boundary
  mock.state.creditExhaustedBanner = null;
  const stResetCd = stateMod.readFlowState({ runtimeRoot });
  stResetCd.pacing.cooldown = null;
  stateMod.writeFlowState(stResetCd, { runtimeRoot });

  // 2. Unavailable exact duration (14s when slider only offers 3..8s) leaves scene pending with FLOW_DURATION_UNAVAILABLE and 0 submissions
  requestedDuration = 14;
  const unavailRes = await flowMod.runProjectFlow('proj_safety', { visualFallback: false, overrides });
  assert.equal(unavailRes.ok, false);
  assert.equal(unavailRes.pendingScenes[0].code, 'FLOW_DURATION_UNAVAILABLE');
  assert.equal(mock.state.submissions.length, 0);

  // 3. CAPTCHA challenge aborts immediately with FLOW_CHALLENGE_BLOCKED
  requestedDuration = 4;
  mock.state.hasCaptcha = true;
  await assert.rejects(
    () => flowMod.runProjectFlow('proj_safety', { visualFallback: false, overrides }),
    (err) => err.code === 'FLOW_CHALLENGE_BLOCKED',
  );
  assert.equal(mock.state.submissions.length, 0);

  // 5. Verify purgeWorkspace preserves .runtime/flow/profile & state.json while cleaning downloads and orphan production IDs
  const fakeCookies = path.join(runtimeRoot, 'profile', 'Default', 'Cookies');
  fs.mkdirSync(path.dirname(fakeCookies), { recursive: true });
  fs.writeFileSync(fakeCookies, 'sqlite-cookie-placeholder');
  fs.mkdirSync(path.join(runtimeRoot, 'downloads'), { recursive: true });
  fs.writeFileSync(path.join(runtimeRoot, 'downloads', 'stale-dl.mp4'), 'stale');

  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot: path.join(tmp, 'projects'),
    studioData: path.join(tmp, 'projects/studio-data'),
    episodesRoot: path.join(tmp, 'projects/episodes'),
    exportsRoot: path.join(tmp, 'projects/exports'),
    deliveryDir: path.join(tmp, 'delivery'),
    libraryRoot: path.join(tmp, 'library'),
    voiceRoot: path.join(tmp, 'voices'),
    alignmentRoot: path.join(tmp, 'alignment'),
    flowRuntimeRoot: runtimeRoot,
  };
  fs.mkdirSync(path.join(customCfg.projectsRoot, 'proj_ephemeral'), { recursive: true });
  fs.writeFileSync(path.join(customCfg.projectsRoot, 'proj_ephemeral/manifest.json'), '{}');
  fs.mkdirSync(path.join(customCfg.libraryRoot, 'fonts'), { recursive: true });
  fs.writeFileSync(path.join(customCfg.libraryRoot, 'fonts/manifest.json'), '[]');
  fs.mkdirSync(customCfg.voiceRoot, { recursive: true });

  const isolatedCore = loadIsolatedCore(customCfg);
  const purgeReq = createRequire(path.join(root, 'packages/core/purge-workspace.cjs'));
  const purgeBox = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'packages/core/purge-workspace.cjs'), 'utf8'),
    {
      module: purgeBox,
      exports: purgeBox.exports,
      require: (id) => (id === './projects.cjs' ? isolatedCore : purgeReq(id)),
      __dirname: path.join(root, 'packages/core'),
      process,
      Buffer,
      console,
      Array,
      Object,
    },
    { filename: path.join(root, 'packages/core/purge-workspace.cjs') },
  );

  const purged = await purgeBox.exports.purgeWorkspace({ archiveDelivered: false });
  assert.equal(purged.status, 'purged');
  assert.equal(purged.systemIntegrity, 'verified');
  assert.equal(fs.existsSync(path.join(customCfg.projectsRoot, 'proj_ephemeral')), false);
  assert.equal(fs.existsSync(fakeCookies), true);
  assert.equal(fs.existsSync(path.join(runtimeRoot, 'state.json')), true);
  assert.deepEqual(fs.readdirSync(path.join(runtimeRoot, 'downloads')), []);
  assert.deepEqual(stateMod.readFlowState({ runtimeRoot }).workspaces.byProduction, {});
});

test('downloadTopVideoTileMp4 falls back to authenticated videoSrc fetch and CLI flow/montage outputs stay <2KB while blocking incomplete montage without --allow-missing', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-cli-montage-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const validMp4 = makeValidMp4(path.join(tmp, 'fallback.mp4'), { color: 'navy', durationSec: 1.0 });
  const mp4Bytes = fs.readFileSync(validMp4);

  // 1. Test authenticated videoSrc byte fallback when UI menu trigger fails
  const fakePage = {
    _sleepFn: async () => {},
    async evaluate(fn, arg) {
      if (typeof fn === 'function' && fn.toString().includes('fetch(')) {
        return mp4Bytes.toString('base64');
      }
      if (typeof fn === 'function' && fn.toString().includes('window.location.href')) {
        return 'https://flow.google.com/project/test-project-13';
      }
      if (typeof fn === 'string' && fn.includes('vid.currentSrc')) {
        return 'https://flow.google.com/signed-media/clip.mp4';
      }
      return false;
    },
    async awaitDownload() {
      throw Object.assign(new Error('Simulated UI menu download timeout'), { code: 'FLOW_DOWNLOAD_FAILED' });
    },
    async pressKey() {},
    async send() {},
  };
  const fallbackDl = await driverMod.downloadTopVideoTileMp4(fakePage, {
    domIndex: 0,
    downloadDir: path.join(tmp, 'dl'),
    watchdogTimeoutMs: 50,
  });
  assert.equal(fs.existsSync(fallbackDl.filePath), true);
  assert.equal(fs.statSync(fallbackDl.filePath).size, mp4Bytes.length);

  // 2. Test CLI compact outputs (< 2 KB) and montage guard against missing Flow clips
  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(studioData, { recursive: true });

  const projectId = 'proj_compact_cli';
  const wavName = 'tts_voz_ciro_1x_fiel_2026-11-18T00-00-00-000Z_aa11bb.wav';
  const stamp = '2026-11-18T00-00-00-000Z_aa11bb';
  const sceneWavName = `scene_wav_${stamp}_escena_01_1s.wav`;
  execFileSync(
    ffmpegPath,
    ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '1', path.join(studioData, wavName)],
    { env: { ...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpegPath) }, stdio: 'ignore' },
  );
  fs.copyFileSync(path.join(studioData, wavName), path.join(studioData, sceneWavName));

  const scriptText = 'Escena uno lista. Escena dos pendiente.';
  const voiceId = 'voice-ciro';
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, voiceId])).digest('hex');
  fs.writeFileSync(
    path.join(studioData, 'blueprint.json'),
    JSON.stringify({
      escenas: [
        { escena: 1, needsFlow: true, copy: 'Escena uno lista.', duracion_seg: 1, frame_count_24fps: 24 },
        { escena: 2, needsFlow: true, copy: 'Escena dos pendiente.', duracion_seg: 1, frame_count_24fps: 24 },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(studioData, `session_meta_${stamp}.json`),
    JSON.stringify({
      stamp,
      revision: stamp,
      masterWavFileName: wavName,
      sceneWavs: [
        { escena: 1, duracion_seg: 1, duracion_ms: 1000, needsFlow: true, fileName: sceneWavName },
        { escena: 2, duracion_seg: 1, duracion_ms: 1000, needsFlow: true, fileName: sceneWavName },
      ],
      takesByScene: {},
      selectedTakeByScene: {},
      finalVideo: null,
    }),
  );
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Compact CLI',
        scriptText,
        voiceId,
        masterWavFileName: wavName,
        jsonFileName: 'blueprint.json',
        calibration: { status: 'ready', fingerprint: fp },
      },
    ]),
  );

  const cliEnv = {
    ...process.env,
    FABRICA_PROJECTS_ROOT: projectsRoot,
    VOZ_CIRO_DATA_DIR: studioData,
    FABRICA_FLOW_RUNTIME_DIR: runtimeRoot,
    VOZ_CIRO_DISABLE_DOTENV: '1',
    VOZ_CIRO_SKIP_FLOW_DIALOGUE_AUDIT: '1',
    VOZ_CIRO_DISABLE_PHONETIC_ALIGN: '1',
  };

  for (const blocker of ['FLOW_CHROME_MISSING', 'FLOW_PROFILE_IN_USE']) {
    await t.test(`production CLI builds a real montage with zero or partial clips on ${blocker}`, () => {
      for (const savedClips of [0, 1]) {
        const isolated = path.join(tmp, `fallback-${blocker}-${savedClips}`);
        const data = path.join(isolated, 'studio-data');
        fs.cpSync(studioData, data, { recursive: true });
        const flowRuntime = path.join(isolated, 'flow-runtime');
        const profile = path.join(flowRuntime, 'profile');
        const singleton = path.join(profile, 'SingletonLock');
        const singletonOwner = `${os.hostname()}-${process.pid}`;
        if (blocker === 'FLOW_PROFILE_IN_USE') {
          fs.mkdirSync(profile, { recursive: true });
          fs.symlinkSync(singletonOwner, singleton);
          fs.writeFileSync(path.join(profile, 'SingletonCookie'), 'active profile');
        }
        const env = { ...cliEnv, FABRICA_PROJECTS_ROOT: isolated, VOZ_CIRO_DATA_DIR: data,
          FABRICA_FLOW_RUNTIME_DIR: flowRuntime,
          STUDIO_CHROME: blocker === 'FLOW_PROFILE_IN_USE' ? process.execPath : path.join(isolated, 'chrome-missing'),
        };
        const cli = (...args) => JSON.parse(execFileSync(process.execPath,
          [path.join(root, 'scripts/fabrica.mjs'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 30000 }));
        if (savedClips) {
          cli('flow', 'prepare', '--project', projectId);
          cli('flow', 'register', '--project', projectId, '--scene', '1', '--file', validMp4);
        }
        if (blocker === 'FLOW_PROFILE_IN_USE') {
          execFileSync(process.execPath, ['-e', `
            const core = require('./packages/core/projects.cjs');
            const id = process.argv[1];
            core.prepareFlow(id, {visualFallback: true});
            core.reserveFlowVisualAttempt(id, {scene: 2, reservation: {
              projectUrl: 'https://flow.google.com/project/fixture', tileId: 'existing-tile',
            }});
          `, projectId], { cwd: root, env });
          const before = cli('flow', 'status', '--project', projectId, '--verbose');
          const collect = cli('flow', 'collect', '--project', projectId, '--scene', '2');
          const after = cli('flow', 'status', '--project', projectId, '--verbose');
          assert.equal(collect.flowBlocker.code, blocker);
          assert.deepEqual(after.scenes[1].visualAttempt, before.scenes[1].visualAttempt);
        }
        const originalVoice = fs.readFileSync(path.join(data, wavName));
        const result = cli('flow', 'run', '--project', projectId, '--montage', '--visual-fallback');
        assert.equal(result.ok, true);
        assert.equal(result.flowBlocker.code, blocker);
        assert.deepEqual(result.montage.missingVideoScenes, savedClips ? [2] : [1, 2]);
        assert.equal(result.flowStatus.progress.covered, 2 - savedClips);
        assert.equal(result.flowStatus.progress.approved, savedClips);
        assert.equal(result.flowStatus.diagnostic.code, blocker);
        const { actualDurationSec, hasAudioStream } = probeFlowVideo(path.join(data, result.montage.fileName));
        assert.equal(actualDurationSec, 2);
        assert.equal(hasAudioStream, true);
        assert.deepEqual(fs.readFileSync(path.join(data, wavName)), originalVoice);
        if (blocker === 'FLOW_PROFILE_IN_USE') {
          assert.equal(fs.readlinkSync(singleton), singletonOwner);
          assert.equal(fs.readFileSync(path.join(profile, 'SingletonCookie'), 'utf8'), 'active profile');
        }
      }
    });
  }

  const prepOut = execFileSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'prepare', '--project', projectId],
    { cwd: root, env: cliEnv, encoding: 'utf8' },
  );
  assert.ok(Buffer.byteLength(prepOut, 'utf8') < 2048, `Expected compact flow prepare < 2KB, got ${prepOut.length}B`);
  assert.equal(prepOut.includes('promptScaffoldEn'), false);

  const statusOut = execFileSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'status', '--project', projectId],
    { cwd: root, env: cliEnv, encoding: 'utf8' },
  );
  assert.ok(Buffer.byteLength(statusOut, 'utf8') < 2048);
  assert.equal(statusOut.includes('promptScaffoldEn'), false);
  const collected = JSON.parse(execFileSync(process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'collect', '--project', projectId, '--scene', '2'],
    { cwd: root, env: cliEnv, encoding: 'utf8' }));
  assert.equal(collected.skippedAll, true);
  assert.deepEqual(collected.completedScenes, []);

  // Register only Scene 1; Scene 2 remains pending -> `montage run` without --allow-missing MUST fail instead of silently producing black video!
  execFileSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'register', '--project', projectId, '--scene', '1', '--file', validMp4],
    { cwd: root, env: cliEnv, encoding: 'utf8' },
  );
  const blockedMontage = spawnSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'montage', 'run', '--project', projectId],
    { cwd: root, env: cliEnv, encoding: 'utf8' },
  );
  assert.notEqual(blockedMontage.status, 0, 'montage run must reject incomplete Flow scenes when --allow-missing is not set');
  assert.match(blockedMontage.stderr, /escenas:\s*2\b/, `Expected only Scene 2 missing after Scene 1 auto-sync, got: ${blockedMontage.stderr}`);

  // Register Scene 2 -> `montage run` auto-syncs ONLY unsynced Scene 2 (Scene 1 already synced!) and merges cleanly;
  // then re-registering Scene 2 with a new clip hash re-syncs ONLY Scene 2!
  const validMp4Scene2A = makeValidMp4(path.join(tmp, 's2-a.mp4'), { color: 'darkgreen', durationSec: 1.0 });
  const validMp4Scene2B = makeValidMp4(path.join(tmp, 's2-b.mp4'), { color: 'maroon', durationSec: 1.0 });
  execFileSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'register', '--project', projectId, '--scene', '2', '--file', validMp4Scene2A],
    { cwd: root, env: cliEnv, encoding: 'utf8' },
  );
  const firstMontageJson = JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(root, 'scripts/fabrica.mjs'), 'montage', 'run', '--project', projectId],
      { cwd: root, env: cliEnv, encoding: 'utf8', timeout: 45000 },
    ),
  );
  assert.equal(firstMontageJson.ok, true);
  assert.deepEqual(firstMontageJson.autoSyncedScenes.map((s) => s.scene), [2]);

  // Re-register Scene 2 with a distinct MP4 (new SHA-256) -> montage run skips Scene 1 and re-syncs only Scene 2
  execFileSync(
    process.execPath,
    [path.join(root, 'scripts/fabrica.mjs'), 'flow', 'register', '--project', projectId, '--scene', '2', '--file', validMp4Scene2B],
    { cwd: root, env: cliEnv, encoding: 'utf8' },
  );
  const secondMontageJson = JSON.parse(
    execFileSync(
      process.execPath,
      [path.join(root, 'scripts/fabrica.mjs'), 'montage', 'run', '--project', projectId],
      { cwd: root, env: cliEnv, encoding: 'utf8', timeout: 45000 },
    ),
  );
  assert.equal(secondMontageJson.ok, true);
  assert.deepEqual(secondMontageJson.autoSyncedScenes.map((s) => s.scene), [2]);
});

test('driver edge-case hardening: historical try-again-later / prompt rate-limit immunity, slider 3s..15s scale labels, and ProseMirror newline truncation fallback', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-driver-edge-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Launch headless local Chrome on an isolated temp profile (zero network calls, data: URLs only)
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!fs.existsSync(chromeBin)) return;

  const browser = await cdpMod.launchFlowBrowser({
    profileDir: path.join(tmp, 'chrome-profile'),
    chromeExecutable: chromeBin,
    headless: true,
    initialUrl: 'about:blank',
  });
  t.after(() => browser.close());

  const page = await browser.attachPage();
  page._sleepFn = async () => {};

  const html = `<!doctype html><html><body style="margin:0;padding:16px;font-family:sans-serif;">
    <flow-prompt-box style="display:block;width:720px;">
      <div id="pm-editor" contenteditable="true" role="textbox" style="width:600px;height:60px;border:1px solid #444;">
        <flow-character-ingredient-chip contenteditable="false">@personaje_ciro</flow-character-ingredient-chip>
      </div>
      <button aria-label="Botón de configuración" id="cfg-btn" style="width:140px;height:36px;">Omni 1.2 Flash crop_9_16 720p x1</button>
    </flow-prompt-box>
    <div class="cdk-overlay-container">
      <div class="cdk-overlay-pane" style="width:360px;height:140px;">
        <button role="radio" aria-checked="true" style="width:40px;height:30px;"><mat-icon>crop_9_16</mat-icon></button>
        <div data-duration-control="true" id="dur-wrap" style="width:300px;height:48px;">
          <span>3s</span> <strong id="cur-sec">14s</strong> <span>15s</span>
          <input id="dur-slider" type="range" aria-label="Longitud del video" min="0" max="12" step="1" value="11" style="width:200px;height:24px;" />
        </div>
      </div>
    </div>
    <flow-tile-container style="display:block;width:220px;height:80px;">
      <div>Couldn't generate video. Please try again later.</div>
    </flow-tile-container>
    <flow-tile-container style="display:block;width:220px;height:80px;">
      <video src="https://example.test/old-hist.mp4"></video>
    </flow-tile-container>
    <script>
      const sl = document.getElementById('dur-slider');
      sl.addEventListener('input', () => {
        document.getElementById('cur-sec').textContent = (Number(sl.value) + 3) + 's';
      });
      // Simulate ProseMirror stripping everything after the first newline on multi-line beforeinput/input
      const ed = document.getElementById('pm-editor');
      let truncatedOnce = false;
      ed.addEventListener('input', () => {
        if (!truncatedOnce && ed.innerText.includes('\\n')) {
          truncatedOnce = true;
          const chip = ed.querySelector('flow-character-ingredient-chip');
          const firstLine = ed.innerText.replace('@personaje_ciro', '').split('\\n')[0];
          ed.innerHTML = '';
          if (chip) ed.appendChild(chip);
          ed.appendChild(document.createTextNode(firstLine));
        }
      });
    </script>
  </body></html>`;

  await page.goto('data:text/html;charset=utf-8,' + encodeURIComponent(html));

  // 1. Slider container with "3s 14s 15s" endpoint scale labels moves cleanly to 15s (not fooled by "15s" max label!)
  const dur15 = await driverMod.setExactSceneDuration(page, 15);
  assert.equal(dur15.ok, true);
  assert.equal(await page.evaluate(() => document.getElementById('cur-sec').textContent), '15s');

  // 2. ProseMirror newline truncation triggers single-line fallback while preserving @personaje_ciro chip and literal copy
  await driverMod.appendPromptText(
    page,
    'Paragraph one about API rate limit.\n\nDialogue:\n¿Alguna vez has mandado a la mierda a ChatGPT?',
    {
      requiredSubstrings: [
        'Paragraph one about API rate limit.',
        '¿Alguna vez has mandado a la mierda a ChatGPT?',
      ],
    },
  );
  const chipIntact = await page.evaluate(() => Boolean(document.querySelector('#pm-editor flow-character-ingredient-chip')));
  assert.equal(chipIntact, true, 'Character chip must remain intact after appendPromptText');

  // The gallery and other editors may contain the correct name even while a
  // different character is attached to the active composer.
  await driverMod.assertSavedCharacterChip(page);
  await page.evaluate(() => {
    const chip = document.querySelector('flow-character-ingredient-chip');
    document.body.appendChild(chip.cloneNode(true));
    chip.textContent = 'Personaje_Ciro_Alternativo';
  });
  await assert.rejects(driverMod.assertSavedCharacterChip(page), {code:'FLOW_CHARACTER_NOT_BOUND'});

  // 3. Historical "try again later" tile + "rate limit" inside prompt editor MUST NOT trigger false-positive rateLimited
  const snapNoAlert = await driverMod.listVideoTilesSnapshot(page, { maxTiles: 10 });
  assert.equal(snapNoAlert.rateLimited, false);

  // 4. A specific unusual activity notice takes priority over generic frequency text.
  await page.evaluate(() => {
    const toast = document.createElement('div');
    toast.setAttribute('role', 'alert');
    toast.textContent = 'Too many requests — actividad inusual detectada.';
    document.body.appendChild(toast);
  });
  const snapWithAlert = await driverMod.listVideoTilesSnapshot(page, { maxTiles: 10 });
  assert.equal(snapWithAlert.signal.code, 'FLOW_UNUSUAL_ACTIVITY');
  assert.equal(snapWithAlert.rateLimited, false);

});

test('readAuthCookies and loginFlowAccount survive "CDP Storage.getCookies: Browser context management is not supported." and transient CDP errors via page-target Network.getCookies without leaking sessions', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-cdp-cookie-fallback-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }));

  const mock = await startMockFlowCdpServer({
    liveMode: true,
    browserContextManagementUnsupported: true,
    cookiesReadyAfterPolls: 3,
    transientTargetFailurePolls: [2],
    extraTargets: [
      {
        targetId: 'internal-top-chrome-1',
        type: 'page',
        url: 'chrome://signin-dice-web-intercept.top-chrome/',
      },
      {
        targetId: 'devtools-1',
        type: 'page',
        url: 'devtools://devtools/bundled/inspector.html',
      },
    ],
    activeEmail: 'demo1@example.com',
    creditBalance: 240,
  });
  t.after(() => mock.close());

  // Simulate starting on about:blank (like cold `flow run` / `flow account --verify` or mid-transition)
  mock.state.url = 'about:blank';

  // 1. Direct CdpConnection check: confirm root Storage.getCookies rejects with the exact Chrome error
  const rawBrowser = await cdpMod.launchFlowBrowser({ wsEndpoint: mock.wsEndpoint });
  await assert.rejects(
    () => rawBrowser.conn.send('Storage.getCookies', {}),
    /CDP Storage\.getCookies: Browser context management is not supported\./,
  );

  // Poll 1 on readAuthCookies: falls back to page-target Network.getCookies({ urls }), returns unauthenticated cleanly, and detaches session
  const firstRead = await rawBrowser.readAuthCookies();
  assert.equal(firstRead.authenticated, false);
  assert.equal(mock.state.activeSessions.size, 0, 'Temporary CDP target session must be detached after readAuthCookies');
  await rawBrowser.conn.close();

  // 2. loginFlowAccount tolerates BOTH "Browser context management is not supported." AND transient poll #2 target failure
  //    AND transient post-cookie login_redirect bounce before Google redirect settles, without closing the user's window
  mock.state.loginRedirect = true;
  let sleepCalls = 0;
  const runtimeRoot = path.join(tmp, 'runtime');
  const loginRes = await flowMod.loginFlowAccount({
    email: 'demo1@example.com',
    timeoutSec: 30,
    overrides: {
      runtimeRoot,
      wsEndpoint: mock.wsEndpoint,
      sleepFn: async () => {
        sleepCalls += 1;
        // After cookies become ready (poll >= 4) and first verify sees login_redirect, simulate user completing redirect
        if (mock.state.networkCookiesPolls >= 4) {
          mock.state.loginRedirect = false;
        }
      },
    },
  });

  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.email, 'demo1@example.com');
  assert.equal(loginRes.sessionStatus, 'ready');
  assert.equal(loginRes.lastKnownBalance, undefined);
  assert.ok(mock.state.storageCookiesErrors >= 3);
  assert.ok(mock.state.networkCookiesPolls >= 4);
  assert.ok(sleepCalls >= 3);

  // 3. inspectFlowAccount({ verifyLive: true }) at about:blank also succeeds when root Storage.getCookies is unsupported
  mock.state.url = 'about:blank';
  const liveDoctor = await flowMod.inspectFlowAccount({
    verifyLive: true,
    overrides: {
      runtimeRoot,
      wsEndpoint: mock.wsEndpoint,
      sleepFn: async () => {},
    },
  });
  assert.equal(liveDoctor.sessionStatus, 'ready');
  assert.equal(liveDoctor.verifiedEmail, 'demo1@example.com');
  assert.equal(mock.state.activeSessions.size, 0);

  // 4. Secondary fallback: when root Storage.getCookies throws AND Network.getCookies throws, page-level Storage.getCookies(sessionId) works
  mock.state.failNetworkGetCookies = true;
  mock.state.pageStorageCookiesSupported = true;
  mock.state.cookiesPolls = 10;
  const fallbackBrowser = await cdpMod.launchFlowBrowser({ wsEndpoint: mock.wsEndpoint });
  const pageStorageRead = await fallbackBrowser.readAuthCookies();
  assert.equal(pageStorageRead.authenticated, true);
  assert.equal(mock.state.activeSessions.size, 0);
  await fallbackBrowser.conn.close();

  // 5. Fast exit on user closing Chrome mid-login (FLOW_BROWSER_CLOSED) instead of hanging until timeout
  let closeChecks = 0;
  await assert.rejects(
    () =>
      flowMod.loginFlowAccount({
        email: 'demo1@example.com',
        timeoutSec: 600,
        overrides: {
          runtimeRoot: path.join(tmp, 'runtime-closed'),
          sleepFn: async () => {},
          launchBrowser: async () => {
            const fakeConn = { closed: false };
            return {
              conn: fakeConn,
              async readAuthCookies() {
                closeChecks += 1;
                fakeConn.closed = true;
                throw new Error('Conexión CDP cerrada.');
              },
              async attachPage() {
                throw new Error('Should not attach after browser closed');
              },
              async close() {},
            };
          },
        },
      }),
    (err) => err.code === 'FLOW_BROWSER_CLOSED',
  );
  assert.equal(closeChecks, 1);

  // 6. Timeout boundary (FLOW_LOGIN_TIMEOUT) surfaces last transient error cleanly without premature crash
  let fakeNow = 1_000_000;
  let timeoutPolls = 0;
  await assert.rejects(
    () =>
      flowMod.loginFlowAccount({
        email: 'demo1@example.com',
        timeoutSec: 15,
        overrides: {
          runtimeRoot: path.join(tmp, 'runtime-timeout'),
          nowFn: () => fakeNow,
          sleepFn: async () => {
            fakeNow += 6000;
          },
          launchBrowser: async () => ({
            conn: { closed: false },
            async readAuthCookies() {
              timeoutPolls += 1;
              throw new Error('CDP Storage.getCookies: Browser context management is not supported.');
            },
            async attachPage() {
              throw new Error('Unreachable');
            },
            async close() {},
          }),
        },
      }),
    (err) =>
      err.code === 'FLOW_LOGIN_TIMEOUT' &&
      /Browser context management is not supported/.test(err.message),
  );
  assert.equal(timeoutPolls, 3);
});

test('readAuthCookies uses a temporary local Chrome profile when Storage.getCookies fails', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-cdp-chrome-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }));
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(chromeBin)) {
    const chromeProfile = path.join(tmp, 'real-chrome-profile');
    const realBrowser = await cdpMod.launchFlowBrowser({
      profileDir: chromeProfile,
      chromeExecutable: chromeBin,
      headless: true,
      initialUrl: 'about:blank',
    });
    try {
      const seedPage = await realBrowser.attachPage();
      await seedPage.send('Network.setCookie', {
        name: 'SAPISID',
        value: 'real-sapisid',
        domain: '.google.com',
        path: '/',
        secure: true,
        url: 'https://www.google.com/',
      });
      await seedPage.send('Network.setCookie', {
        name: '__Secure-OSID',
        value: 'real-osid',
        domain: 'labs.google',
        path: '/fx',
        secure: true,
        url: 'https://labs.google/fx/tools/flow',
      });

      const origSend = realBrowser.conn.send.bind(realBrowser.conn);
      realBrowser.conn.send = (method, params, sessionId, timeoutMs) => {
        if (method === 'Storage.getCookies') {
          return Promise.reject(
            new Error('CDP Storage.getCookies: Browser context management is not supported.'),
          );
        }
        return origSend(method, params, sessionId, timeoutMs);
      };

      const realAuth = await realBrowser.readAuthCookies();
      assert.equal(realAuth.authenticated, true);
      assert.equal(realAuth.hasSapisid, true);
      assert.equal(realAuth.hasDedicatedFlowCookie, true);

      // Even when __Secure-OSID is scoped to a locale path NOT listed in AUTH_COOKIE_URLS (e.g. /fx/pt-BR/tools/flow),
      // Network.getAllCookies fallback on the page session discovers it cleanly at about:blank
      await seedPage.send('Network.deleteCookies', {
        name: '__Secure-OSID',
        domain: 'labs.google',
        path: '/fx',
      });
      await seedPage.send('Network.setCookie', {
        name: '__Secure-OSID',
        value: 'real-osid-unlisted-locale',
        domain: 'labs.google',
        path: '/fx/pt-BR/tools/flow',
        secure: true,
        url: 'https://labs.google/fx/pt-BR/tools/flow',
      });
      const unlistedPathAuth = await realBrowser.readAuthCookies();
      assert.equal(unlistedPathAuth.authenticated, true);
      assert.equal(unlistedPathAuth.hasSapisid, true);
      assert.equal(unlistedPathAuth.hasDedicatedFlowCookie, true);
    } finally {
      await realBrowser.close();
    }
  }
});

test('loginFlowAccount preserves 2FA, handles account switching and detects window closure', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-cdp-chooser-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const advMock = await startMockFlowCdpServer({
    liveMode: true,
    browserContextManagementUnsupported: true,
    cookiesReadyAfterPolls: 0,
    activeEmail: 'demo4@example.com',
    creditBalance: 310,
    extraTargets: [
      {
        targetId: 'internal-top-chrome-dice',
        type: 'page',
        url: 'chrome://signin-dice-web-intercept.top-chrome/',
      },
    ],
  });
  t.after(() => advMock.close());

  // Start on active 2FA page (cookies already present for another/partial session) -> must NOT navigate away;
  // then land on Flow with demo4@example.com -> must NOT kill window, must open AccountChooser once, wait on chooser,
  // and complete cleanly once user switches to demo1@example.com.
  advMock.state.url = 'https://accounts.google.com/v3/signin/challenge/dp';
  advMock.state.navigatedUrls = [];
  let advPolls = 0;
  const chooserLoginRes = await flowMod.loginFlowAccount({
    email: 'demo1@example.com',
    timeoutSec: 45,
    overrides: {
      runtimeRoot: path.join(tmp, 'runtime-chooser'),
      wsEndpoint: advMock.wsEndpoint,
      sleepFn: async () => {
        advPolls += 1;
        if (advPolls <= 2) {
          // User is still interacting with 2FA on accounts.google.com: loginFlowAccount must NOT have navigated away!
          assert.equal(
            advMock.state.navigatedUrls.length,
            0,
            'loginFlowAccount must never yank the active tab away while user is on accounts.google.com',
          );
        } else if (advPolls === 3) {
          // Simulate Google auto-redirecting to Flow under pre-existing demo4@example.com
          advMock.state.url = 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1';
        } else if (advPolls === 5) {
          // After loginFlowAccount redirected once to AccountChooser, simulate user completing switch to target account
          assert.equal(advMock.state.navigatedUrls.length, 1);
          assert.match(advMock.state.navigatedUrls[0], /accounts\.google\.com\/AccountChooser/);
          advMock.state.activeEmail = 'demo1@example.com';
          advMock.state.url = 'https://labs.google/fx/es/tools/flow/project/mock-proj-1';
        }
      },
    },
  });
  assert.equal(chooserLoginRes.ok, true);
  assert.equal(chooserLoginRes.email, 'demo1@example.com');
  assert.equal(chooserLoginRes.lastKnownBalance, undefined);

  // macOS red-button window close (0 open page targets while conn.closed === false) exits immediately with FLOW_BROWSER_CLOSED
  advMock.state.url = 'https://accounts.google.com/ServiceLogin';
  advMock.state.noOpenPageTargets = false;
  advMock.state.cookiesReadyAfterPolls = 999;
  let macCloseSleeps = 0;
  await assert.rejects(
    () =>
      flowMod.loginFlowAccount({
        email: 'demo1@example.com',
        timeoutSec: 600,
        overrides: {
          runtimeRoot: path.join(tmp, 'runtime-mac-close'),
          wsEndpoint: advMock.wsEndpoint,
          sleepFn: async () => {
            macCloseSleeps += 1;
            if (macCloseSleeps === 1) {
              // User clicks red macOS close button: page target disappears while Chrome process & root WS stay open
              advMock.state.noOpenPageTargets = true;
            }
          },
        },
      }),
    (err) => err.code === 'FLOW_BROWSER_CLOSED',
  );
  assert.ok(macCloseSleeps <= 3, `Expected immediate FLOW_BROWSER_CLOSED on 0 page targets, got ${macCloseSleeps} sleeps`);
});

test('Browser.setDownloadBehavior falls back to browserContextId when root context management is unsupported', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-cdp-download-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const advMock = await startMockFlowCdpServer({
    browserContextManagementUnsupported: true,
    mp4TemplatePath: makeValidMp4(path.join(tmp, 'dl-template.mp4')),
  });
  t.after(() => advMock.close());
  const dlBrowser = await cdpMod.launchFlowBrowser({ wsEndpoint: advMock.wsEndpoint });
  const dlPage = await dlBrowser.attachPage();
  dlPage._sleepFn = async () => {};
  advMock.state.tiles = [{ id: 'ready-1', polls: 99, mode: 'ready', videoSrc: 'https://flow.google.com/v.mp4' }];
  const dlRes = await driverMod.downloadTopVideoTileMp4(dlPage, {
    domIndex: 0,
    downloadDir: path.join(tmp, 'downloads-bctx'),
  });
  assert.ok(fs.existsSync(dlRes.filePath));
  await dlBrowser.conn.close();
});

test('runProjectFlow triggers onPhaseCStart + onSceneRegistered callbacks for lock-free montage pipelining and purgeWorkspace cleans ciro-cache + runtime montage', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-pipeline-hooks-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const validMp4 = makeValidMp4(path.join(tmp, 'scene1-ok.mp4'));
  const savedDir = path.join(tmp, 'projects', 'p_pipe', '02-flow', 'rev1');
  fs.mkdirSync(savedDir, { recursive: true });
  const preSavedClip = path.join(savedDir, `scene-01-${'a'.repeat(16)}.mp4`);
  fs.copyFileSync(validMp4, preSavedClip);

  let phaseCCount = 0;
  const registeredRecords = [];
  const fakeCore = {
    cfg: { studioRoot: path.join(root, 'apps/studio') },
    context: () => ({ root: path.join(tmp, 'projects', 'p_pipe'), manifest: { flow: { scenes: [] } } }),
    voiceStatus: () => 'ready',
    prepareFlow: () => ({
      projectId: 'p_pipe',
      revision: 'rev1',
      downloadDirectory: savedDir,
      scenes: [{ scene: 1, duration: 14, status: 'pending', needsFlow: true, copy: 'Hola mundo.', flowSpec: {} }],
    }),
    registerFlow: (_pid, rec) => ({
      scene: rec.scene,
      file: rec.file,
      sha256: 'a'.repeat(64),
      attempt: rec.attempt || 1,
      validation: { dialogue: 'not_checked' },
    }),
    status: () => ({ flow: { status: 'ready', scenes: [{ scene: 1, status: 'ready' }] } }),
    projectDir: () => path.join(tmp, 'projects', 'p_pipe'),
  };

  const res = await flowMod.runProjectFlow('p_pipe', {
    visualFallback: false,
    onPhaseCStart: () => { phaseCCount += 1; },
    onSceneRegistered: (rec) => { registeredRecords.push(rec); },
    keepWorkerWarm: true,
    overrides: {
      core: fakeCore,
      runtimeRoot: path.join(tmp, 'flow-rt'),
    },
  });
  assert.equal(res.ok, true, JSON.stringify(res.pendingScenes));
  assert.equal(res.recoveredFromSaveFirst, true);
  assert.equal(phaseCCount, 1, 'onPhaseCStart must fire once when clips register');
  assert.equal(registeredRecords.length, 1);
  assert.equal(registeredRecords[0].scene, 1);

  // Verify purgeWorkspace removes .runtime/alignment/ciro-cache and .runtime/montage while preserving .runtime/flow/profile
  const fakeRoot = path.join(tmp, 'fake-repo');
  const flowRuntimeDir = path.join(fakeRoot, '.runtime/flow');
  const customCfg = {
    ...baseCfg,
    root: fakeRoot,
    projectsRoot: path.join(fakeRoot, 'projects'),
    studioData: path.join(fakeRoot, 'projects/studio-data'),
    episodesRoot: path.join(fakeRoot, 'projects/episodes'),
    exportsRoot: path.join(fakeRoot, 'projects/exports'),
    deliveryDir: path.join(tmp, 'videos-ia'),
    libraryRoot: path.join(fakeRoot, 'library'),
    voiceRoot: path.join(fakeRoot, 'voices'),
    alignmentRoot: path.join(fakeRoot, 'alignment'),
    flowRuntimeRoot: flowRuntimeDir,
  };
  const ciroCacheDir = path.join(fakeRoot, '.runtime/alignment/ciro-cache');
  const runtimeMontageDir = path.join(fakeRoot, '.runtime/montage/black-gaps');
  const flowProfileDir = path.join(flowRuntimeDir, 'profile/Default');
  for (const d of [
    customCfg.studioData,
    customCfg.episodesRoot,
    customCfg.exportsRoot,
    path.join(customCfg.libraryRoot, 'fonts'),
    customCfg.voiceRoot,
    ciroCacheDir,
    runtimeMontageDir,
    flowProfileDir,
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(customCfg.libraryRoot, 'fonts/manifest.json'), '[]');
  fs.writeFileSync(path.join(ciroCacheDir, 'abc123.json'), '{"words":[]}');
  fs.writeFileSync(path.join(runtimeMontageDir, 'black_720x1280_24f_v1.mp4'), 'stub-black');
  fs.writeFileSync(path.join(flowProfileDir, 'Cookies'), 'keep-me');

  const isolatedCore = loadIsolatedCore(customCfg);
  const purgeReq = createRequire(path.join(root, 'packages/core/purge-workspace.cjs'));
  const purgeBox = { exports: {} };
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'packages/core/purge-workspace.cjs'), 'utf8'),
    {
      module: purgeBox,
      exports: purgeBox.exports,
      require: (id) => (id === './projects.cjs' ? isolatedCore : purgeReq(id)),
      __dirname: path.join(root, 'packages/core'),
      process,
      Buffer,
      console,
      Array,
      Object,
    },
    { filename: path.join(root, 'packages/core/purge-workspace.cjs') },
  );

  const purgeRes = await purgeBox.exports.purgeWorkspace({ archiveDelivered: false });
  assert.equal(purgeRes.status, 'purged');
  assert.equal(purgeRes.systemIntegrity, 'verified');
  assert.ok(purgeRes.bytesFreed > 0);
  assert.equal(fs.existsSync(ciroCacheDir), false, '.runtime/alignment/ciro-cache must be cleaned by purge');
  assert.equal(fs.existsSync(path.join(fakeRoot, '.runtime/montage')), false, '.runtime/montage must be cleaned by purge');
  assert.equal(fs.existsSync(path.join(flowProfileDir, 'Cookies')), true, '.runtime/flow/profile must be preserved by purge');

  // Verify safety guard blocks purging real repository projects/ inside NODE_TEST_CONTEXT
  const realPurge = require('../packages/core/purge-workspace.cjs');
  await assert.rejects(
    () => realPurge.purgeWorkspace({ archiveDelivered: false }),
    /NODE_TEST_CONTEXT/,
    'purgeWorkspace must refuse to wipe real projects/ inside node --test',
  );
});

test('runProjectFlow wav2vec2 dialogue gate retries truncated/omitted scenes once with dynamic prompt hint and enforces Save-Best when retry regresses', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-dialogue-savebest-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(studioData, { recursive: true });

  const templates = ['navy', 'darkgreen', 'maroon', 'teal', 'purple', 'olive'].map((c, idx) =>
    makeValidMp4(path.join(tmp, `sb-${idx + 1}.mp4`), { color: c, durationSec: 0.25 }),
  );
  const mock = await startMockFlowCdpServer({
    liveMode: true,
    historicalTileCount: 0,
    mp4Templates: templates,
  });
  t.after(() => mock.close());

  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    exportsRoot: path.join(projectsRoot, 'exports'),
    studioData,
    flowRuntimeRoot: runtimeRoot,
  };
  const isolatedCore = loadIsolatedCore(customCfg);

  const projectId = 'proj_savebest_gate';
  const masterWav = 'tts_voz_ciro_1x_fiel_sb.wav';
  const bpFile = 'blueprint_voz_ciro_flow_sb.json';
  const scriptText = 'Escena uno limpia y completa. Escena dos truncada al final. Escena tres omite una frase.';
  const escenas = [
    { escena: 1, nombre_escena: 'Uno', duracion_seg: 9, needsFlow: true, copy: 'Escena uno limpia y completa.' },
    { escena: 2, nombre_escena: 'Dos', duracion_seg: 10, needsFlow: true, copy: 'Escena dos truncada al final.' },
    { escena: 3, nombre_escena: 'Tres', duracion_seg: 10, needsFlow: true, copy: 'Escena tres omite una frase.' },
  ];
  fs.writeFileSync(path.join(studioData, masterWav), Buffer.from('RIFF0000WAVE'));
  fs.writeFileSync(path.join(studioData, bpFile), JSON.stringify({ titulo: 'SaveBest', escenas }));
  fs.writeFileSync(path.join(studioData, 'session_meta_sb.json'), JSON.stringify({ revision: 'rev_sb', takesByScene: {}, selectedTakeByScene: {}, finalVideo: null }));
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, 'auto'])).digest('hex');
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'SaveBest Gate',
        scriptText,
        voiceId: 'auto',
        masterWavFileName: masterWav,
        jsonFileName: bpFile,
        calibration: { status: 'ready', fingerprint: fp },
      },
    ]),
  );

  // Track audit calls per scene to simulate:
  // Scene 1: attempt 1 verified (no retry)
  // Scene 2: attempt 1 tailTruncated -> retry attempt 2 verified (keeps attempt 2)
  // Scene 3: attempt 1 Tier-1 verified soft escalation (cov 0.90) -> retry attempt 2 regresses to rejected omissions (Save-Best restores attempt 1!)
  const auditCallsByScene = { 1: 0, 2: 0, 3: 0 };
  const registeredByPipeline = [];
  const res = await flowMod.runProjectFlow(projectId, {
    visualFallback: false,
    verifyDialogue: true,
    onSceneRegistered: (rec) => registeredByPipeline.push({ scene: rec.scene, attempt: rec.attempt, dialogue: rec.validation?.dialogue }),
    overrides: {
      core: isolatedCore,
      cfg: customCfg,
      runtimeRoot,
      sleepFn: async () => {},
      launchBrowser: (opts) => cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint }),
      auditFlowClipDialogue: async ({ scene }) => {
        auditCallsByScene[scene] = (auditCallsByScene[scene] || 0) + 1;
        const callN = auditCallsByScene[scene];
        if (scene === 1) {
          return { dialogue: 'verified', coverageRatio: 1, omittedWords: [], omittedCount: 0, tailTruncated: false };
        }
        if (scene === 2) {
          if (callN === 1) {
            return { dialogue: 'omissions_detected', coverageRatio: 0.78, omittedWords: ['truncada', 'final'], omittedCount: 2, tailTruncated: true };
          }
          return { dialogue: 'verified', coverageRatio: 1, omittedWords: [], omittedCount: 0, tailTruncated: false };
        }
        if (callN === 1) {
          return { dialogue: 'verified', coverageRatio: 0.90, minWordScore: 0.62, omittedWords: [], omittedCount: 0, tailTruncated: false };
        }
        return { dialogue: 'omissions_detected', coverageRatio: 0.50, omittedWords: ['escena', 'tres', 'omite', 'frase'], omittedCount: 4, tailTruncated: true };
      },
    },
  });

  assert.equal(res.ok, true, JSON.stringify(res.pendingScenes));
  assert.deepEqual(auditCallsByScene, { 1: 1, 2: 2, 3: 2 }, 'Only scenes 2 and 3 should trigger 1 selective retry');
  assert.equal(mock.state.submissions.length, 5, '3 initial submissions + 2 selective retries = 5 total');
  // Retry prompt for Scene 2 must contain tail_truncated dynamic pacing hint
  const s2RetrySub = mock.state.submissions.filter((s) => s.prompt.includes('[Escena 02/03]'))[1];
  assert.match(s2RetrySub.prompt, /final sentence finishes cleanly/i);

  const byScene = new Map(res.completedScenes.map((c) => [c.scene, c]));
  assert.equal(byScene.get(1).dialogue, 'verified');
  assert.equal(byScene.get(1).attempt, 1);
  assert.equal(byScene.get(2).dialogue, 'verified');
  assert.equal(byScene.get(2).attempt, 2);
  assert.equal(byScene.get(3).dialogue, 'verified');
  assert.equal(byScene.get(3).saveBestKeptAttempt, 1, 'Save-Best must restore valid Tier-1 verified attempt 1 when attempt 2 regresses');
  assert.equal(byScene.get(3).coverageRatio, 0.90);

  // Pipeline callback must fire ONCE per scene with the final Save-Best winner (never on discarded attempt 1 of Scene 2!)
  assert.equal(registeredByPipeline.length, 3);
  assert.deepEqual(registeredByPipeline.map((r) => [r.scene, r.attempt]).sort((a, b) => a[0] - b[0]), [[1, 1], [2, 2], [3, 1]]);

  // Telemetry records clean final label, interWavePauseMs, and dialogueAuditMs
  assert.equal(typeof res.timing.interWavePauseMs, 'number');
  assert.equal(typeof res.timing.dialogueAuditMs, 'number');
  const tel = JSON.parse(fs.readFileSync(path.join(projectsRoot, projectId, 'telemetry.json'), 'utf8'));
  const flowRunStep = tel.steps.find((s) => s.stepKey === 'flow.run');
  assert.equal(flowRunStep.label, 'Generación Google Flow (3/3 clips)');
});

async function makeVisualFlowFixture(t, copies, settings = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-visual-fallback-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mp4TemplatePath = settings.accessOnly ? null : makeValidMp4(path.join(tmp, 'template.mp4'));
  let clock = Date.now();
  let montageReady = false;
  const mock = await startMockFlowCdpServer({ liveMode: true, mp4TemplatePath, nowFn: () => clock, ...settings });
  t.after(() => mock.close());
  const attempts = new Map();
  const registered = new Map();
  const accepted = new Map();
  const optionsSeen = [];
  let browserLaunches = 0;
  const getScenes = () => copies.map((copy, index) => {
    const scene = index + 1;
    return {
      scene, copy, duration: 7, needsFlow: true,
      ...(settings.direction ? { direction: settings.direction } : {}),
      status: registered.has(scene) ? 'ready' : accepted.has(scene) ? 'missing_video' : 'pending',
      ...(attempts.has(scene) ? { visualAttempt: attempts.get(scene) } : {}),
      ...(accepted.has(scene) ? { visualFallback: accepted.get(scene) } : {}),
      promptScaffoldEn: settings.promptForScene?.(scene, copy) ?? `@personaje_ciro [Scene ${scene} of ${copies.length}] ${copy}`,
    };
  });
  const core = {
    context: () => ({ root: tmp }),
    voiceStatus: () => 'ready',
    montageStatus: () => montageReady ? 'ready' : 'pending',
    buildFlowPromptScaffoldEn: settings.buildFlowPromptScaffoldEn,
    probeFlowVideo,
    prepareFlow: (_id, options) => {
      optionsSeen.push(options);
      return { scenes: getScenes(), revision: 'rev1', downloadDirectory: path.join(tmp, 'saved'),
        flowOutcome: 'pending', visualFallbackScenes: [...accepted.values()] };
    },
    reserveFlowVisualAttempt: (_id, { scene, reservation }) => {
      const previous = attempts.get(scene);
      if (previous?.code || previous?.outcome === 'uncertain' || previous?.count >= 2) return 0;
      assert.equal(mock.state.submissions.filter((sub) => sub.prompt.includes(copies[scene - 1])).length, previous?.count || 0);
      const count = (previous?.count || 0) + 1;
      const reserved = { count, outcome: 'uncertain', submissions: [...(previous?.submissions || []), {
        ...reservation, phase: 'reserved', attempt: count, observed: {},
      }] };
      attempts.set(scene, reserved);
      return reserved.count;
    },
    noteFlowVisualAttempt: (_id, { scene, attempt, phase, at, details }) => {
      const item = attempts.get(scene).submissions.at(-1);
      assert.equal(item.attempt, attempt);
      Object.assign(item, details);
      if (phase) {
        item.phase = phase;
        item.observed[phase] = at;
      }
      settings.onAttemptPhase?.(mock.state, phase);
    },
    finishFlowVisualAttempt: (_id, { scene, outcome, code, reason }) => {
      const { code: oldCode, reason: oldReason, ...rest } = attempts.get(scene);
      attempts.set(scene, { ...rest, outcome, ...(code ? { code, reason } : outcome === 'uncertain' && oldCode ? { code: oldCode, reason: oldReason } : {}) });
    },
    registerFlow: (_id, item) => {
      const record = { ...item, validation: { dialogue: 'not_checked' } };
      if (montageReady && item.preserveMontage) return { ...record, candidate: true };
      registered.set(item.scene, record);
      return record;
    },
    status: () => ({ flow: { scenes: getScenes() } }),
  };
  const run = (options = {}, overrides = {}) => flowMod.runProjectFlow('project', {
    visualFallback: true,
    overrides: {
      core,
      runtimeRoot: path.join(tmp, 'runtime'),
      nowFn: () => clock,
      sleepFn: async (ms) => { clock += ms; },
      auditFlowClipSubtitles: async () => ({ ok: true, burnedInSubtitles: false }),
      launchBrowser: (opts) => {
        browserLaunches += 1;
        return cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint });
      },
      ...overrides,
    },
    ...options,
  });
  return { run, mock, attempts, registered, accepted, optionsSeen, tmp, browserLaunches: () => browserLaunches,
    advanceClock: (ms) => { clock += ms; }, sealMontage: () => { montageReady = true; },
  };
}

test('Flow saldo · una sola lectura al terminar las tomas, incluso con cero créditos', async t => {
  const f = await makeVisualFlowFixture(t, ['Uno.', 'Dos.', 'Tres.'], {
    creditBalance: 36,
    onAttemptPhase(state, phase) {
      if (phase === 'submitted') state.creditBalance -= 12;
    },
  });
  const opts = { runtimeRoot: path.join(f.tmp, 'runtime') };
  const balance = () => stateMod.readFlowDoctorState(opts).creditBalance;
  assert.equal(balance(), null);
  assert.equal((await f.run()).ok, true);
  const saved = balance();
  assert.equal(saved.remaining, 0);
  assert.ok(Date.parse(saved.checkedAt) >= Date.parse(f.attempts.get(3).submissions[0].observed.submitted));
  assert.equal(f.mock.state.accountMenuOpen, false);
  assert.equal(f.mock.state.submissions.length, 3);
  await f.run({ collectOnly: true });
  await f.run({ dryRun: true });
  assert.equal(f.mock.state.accountMenuReads, 1);
  assert.deepEqual(balance(), saved);
});

test('Flow saldo · la verificación manual conserva la última lectura ante valores ambiguos o de otro perfil', async t => {
  const f = await makeVisualFlowFixture(t, ['Sin enviar.'], { accessOnly: true, creditLabel: '1.234 créditos de Google Flow' });
  let now = Date.now();
  const overrides = { runtimeRoot: path.join(f.tmp, 'runtime'), wsEndpoint: f.mock.wsEndpoint,
    nowFn: () => now, sleepFn: async ms => { now += ms; } };
  const verify = () => flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  const { state } = f.mock;
  const initial = (await verify()).creditBalance;
  assert.equal(initial.remaining, 1234);
  const passive = await flowMod.inspectFlowAccount({ overrides });
  assert.deepEqual(passive.creditBalance, initial);
  assert.equal(state.accountMenuReads, 1);
  for (const label of ['12 credits per video', '1.25 AI credits', '15 Google Flow credits\n50 Google Flow credits', '']) {
    state.creditLabel = label;
    assert.deepEqual((await verify()).creditBalance, initial);
  }
  state.creditLabel = '1 crédito de IA';
  state.panelEmail = 'otra@example.org';
  assert.deepEqual((await verify()).creditBalance, initial);
  state.panelEmail = state.activeEmail;
  const updated = (await verify()).creditBalance;
  assert.equal(updated.remaining, 1);
  assert.notEqual(updated.checkedAt, initial.checkedAt);
  assert.equal(state.submissions.length, 0);
});

test('Flow saldo · una lectura fallida no interrumpe el video ni genera otra toma', async t => {
  const f = await makeVisualFlowFixture(t, ['Una toma.'], { creditLabel: 'No disponible' });
  assert.equal((await f.run()).ok, true);
  assert.equal(f.mock.state.accountMenuReads, 1);
  assert.equal(f.mock.state.submissions.length, 1);
  assert.equal(stateMod.readFlowState({ runtimeRoot: path.join(f.tmp, 'runtime') }).account.creditBalance, null);
});

test('Flow multicuentas · un perfil ocupado deriva al respaldo verificado y la reserva fija la cuenta del proyecto', async (t) => {
  const email = 'respaldo@example.org';
  const f = await makeVisualFlowFixture(t, ['Prueba de respaldo.'], { activeEmail: email });
  const overrides = { runtimeRoot: path.join(f.tmp, 'runtime'), chromeExecutable: process.execPath };
  const id = accounts.registerAccount({ email, backup: true }, overrides);
  const backup = accounts.accountOptions(id, overrides);
  const { profileDir } = stateMod.resolveFlowPaths(backup);
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(path.join(profileDir, 'Local State'), '{}');
  const status = await flowMod.inspectFlowAccount({
    accountId: id, verifyLive: true, overrides: { ...overrides, wsEndpoint: f.mock.wsEndpoint },
  });
  assert.equal(status.prepared, true);
  assert.equal(status.verifiedEmail, email);
  assert.equal(status.characterCiroVerified, true);
  assert.equal(status.creditBalance.remaining, 50);
  f.mock.state.creditBalance = 38;
  const tried = [];
  const result = await f.run({}, {
    ...overrides,
    launchBrowser: opts => {
      tried.push(opts.profileDir);
      if (opts.profileDir !== profileDir) throw Object.assign(new Error('ocupado'), { code: 'FLOW_PROFILE_IN_USE' });
      return cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: f.mock.wsEndpoint });
    },
  });
  assert.deepEqual(tried, [stateMod.resolveFlowPaths(overrides).profileDir, profileDir]);
  assert.deepEqual(result.flowAccount, { id, fallbackFrom: 'primary', reason: 'FLOW_PROFILE_IN_USE' });
  assert.equal(result.ok, true);
  assert.equal(f.attempts.get(1).submissions[0].accountId, id);
  assert.equal(stateMod.readFlowState(overrides).workspaces.byProduction.project, undefined);
  assert.equal(stateMod.readFlowState(overrides).account.creditBalance, null);
  assert.equal(stateMod.readFlowState(backup).account.creditBalance.remaining, 38);
  assert.ok(stateMod.readFlowState(backup).workspaces.byProduction.project);
  assert.equal((await f.run({ dryRun: true })).flowAccount.id, id);
  await assert.rejects(f.run({ accountId: 'primary' }), { code: 'FLOW_ACCOUNT_CONFLICT' });
  assert.equal(f.mock.state.submissions.length, 1);
});

test('Flow multicuentas · si cambia el correo en el editor se detiene antes de reservar la siguiente toma', async t => {
  const f = await makeVisualFlowFixture(t, ['Primera toma.', 'Segunda toma.'], {
    onAttemptPhase(state, phase) {
      if (phase === 'identified') state.activeEmail = 'otra@example.org';
    },
  });
  await assert.rejects(f.run(), { code: 'FLOW_WRONG_ACCOUNT' });
  assert.equal(f.mock.state.submissions.length, 1);
  assert.equal(f.attempts.has(2), false);
});

test('Flow acceso CDP · producción comprueba Ciro de nuevo antes de reservar, configurar o enviar', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Sin envío'], { accessOnly: true });
  const overrides = { runtimeRoot: path.join(fixture.tmp, 'runtime'), wsEndpoint: fixture.mock.wsEndpoint };
  const live = await flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  assert.equal(live.characterCiroVerified, true);
  fixture.mock.state.characterAvailable = false;
  fixture.mock.state.tiles = [];
  await assert.rejects(fixture.run(), { code: 'FLOW_CHARACTER_NOT_BOUND' });
  assert.equal(fixture.attempts.size, 0);
  assert.equal(fixture.mock.state.settingsButtonClicks, 1);
  assert.deepEqual(fixture.mock.state.trashedTileIds, []);
  assert.deepEqual(fixture.mock.state.submissions, []);
  const cached = stateMod.readFlowDoctorState(overrides);
  assert.equal(cached.sessionStatus, 'ready');
  assert.equal(cached.characterCiroVerified, false);
  assert.equal(cached.bindingVerified, false);
});

test('visual fallback keeps terminal policy separate from another ready tile and never submits it again', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Solicitud primera prohibida.', 'Solicitud segunda correcta.'], {
    policyRejectScene: 'primera prohibida', historicalTileCount: 2,
  });
  const result = await fixture.run();
  assert.deepEqual(result.completedScenes.map(({ scene }) => scene), [2]);
  assert.deepEqual(result.pendingScenes.map(({ scene, code, fallbackEligible }) => [scene, code, fallbackEligible]), [
    [1, 'FLOW_TILE_POLICY_REJECTED', true],
  ]);
  assert.deepEqual(fixture.mock.state.trashedTileIds, []);
  assert.equal(fixture.mock.state.submissions.length, 2);
  assert.equal(fixture.attempts.get(1).count, 1);
  assert.equal(fixture.attempts.get(1).code, 'FLOW_TILE_POLICY_REJECTED');
  const resumed = await fixture.run({ scene: 1 });
  assert.equal(resumed.pendingScenes[0].code, 'FLOW_TILE_POLICY_REJECTED');
  assert.equal(fixture.browserLaunches(), 1);
});

test('visual fallback dry run reports accepted absences without including them as targets', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena con ausencia.']);
  fixture.accepted.set(1, { scene: 1, code: 'FLOW_TILE_REJECTED', reason: 'Rechazado' });
  const dry = await fixture.run({ scene: 1, dryRun: true });
  assert.deepEqual(fixture.optionsSeen, [{ visualFallback: true, allFlow: false, dryRun: true }]);
  assert.deepEqual(dry.targetScenes, []);
  assert.deepEqual(dry.visualFallbackScenes, [...fixture.accepted.values()]);
  assert.equal(fixture.browserLaunches(), 0);
});

test('Flow distingue la boca inmóvil de pausas, oclusiones, una palabra aislada y articulación', () => {
  const speech = Array.from({ length: 12 }, (_, i) => ({ atMs: 50 + i * 100, wordIndex: Math.floor(i / 4) }));
  const closed = speech.map(({ atMs }, i) => ({ atMs, width: 0.33, aperture: 0.019 + i * 0.0005 }));
  const moving = closed.map((s, i) => ({ ...s, aperture: i % 2 === 0 ? 0.15 : 0.021 }));
  const hold = flowMod.summarizeLipMotion(speech, closed);
  assert.equal(hold.status, 'static');
  assert.equal(hold.spokenSpanMs, 1200);
  assert.equal(hold.spanMs, 1100);
  assert.equal(flowMod.summarizeLipMotion(speech, moving).status, 'moving');
  assert.equal(flowMod.summarizeLipMotion(speech, closed.filter((_, i) => i !== 6)).status, 'inconclusive');
  assert.equal(flowMod.summarizeLipMotion(speech.filter((_, i) => i < 5 || i > 7), closed).status, 'inconclusive');
  assert.equal(flowMod.summarizeLipMotion(speech.map(t => ({ ...t, wordIndex: 1 })), closed).status, 'inconclusive');
  assert.equal(flowMod.summarizeLipMotion([], closed).status, 'inconclusive');
  const shift = frames => frames.map(s => ({ ...s, atMs: s.atMs + 2500 }));
  const mixed = flowMod.summarizeLipMotion([...speech, ...shift(speech)], [...moving, ...shift(closed)]);
  assert.equal(mixed.status, 'static');
  assert.equal(mixed.startMs, 2550);
});

test('Flow reintenta la boca inmóvil una vez con la dirección original y conserva el respaldo', async t => {
  const direction = { acting: 'Look straight at us.', spokenSec: 3 };
  const fixture = await makeVisualFlowFixture(t, ['Ahora sí.'], {
    direction, buildFlowPromptScaffoldEn(scene, _blueprint, _idx, _total, options) {
      assert.equal(options.retryReason, 'no_lip_motion');
      assert.deepEqual(scene.direction, direction);
      return `@personaje_ciro [Scene 1 of 1] ${scene.copy} ${scene.direction.acting}`;
    },
  });
  const lipMotion = { status: 'static', spanMs: 1400, spokenSamples: 17, usableSamples: 17 };
  const run = await fixture.run({}, { auditFlowClipDialogue: async () => ({ dialogue: 'verified', lipMotion }) });
  assert.equal(fixture.mock.state.submissions.length, 2);
  assert.equal(fixture.registered.size, 0);
  assert.equal(run.pendingScenes[0].code, 'FLOW_DIALOGUE_UNVERIFIED');
  assert.match(run.pendingScenes[0].reason, /boca permanece cerrada/);
  assert.equal(run.pendingScenes[0].fallbackEligible, true);
  assert.deepEqual(fixture.attempts.get(1).submissions.map(a => a.lipMotion), [lipMotion, lipMotion]);
  await fixture.run({ scene: 1 });
  assert.equal(fixture.mock.state.submissions.length, 2);
});

test('Flow acepta la segunda toma articulada y no reintenta cuando falta evidencia de labios', async t => {
  for (const first of ['static', 'inconclusive']) {
    const fixture = await makeVisualFlowFixture(t, ['Ahora sí.']);
    let checks = 0;
    const run = await fixture.run({}, { auditFlowClipDialogue: async () => ({
      dialogue: 'verified', lipMotion: { status: checks++ ? 'moving' : first },
    }) });
    assert.equal(fixture.mock.state.submissions.length, first === 'static' ? 2 : 1);
    assert.equal(fixture.registered.size, 1);
    assert.equal(run.dialogueAudit[0].lipMotion.status, first === 'static' ? 'moving' : 'inconclusive');
  }
});

test('Flow solo pide una alternativa expresa y conserva la actuación más cercana a la locución', async t => {
  for (const [alternative, spans, winner] of [
    [undefined, [3100], 1], ['', [3100], 1], ['   ', [3100], 1],
    ['Lift the coin.', [3000, 4200], 1], ['Lift the coin.', [3700, 3100], 2],
  ]) {
    const direction = { acting: 'Look at the coin.', spokenSec: 3, alternative };
    const fixture = await makeVisualFlowFixture(t, ['Una moneda.'], {
      direction, buildFlowPromptScaffoldEn(scene, _blueprint, _idx, _total, options) {
        assert.equal(options.retryReason, 'alternate_performance');
        return `@personaje_ciro [Scene 1 of 1] ${scene.copy} ${scene.direction.alternative}`;
      },
    });
    let checks = 0;
    const run = await fixture.run({}, { auditFlowClipDialogue: async () => ({
      dialogue: 'verified', lipMotion: { status: 'moving', spokenSpanMs: spans[checks++] },
    }) });
    assert.equal(fixture.mock.state.submissions.length, spans.length);
    assert.equal(fixture.registered.get(1)?.attempt, winner);
    assert.equal(run.dialogueAudit[0]?.lipMotion.spokenSpanMs, spans[winner - 1]);
    assert.deepEqual(fixture.attempts.get(1).submissions.map(a => a.lipMotion?.spokenSpanMs), spans);
  }
});

test('visual fallback never registers a burned clip, reinforces the prompt once, and keeps the two-attempt cap on resume', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena con subtítulos persistentes.']);
  const run = await fixture.run({}, {
    auditFlowClipSubtitles: async () => ({ ok: true, burnedInSubtitles: true }),
  });
  assert.equal(run.pendingScenes[0].code, 'FLOW_BURNED_SUBTITLES');
  assert.equal(run.pendingScenes[0].fallbackEligible, true);
  assert.equal(fixture.mock.state.submissions.length, 2);
  assert.ok(fixture.mock.state.submissions[1].prompt.includes(flowMod.FLOW_ANTI_SUBTITLES_REINFORCEMENT_EN));
  assert.equal(fixture.registered.size, 0);
  const resumed = await fixture.run({ scene: 1 });
  assert.equal(resumed.pendingScenes[0].code, 'FLOW_BURNED_SUBTITLES');
  assert.equal(fixture.browserLaunches(), 1);
});

test('visual fallback keeps OCR-unqualified downloads unregistered and avoids another submission on resume', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena pendiente de OCR.']);
  const first = await fixture.run({}, { auditFlowClipSubtitles: async () => null });
  assert.equal(first.pendingScenes[0].code, 'FLOW_OCR_UNAVAILABLE');
  assert.equal(first.pendingScenes[0].fallbackEligible, true);
  assert.equal(fixture.registered.size, 0);
  const second = await fixture.run();
  assert.equal(second.completedScenes[0].recoveredFromSaveFirst, true);
  assert.equal(fixture.registered.size, 1);
  assert.equal(fixture.mock.state.submissions.length, 1);
  assert.equal(fixture.browserLaunches(), 1);
});

test('visual fallback harvests exact settled clips before propagating the generation timeout and stops later waves', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena disponible.', 'Escena que no termina.', 'Escena de ola posterior.'], {
    neverSettleScene: 'no termina',
  });
  await assert.rejects(() => fixture.run({ generationTimeoutMs: 1800, maxConcurrent: 2 }), (error) => {
    assert.equal(error.code, 'FLOW_GENERATION_TIMEOUT');
    assert.deepEqual(error.completedScenes.map(({ scene }) => scene), [1]);
    assert.deepEqual(error.pendingScenes.map(({ scene, code }) => [scene, code]), [[2, 'FLOW_SUBMIT_UNCERTAIN']]);
    return true;
  });
  assert.deepEqual([...fixture.registered.keys()], [1]);
  assert.equal(fixture.attempts.get(2).outcome, 'uncertain');
  assert.equal(fixture.attempts.has(3), false);
  assert.equal(fixture.mock.state.submissions.length, 2);
  const resumed = await fixture.run({ scene: 2, generationTimeoutMs: 1800 });
  assert.equal(resumed.pendingScenes[0].code, 'FLOW_SUBMIT_UNCERTAIN');
  assert.equal(fixture.browserLaunches(), 2);
});

test('Flow conserva la última sesión ante fallos temporales y respeta una espera explícita sin volver a enviar', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Sin solicitud.'], { accessOnly: true });
  const runtimeRoot = path.join(fixture.tmp, 'runtime');
  const overrides = { runtimeRoot, wsEndpoint: fixture.mock.wsEndpoint, sleepFn: async () => {} };
  const live = await flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  assert.ok(live.bindingVerified);
  const before = stateMod.readFlowState(overrides).account;
  const busy = async () => { throw Object.assign(new Error('Ocupado'), { code: 'FLOW_PROFILE_IN_USE' }); };
  await assert.rejects(flowMod.inspectFlowAccount({ verifyLive: true, overrides: { ...overrides, launchBrowser: busy } }),
    { code: 'FLOW_PROFILE_IN_USE' });
  assert.deepEqual(stateMod.readFlowState(overrides).account, before);
  fixture.mock.state.creditExhaustedBanner = 'Servicio no disponible. Inténtalo de nuevo en 90 segundos.';
  await assert.rejects(fixture.run(), { code: 'FLOW_SERVICE_UNAVAILABLE' });
  const { account, pacing } = stateMod.readFlowState(overrides);
  assert.equal(account.sessionStatus, 'ready');
  assert.equal(account.bindingCheck.verified, true);
  assert.equal(pacing.cooldown.source, 'provider');
  assert.equal(Date.parse(pacing.cooldown.until) - Date.parse(pacing.cooldown.recordedAt), 90_000);
  assert.equal(pacing.consecutiveRateLimits, 0);
  await assert.rejects(flowMod.inspectFlowAccount({ verifyLive: true, overrides: {
    ...overrides, nowFn: () => Date.parse(pacing.cooldown.recordedAt) + 30000,
  } }), { code: 'FLOW_SERVICE_UNAVAILABLE', until: pacing.cooldown.until });
  await assert.rejects(fixture.run(), { code: 'FLOW_SERVICE_UNAVAILABLE' });
  assert.equal(fixture.browserLaunches(), 1);
  assert.deepEqual(stateMod.readFlowState(overrides).pacing.cooldown, pacing.cooldown);
  assert.equal(fixture.attempts.size, 0);
  assert.deepEqual(fixture.mock.state.submissions, []);
});

test('Flow identifica por el prefijo de una tarjeta truncada aunque todavía no tenga ID', async t => {
  const fixture = await makeVisualFlowFixture(t, ['Primera intervención.', 'Segunda intervención.'], {
    batchContainerMode: true,
    promptForScene: (scene, copy) => `@personaje_ciro [Escena 0${scene}/02] ${'acting '.repeat(18)}${copy}`,
  });
  const result = await fixture.run();
  assert.deepEqual(result.completedScenes.map(row => row.scene).sort(), [1, 2]);
  assert.equal(fixture.mock.state.submissions.length, 2);
});

test('Flow distingue actividad inusual, detiene envíos y recupera una toma hermana sin reiniciar la pausa', async (t) => {
  let warned = false;
  const fixture = await makeVisualFlowFixture(t, ['Primera toma.', 'Segunda toma.', 'Nunca enviar.'], {
    onAttemptPhase(state, phase) {
      if (warned || phase !== 'identified' || state.submissions.length !== 2) return;
      warned = true;
      Object.assign(state.tiles.find(tile => tile.prompt.includes('Primera toma.')), {
        mode: 'limited', notice: 'No se pudo completar la acción. Detectamos actividad inusual.',
      });
    },
  });
  const { state } = fixture.mock;
  await assert.rejects(fixture.run(), error => {
    assert.equal(error.code, 'FLOW_UNUSUAL_ACTIVITY');
    assert.deepEqual(error.pendingScenes.map(s => s.code), ['FLOW_UNUSUAL_ACTIVITY', 'FLOW_SUBMIT_UNCERTAIN']);
    return true;
  });
  const read = () => stateMod.readFlowState({ runtimeRoot: path.join(fixture.tmp, 'runtime') });
  const { pacing, account } = read();
  assert.equal(account.sessionStatus, 'ready');
  assert.equal(pacing.cooldown.reason, 'actividad');
  assert.equal(state.accountMenuReads, 0);
  assert.equal(pacing.cooldown.source, 'local');
  assert.equal(Date.parse(pacing.cooldown.until) - Date.parse(pacing.cooldown.recordedAt), 300_000);
  assert.equal(pacing.consecutiveRateLimits, 0);
  assert.equal(pacing.calmUntil, null);
  assert.equal(state.submissions.length, 2);
  const clicks = Array.from(fixture.attempts.values(), item => Date.parse(item.submissions[0].observed.submitted));
  assert.ok(clicks[1] - clicks[0] >= 10000);
  await assert.rejects(fixture.run({ collectOnly: true }), { code: 'FLOW_UNUSUAL_ACTIVITY' });
  assert.equal(fixture.browserLaunches(), 1);
  fixture.advanceClock(300_001);
  const result = await fixture.run({ collectOnly: true });
  assert.deepEqual(result.completedScenes.map(row => row.scene), [2]);
  assert.equal(result.pendingScenes[0].code, 'FLOW_UNUSUAL_ACTIVITY');
  assert.match(result.pendingScenes[0].reason, /Resultado incierto/);
  assert.equal(read().pacing.cooldown, null);
  assert.equal(state.submissions.length, 2);
  assert.equal(state.downloadAttempts, 1);
});

test('Flow protege el borrador al iniciar producción sin reservar ni cambiar los ajustes', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['No enviar.'], { accessOnly: true });
  const { state } = fixture.mock;
  state.promptValue = 'Mi borrador';
  await assert.rejects(fixture.run(), { code: 'FLOW_COMPOSER_OCCUPIED' });
  assert.equal(state.promptValue, 'Mi borrador');
  assert.equal(state.settingsButtonClicks, 0);
  assert.equal(fixture.attempts.size, 0);
  assert.equal(state.submissions.length, 0);
});

test('Flow espera el intervalo restante al reanudar y conserva el límite en el siguiente reintento', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Apertura.', 'Segunda.'], { rejectFirstSubmit: true });
  const result = await fixture.run({ scene: 1 });
  assert.equal(result.ok, true);
  assert.equal(fixture.attempts.get(1).count, 2);
  await fixture.run({ scene: 2 });
  const clicks = [...fixture.attempts.values()].flatMap(a => a.submissions.map(s => Date.parse(s.observed.submitted)));
  assert.equal(clicks.length, 3);
  assert.ok(clicks[1] - clicks[0] >= 10000);
  assert.ok(clicks[2] - clicks[1] >= 10000);
  assert.equal(fixture.browserLaunches(), 2);
});

test('Flow permite recoger tomas ya enviadas si una tarjeta agota la cuota, sin habilitar nuevos clics', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Primera toma.', 'Segunda toma.', 'Otra pendiente.'], {
    onAttemptPhase(state, phase) {
      if (phase === 'identified' && state.submissions.length === 2) {
        Object.assign(state.tiles.find(tile => tile.prompt.includes('Primera toma.')), {
          mode: 'limited', notice: 'Cuota agotada. Inténtalo de nuevo en 2 horas.',
        });
      }
    },
  });
  await assert.rejects(fixture.run(), error => {
    assert.equal(error.code, 'FLOW_QUOTA_EXHAUSTED');
    assert.deepEqual(error.completedScenes.map(row => row.scene), [2]);
    return true;
  });
  const { state } = fixture.mock;
  assert.equal(state.submissions.length, 2);
  const pacing = () => stateMod.readFlowState({ runtimeRoot: path.join(fixture.tmp, 'runtime') }).pacing;
  const pause = pacing().cooldown;
  assert.equal(pause.reason, 'cuota');
  assert.equal(pause.source, 'provider');
  assert.equal(Date.parse(pause.until) - Date.parse(pause.recordedAt), 7200000);
  await fixture.run({ collectOnly: true });
  assert.deepEqual(pacing().cooldown, pause);
  await assert.rejects(fixture.run({ scene: 3 }), { code: 'FLOW_QUOTA_EXHAUSTED' });
  assert.equal(state.submissions.length, 2);
});

test('Flow pausa la tanda una vez y recupera su tercera tarjeta después del descanso sin otro clic', async (t) => {
  let paused = false;
  let pollsAtLimit;
  const fixture = await makeVisualFlowFixture(t, ['Escena uno.', 'Escena dos.', 'Escena tres.'], {
    onAttemptPhase(state, phase) {
      if (phase === 'generating' && paused) pollsAtLimit = state.tiles[0].polls;
      if (paused || phase !== 'identified' || state.submissions.length !== 3) return;
      paused = true;
      for (const tile of state.tiles.filter(t => t.mode !== 'character')) {
        tile.mode = tile.prompt.includes('Escena tres.') ? 'never-settles' : 'limited';
      }
    },
  });
  const { state } = fixture.mock;
  const pacing = () => stateMod.readFlowState({ runtimeRoot: path.join(fixture.tmp, 'runtime') }).pacing;
  await assert.rejects(fixture.run(), (err) => {
    assert.equal(err.code, 'FLOW_RATE_LIMITED');
    assert.deepEqual(err.pendingScenes.map(row => row.code), ['FLOW_RATE_LIMITED', 'FLOW_RATE_LIMITED', 'FLOW_SUBMIT_UNCERTAIN']);
    return true;
  });
  const firstPause = pacing();
  assert.equal(firstPause.consecutiveRateLimits, 1);
  assert.equal(state.submissions.length, 3);
  assert.equal(state.downloadAttempts, 0);
  assert.equal(fixture.attempts.get(3).submissions[0].phase, 'generating');
  assert.equal(state.tiles[0].polls, pollsAtLimit, 'no se vuelve a consultar la cuadrícula tras un límite');
  for (const n of [1, 2]) assert.equal(fixture.attempts.get(n).submissions[0].signalCode, 'FLOW_RATE_LIMITED');
  await assert.rejects(fixture.run({ collectOnly: true }), { code: 'FLOW_RATE_LIMITED' });
  assert.equal(fixture.browserLaunches(), 1, 'no se abre el navegador durante el descanso');
  fixture.advanceClock(31 * 60 * 1000);
  state.tiles.find(tile => tile.prompt.includes('Escena tres.')).mode = 'ready';
  // Compatibility with the previous implementation which recorded only
  // the timestamp and the per-scene fallback, without rateLimitedAt.
  delete fixture.attempts.get(1).submissions[0].signalCode;
  fixture.accepted.set(1, { scene: 1, code: 'FLOW_RATE_LIMITED' });
  const result = await fixture.run({ collectOnly: true });
  assert.deepEqual(result.completedScenes.map(row => row.scene), [3]);
  assert.deepEqual(result.pendingScenes.map(row => row.scene), [1, 2]);
  assert.equal(pacing().cooldown, null);
  assert.equal(pacing().lastRateLimitAt, firstPause.lastRateLimitAt);
  assert.equal(state.submissions.length, 3);
  assert.equal(state.downloadAttempts, 1);
  assert.equal(fixture.attempts.get(1).outcome, 'uncertain');
  state.creditExhaustedBanner = 'Too many requests';
  await assert.rejects(fixture.run({ collectOnly: true }), { code: 'FLOW_RATE_LIMITED' });
  assert.equal(pacing().consecutiveRateLimits, 2, 'una alerta global nueva siempre bloquea');
  assert.equal(state.submissions.length, 3);
});

test('Flow detiene la tanda antes de reservar otra toma si la primera tarjeta acaba de informar un límite', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Primer envío.', 'No enviar.'], {
    accessOnly: true,
    onAttemptPhase(state, phase) {
      if (phase === 'identified') state.tiles[0].mode = 'limited';
    },
  });
  await assert.rejects(fixture.run(), { code: 'FLOW_RATE_LIMITED' });
  assert.equal(fixture.attempts.size, 1);
  assert.equal(fixture.attempts.get(1).outcome, 'uncertain');
  assert.equal(fixture.mock.state.submissions.length, 1);
  assert.equal(fixture.mock.state.downloadAttempts, 0);
});

test('visual fallback stops submissions after a click with no confirmed tile and keeps the preceding clip', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena primero disponible.', 'Escena sin tarjeta.', 'Escena que no debe enviarse.'], {
    neverSpawnScene: 'sin tarjeta',
  });
  await assert.rejects(() => fixture.run({ notStartedTimeoutMs: 1800 }), (error) => {
    assert.equal(error.code, 'FLOW_NOT_STARTED');
    assert.deepEqual(error.completedScenes.map(({ scene }) => scene), [1]);
    assert.deepEqual(error.pendingScenes.map(({ scene, code }) => [scene, code]), [[2, 'FLOW_SUBMIT_UNCERTAIN']]);
    return true;
  });
  assert.equal(fixture.attempts.get(2).outcome, 'uncertain');
  assert.equal(fixture.attempts.has(3), false);
  assert.equal(fixture.mock.state.submissions.length, 2);
});

test('visual fallback reports a known pre-submit control failure without reserving or clicking', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena cuya duración no está habilitada.'], {
    availableDurations: [4, 5, 8, 10],
  });
  const result = await fixture.run();
  assert.deepEqual(result.pendingScenes.map(({ scene, code, fallbackEligible }) => [scene, code, fallbackEligible]), [
    [1, 'FLOW_DURATION_UNAVAILABLE', true],
  ]);
  assert.equal(fixture.attempts.size, 0);
  assert.equal(fixture.mock.state.submissions.length, 0);
});

test('Flow resumes after Chrome closes with a recorded card ID and does not send another request', async (t) => {
  let interrupted = false;
  const fixture = await makeVisualFlowFixture(t, ['Escena con tarjeta confirmada.'], {
    onAttemptPhase(state, phase) {
      if (!interrupted && phase === 'identified') {
        interrupted = true;
        state.dropNextCommand = true;
      }
    },
  });
  await assert.rejects(fixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  const prior = fixture.attempts.get(1).submissions[0];
  assert.equal(prior.tileId, 'tile-1');
  assert.ok(prior.observed.submitted && prior.observed.identified);
  const result = await fixture.run();
  assert.ok(result.completedScenes[0].recoveredFromFlow);
  assert.equal(result.timing.recoveredScenes, 1);
  assert.ok(prior.observed.downloaded && prior.observed.validated);
  assert.equal(fixture.mock.state.submissions.length, 1);
  assert.deepEqual(fixture.mock.state.downloadTileIds, ['tile-1']);
});

test('Flow collect ignores a prior revision and stages a late matching take after montage', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Escena para recuperar.'], {
    showCardPrompt: true, dropAfterFirstSubmit: true, showAfterMs: 10000,
  });
  await assert.rejects(fixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  const prior = fixture.attempts.get(1).submissions[0];
  assert.equal(prior.phase, 'reserved');
  assert.equal(prior.tileId, undefined);
  const tile = fixture.mock.state.tiles.find(row => row.id === 'tile-1');
  fixture.mock.state.tiles.push({ ...tile, id: 'old-revision', mode: 'ready',
    shownAt: 0, createdAt: new Date(Date.parse(prior.reservedAt) - 1000).toISOString(),
  });
  const before = await fixture.run({ scene: 1, collectOnly: true });
  assert.equal(before.pendingScenes[0].code, 'FLOW_SUBMIT_UNCERTAIN');
  assert.equal(fixture.mock.state.downloadAttempts, 0);

  fixture.accepted.set(1, { scene: 1, code: 'FLOW_SUBMIT_UNCERTAIN' });
  fixture.sealMontage();
  fixture.advanceClock(10000);
  const after = await fixture.run({ scene: 1, collectOnly: true });
  assert.deepEqual(after.completedScenes, []);
  assert.deepEqual(after.candidateScenes.map(row => row.scene), [1]);
  assert.ok(prior.candidate);
  assert.equal(fixture.registered.size, 0);
  assert.equal(fixture.accepted.size, 1);
  assert.equal(fixture.mock.state.submissions.length, 1);
  assert.deepEqual(fixture.mock.state.downloadTileIds, ['tile-1']);
});

test('Flow rejects two indistinguishable candidate cards without downloading or resending', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Una instrucción con dos tarjetas.'], {
    showCardPrompt: true, dropAfterFirstSubmit: true,
  });
  await assert.rejects(fixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  const tile = fixture.mock.state.tiles.find(row => row.id === 'tile-1');
  fixture.mock.state.tiles.push({ ...tile, id: 'duplicate-tile' });
  const result = await fixture.run({ collectOnly: true });
  assert.equal(result.pendingScenes[0].code, 'FLOW_CARD_AMBIGUOUS');
  assert.equal(fixture.mock.state.downloadAttempts, 0);
  assert.equal(fixture.mock.state.submissions.length, 1);
  assert.equal(fixture.attempts.get(1).count, 1);
});

test('Flow waits for a late unconfirmed card within the original wave window before mounting', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['La tarjeta tarda en aparecer.'], {
    showCardPrompt: true, dropAfterFirstSubmit: true, showAfterMs: 1800,
  });
  await assert.rejects(fixture.run({ generationTimeoutMs: 3000 }), { code: 'FLOW_BROWSER_CLOSED' });
  const result = await fixture.run({ generationTimeoutMs: 3000 });
  assert.deepEqual(result.completedScenes.map(row => row.scene), [1]);
  assert.ok(result.completedScenes[0].recoveredFromFlow);
  assert.ok(result.timing.totalMs <= 3000, 'the restart uses the remaining original generation window');
  assert.equal(fixture.mock.state.submissions.length, 1);
});

test('Flow isolates a corrupt download, keeps healthy siblings, and records a redacted grid', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Toma válida.', 'Toma corrupta.'], { corruptDownloadScene: 'corrupta' });
  const result = await fixture.run();
  assert.deepEqual(result.completedScenes.map(row => row.scene), [1]);
  assert.deepEqual(result.pendingScenes.map(({ scene, code, fallbackEligible }) => [scene, code, fallbackEligible]), [
    [2, 'FLOW_INVALID_CONTAINER', true],
  ]);
  assert.equal(fixture.attempts.get(2).submissions[0].observed.downloaded, undefined);
  assert.equal(fixture.mock.state.submissions.length, 2);
  assert.equal(fixture.mock.state.downloadTileIds.filter(id => id === 'tile-2').length, 3);
  const diagnosticDir = path.join(fixture.tmp, 'saved', 'diagnostics');
  const report = fs.readdirSync(diagnosticDir).find(name => name.endsWith('.json'));
  const contents = fs.readFileSync(path.join(diagnosticDir, report), 'utf8');
  const diagnostic = JSON.parse(contents);
  assert.equal(diagnostic.code, 'FLOW_INVALID_CONTAINER');
  assert.equal(diagnostic.cards.length, 2);
  assert.ok(fs.existsSync(diagnostic.screenshot));
  assert.doesNotMatch(contents, /Toma corrupta|mock-sapisid|blob:/);
});

test('incremental Flow saves the first valid clip earlier than the wait-for-all reference', async (t) => {
  const copies = ['Toma rápida.', 'Toma lenta.'];
  const settings = { generationDelayMs: prompt => prompt.includes('lenta') ? 4500 : 1500, showCardPrompt: true };
  const reference = await makeVisualFlowFixture(t, copies, settings);
  const incremental = await makeVisualFlowFixture(t, copies, settings);
  const oldRun = await reference.run({ visualFallback: false });
  const newRun = await incremental.run();
  assert.deepEqual(oldRun.completedScenes.map(row => row.scene), [1, 2]);
  assert.deepEqual(newRun.completedScenes.map(row => row.scene), [1, 2]);
  assert.ok(newRun.timing.firstApprovedClipMs < oldRun.timing.firstApprovedClipMs);
  assert.ok(newRun.timing.totalMs <= oldRun.timing.totalMs);
  t.diagnostic(`Reloj simulado en ms · primera toma ${oldRun.timing.firstApprovedClipMs} → ${newRun.timing.firstApprovedClipMs} · total ${oldRun.timing.totalMs} → ${newRun.timing.totalMs} · tomas 2 → 2`);
});

test('Path A: runProjectFlow uses decoupled flowSpec.durationSec across all 5 call sites, preserves blueprint uniones on retry, holds phonetic lease, and handles stutter_detected', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-flow-path-a-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const runtimeRoot = path.join(tmp, 'runtime-flow');
  fs.mkdirSync(studioData, { recursive: true });

  const mp4Templates = ['navy', 'darkgreen', 'maroon'].map((c, idx) =>
    makeValidMp4(path.join(tmp, `pa-${idx + 1}.mp4`), { color: c, durationSec: 8.5 }),
  );
  const mock = await startMockFlowCdpServer({
    liveMode: true,
    historicalTileCount: 0,
    mp4Templates,
  });
  t.after(() => mock.close());

  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    exportsRoot: path.join(projectsRoot, 'exports'),
    studioData,
    flowRuntimeRoot: runtimeRoot,
  };
  const isolatedCore = loadIsolatedCore(customCfg);

  const projectId = 'proj_flow_path_a_01';
  const masterWav = 'tts_voz_ciro_1x_fiel_pa.wav';
  const bpFile = 'blueprint_voz_ciro_flow_pa.json';
  const blueprint = {
    titulo: 'Path A Decoupled',
    duracion_total_seg: 13.5,
    total_escenas: 2,
    uniones: [
      { desde: 1, hacia: 2, tipo: 'corte_fluido', continuidad_en: 'Keep direct eye contact across beat' },
    ],
    escenas: [
      {
        escena: 1,
        nombre_escena: 'Bloque corto exacto',
        duracion_seg: 6.75,
        frame_count_24fps: 162,
        flow_duracion_seg: 9,
        needsFlow: true,
        copy: 'Una IA procesa rápido.',
      },
      {
        escena: 2,
        nombre_escena: 'Bloque con tartamudeo',
        duracion_seg: 6.75,
        frame_count_24fps: 162,
        flow_duracion_seg: 8,
        needsFlow: true,
        copy: 'Pero el mismo sentido común falta.',
      },
    ],
  };
  const scriptText = 'Una IA procesa rápido. Pero el mismo sentido común falta.';
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, 'auto'])).digest('hex');
  fs.writeFileSync(path.join(studioData, masterWav), Buffer.from('RIFF0000WAVE'));
  fs.writeFileSync(path.join(studioData, bpFile), JSON.stringify(blueprint, null, 2));
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Path A Decoupled',
        scriptText,
        voiceId: 'auto',
        masterWavFileName: masterWav,
        jsonFileName: bpFile,
        calibration: {
          status: 'ready',
          fingerprint: fp,
          revision: 'rev_pa',
          calibrationPolicy: { policyId: 'continuous-flow-safe', policyVersion: 'flow-safe-v6', packingMode: 'continuous-flow-safe', frameExactStage1: true },
          scenes: [
            { status: 'ready', calibratedBlock: { bloque: 1, duracion_seg: 6.75, flow_duracion_seg: 9, fin_voz_seg: 6.53, pausa_final_seg: 0.22, silabas_finales: 12, frameExactStage1: true } },
            { status: 'ready', calibratedBlock: { bloque: 2, duracion_seg: 6.75, flow_duracion_seg: 8, fin_voz_seg: 6.54, pausa_final_seg: 0.21, silabas_finales: 13, frameExactStage1: true } },
          ],
        },
        blueprint,
      },
    ]),
  );

  const epDir = path.join(projectsRoot, 'episodes/path-a-ep');
  fs.mkdirSync(path.join(epDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(epDir, 'data/historia-visual.md'), '# Historia Visual: path-a-ep\n');
  isolatedCore.save(projectId, { episodeId: 'path-a-ep', flow: { scenes: [] } });

  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.writeFileSync(
    path.join(runtimeRoot, 'state.json'),
    JSON.stringify({
      schemaVersion: 'fabrica-flow-state-1',
      account: { expectedEmail: 'demo1@example.com', verifiedEmail: 'demo1@example.com', sessionStatus: 'ready', characterCiroVerified: true },
      workspaces: { byProduction: {}, activeSlots: {}, characterProjectUrl: 'https://flow.google.com/project/test-02' },
      pacing: { cooldown: null, consecutiveRateLimits: 0 },
    }),
  );

  let leaseCount = 0;
  let leaseAcquires = 0;
  let leaseReleases = 0;
  let auditCallsS2 = 0;
  const mockWorker = {
    acquirePhoneticWorkerLease: () => { leaseAcquires += 1; leaseCount += 1; return leaseCount; },
    releasePhoneticWorkerLease: () => { leaseReleases += 1; leaseCount = Math.max(0, leaseCount - 1); return leaseCount; },
    warmupPhoneticWorkerAsync: async () => ({ ok: true }),
    shutdownPhoneticWorker: () => {},
    auditFlowClipDialogueAsync: async ({ expectedCopy }) => {
      if (expectedCopy.includes('rápido')) {
        return { dialogue: 'verified', gateTier: 'wav2vec2', minWordScore: 0.62, minWindow3Score: 0.74, coverageRatio: 1, omittedWords: [], repeatedSpans: [], tailTruncated: false };
      }
      auditCallsS2 += 1;
      if (auditCallsS2 === 1) {
        return {
          dialogue: 'stutter_detected',
          gateTier: 'hybrid_whisper',
          minWordScore: 0.12,
          minWindow3Score: 0.35,
          coverageRatio: 1,
          omittedWords: [],
          repeatedSpans: [{ startWordIndex: 2, endWordIndex: 5, text: 'el mismo sentido' }],
          tailTruncated: false,
          whisperTranscript: 'Pero el mismo sentido, el mismo sentido común falta.',
        };
      }
      return { dialogue: 'verified', gateTier: 'wav2vec2', minWordScore: 0.68, minWindow3Score: 0.76, coverageRatio: 1, omittedWords: [], repeatedSpans: [], tailTruncated: false };
    },
  };

  const res = await flowMod.runProjectFlow(projectId, {
    visualFallback: false,
    verifyDialogue: true,
    overrides: {
      core: isolatedCore,
      cfg: customCfg,
      runtimeRoot,
      phoneticWorker: mockWorker,
      sleepFn: async () => {},
      launchBrowser: (opts) => cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint }),
    },
  });

  assert.equal(res.ok, true, JSON.stringify(res.pendingScenes));
  assert.equal(leaseAcquires, 1, 'Phonetic worker lease must be acquired once');
  assert.equal(leaseReleases, 1, 'Phonetic worker lease must be released in finally');
  assert.equal(leaseCount, 0);

  // Verify decoupled flowSpec.durationSec was sent to the Flow slider (9s for S1, 8s for S2, 8s for S2 retry) instead of 6.75s
  const subDurs = mock.state.submissions.map((s) => s.durationSec);
  assert.deepEqual(subDurs, [9, 8, 8], `Expected decoupled Flow durations [9, 8, 8], got ${JSON.stringify(subDurs)}`);

  // Verify S2 retry prompt preserved blueprint.uniones continuity AND used positive stutter_or_repetition hint
  const s2Subs = mock.state.submissions.filter((s) => s.prompt.includes('[Escena 02/02]'));
  assert.equal(s2Subs.length, 2);
  assert.match(s2Subs[1].prompt, /one smooth continuous pass/i);
  assert.match(s2Subs[1].prompt, /Keep direct eye contact across beat/);

  // Verify registerFlow compared 8.5s MP4 against expectedDurationSec 9/8 -> NO false durationMismatch!
  const byScene = new Map(res.completedScenes.map((c) => [c.scene, c]));
  assert.equal(byScene.get(1).durationMismatch, undefined);
  assert.equal(byScene.get(2).durationMismatch, undefined);
  assert.equal(byScene.get(2).attempt, 2);
  assert.equal(byScene.get(2).dialogue, 'verified');
});

test('Flow mantiene el intervalo entre envíos y oleadas sin sumar esperas redundantes', async (t) => {
  // Multi-wave run (5 scenes -> Wave 1 of 4 videos + Wave 2 of 1 video)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-varied-pacing-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const runtimeRoot = path.join(tmp, 'runtime-flow');
  fs.mkdirSync(studioData, { recursive: true });

  const mp4Templates = ['navy', 'darkgreen', 'maroon', 'purple', 'teal'].map((c, idx) =>
    makeValidMp4(path.join(tmp, `vp-${idx + 1}.mp4`), { color: c, durationSec: 8.5 }),
  );
  const mock = await startMockFlowCdpServer({
    liveMode: true,
    historicalTileCount: 0,
    mp4Templates,
  });
  t.after(() => mock.close());

  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    exportsRoot: path.join(projectsRoot, 'exports'),
    studioData,
    flowRuntimeRoot: runtimeRoot,
  };
  const isolatedCore = loadIsolatedCore(customCfg);

  const projectId = 'proj_varied_pauses';
  const masterWav = 'tts_voz_ciro_1x_fiel_vp.wav';
  const bpFile = 'blueprint_voz_ciro_flow_vp.json';
  const scenes = [1, 2, 3, 4, 5].map((n) => ({
    escena: n,
    nombre_escena: `Bloque ${n}`,
    duracion_seg: 7.0,
    frame_count_24fps: 168,
    flow_duracion_seg: 9,
    needsFlow: true,
    copy: `Escena ${n} con pausa variada entre envios.`,
  }));
  const blueprint = { titulo: 'Varied Pauses Test', duracion_total_seg: 35, total_escenas: 5, uniones: [], escenas: scenes };
  const scriptText = scenes.map((s) => s.copy).join(' ');
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, 'auto'])).digest('hex');
  fs.writeFileSync(path.join(studioData, masterWav), Buffer.from('RIFF0000WAVE'));
  fs.writeFileSync(path.join(studioData, bpFile), JSON.stringify(blueprint, null, 2));
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'Varied Pauses Test',
        scriptText,
        voiceId: 'auto',
        masterWavFileName: masterWav,
        jsonFileName: bpFile,
        calibration: { status: 'ready', fingerprint: fp, revision: 'rev_vp', readyAt: new Date().toISOString() },
      },
    ], null, 2),
  );
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.writeFileSync(
    path.join(runtimeRoot, 'state.json'),
    JSON.stringify({
      schemaVersion: 'fabrica-flow-state-1',
      account: { expectedEmail: 'demo1@example.com', verifiedEmail: 'demo1@example.com', sessionStatus: 'ready', characterCiroVerified: true },
      workspaces: { byProduction: {}, activeSlots: {}, characterProjectUrl: 'https://flow.google.com/project/test-03' },
      pacing: { cooldown: null, consecutiveRateLimits: 0 },
    }),
  );

  let clock = Date.now();
  const sleptMs = [];
  const res = await flowMod.runProjectFlow(projectId, {
    visualFallback: false,
    verifyDialogue: false,
    maxConcurrent: 4,
    overrides: {
      core: isolatedCore,
      cfg: customCfg,
      runtimeRoot,
      nowFn: () => clock,
      sleepFn: async (ms) => {
        clock += ms;
        sleptMs.push(ms);
      },
      launchBrowser: (opts) => cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: mock.wsEndpoint }),
    },
  });

  assert.equal(res.ok, true, JSON.stringify(res.pendingScenes));
  assert.equal(res.timing.interSubmitPausesMs.length, 3, 'Wave 1 (4 videos) must have 3 inter-submit pauses');
  assert.equal(res.timing.interWavePausesMs.length, 1, '2 waves must have 1 inter-wave pause');
  for (const ms of [...res.timing.interSubmitPausesMs, ...res.timing.interWavePausesMs]) {
    assert.ok(ms > 0 && ms <= policyMod.SUBMIT_INTERVAL_MS);
    assert.ok(sleptMs.includes(ms), `Expected sleepFn to be invoked with ${ms}ms`);
  }
  assert.ok(Date.parse(stateMod.readFlowState({ runtimeRoot }).pacing.lastStartedAt));
});

test('Lip-sync dialogue retry gate ignores minor 1-2 word slips while catching >=3 word gaps, tail cutoffs, and stutters', () => {
  const { execFileSync } = require('node:child_process');

  // 1. Minor 1-word brand/pronunciation slip (Flow audio is muted & replaced by cloned Ciro voice) -> NO retry
  assert.equal(
    flowMod.needsDialogueRetry({
      dialogue: 'omissions_detected',
      gateTier: 'hybrid_whisper',
      coverageRatio: 0.968,
      wordCountRatio: 1.0,
      omittedWords: ['chatgpt'],
      omittedCount: 1,
      tailTruncated: false,
      repeatedSpans: [],
    }),
    false,
  );

  // 2. Real structural omissions (>= 3 words or < 88% coverage), tail cutoff, or stutter -> RETRY
  assert.equal(
    flowMod.needsDialogueRetry({
      dialogue: 'omissions_detected',
      gateTier: 'hybrid_whisper',
      coverageRatio: 0.719,
      wordCountRatio: 0.719,
      omittedWords: ['para', 'procesar', 'informacion'],
      omittedCount: 3,
      tailTruncated: false,
      repeatedSpans: [],
    }),
    true,
  );
  assert.equal(
    flowMod.needsDialogueRetry({
      dialogue: 'omissions_detected',
      coverageRatio: 0.93,
      omittedWords: ['final', 'cortado'],
      omittedCount: 2,
      tailTruncated: true,
      repeatedSpans: [],
    }),
    true,
  );
  assert.equal(
    flowMod.needsDialogueRetry({
      dialogue: 'stutter_detected',
      coverageRatio: 1.0,
      omittedWords: [],
      omittedCount: 0,
      tailTruncated: false,
      repeatedSpans: [{ text: 'el mismo sentido' }],
    }),
    true,
  );

  // 3. phonetic_worker.py brand tolerance accepts "Chad Jepid" -> "chatgpt"
  const pyOut = execFileSync(
    'python3',
    [
      '-c',
      `import sys; sys.path.insert(0, ${JSON.stringify(path.join(__dirname, '..', 'apps/studio/lib'))}); import phonetic_worker as pw; assert pw._is_brand_phonetic_segment(['chatgpt'], ['chad', 'jepid']) is True; assert pw._is_brand_phonetic_segment(['chatgpt'], ['chat', 'gpt']) is True; print('OK')`,
    ],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(pyOut, 'OK');
});

test('runProjectFlow accepts Scene 1 hookCameraPreset via resolveFlowVisualBlockEn without failing requiredSubstrings and keeps Scene 2 classic', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-hook-preset-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const templateMp4 = makeValidMp4(path.join(tmp, 'template.mp4'));
  const mock = await startMockFlowCdpServer({
    liveMode: true,
    creditCost: 0,
    creditBalance: 500,
    availableDurations: [4, 5, 6, 7, 8],
    mp4TemplatePath: templateMp4,
  });
  t.after(() => mock.close());

  const runtimeRoot = path.join(tmp, 'runtime');
  const dlDir = path.join(tmp, '02-flow');
  fs.mkdirSync(dlDir, { recursive: true });
  const realCore = require('../packages/core/projects.cjs');
  const p1 = realCore.buildFlowPromptScaffoldEn(
    { escena: 1, duracion_seg: 5, copy: 'Esto nadie te lo cuenta.', hookCameraPreset: 'lean-in' },
    null,
    0,
    2,
  );
  const p2 = realCore.buildFlowPromptScaffoldEn(
    { escena: 2, duracion_seg: 6, copy: 'Cierre directo a cámara.' },
    null,
    1,
    2,
  );

  const registered = [];
  const hookCore = {
    FLOW_FIXED_VISUAL_BLOCK_EN: realCore.FLOW_FIXED_VISUAL_BLOCK_EN,
    FLOW_HOOK_VISUAL_PRESETS_EN: realCore.FLOW_HOOK_VISUAL_PRESETS_EN,
    resolveFlowVisualBlockEn: realCore.resolveFlowVisualBlockEn,
    buildFlowPromptScaffoldEn: realCore.buildFlowPromptScaffoldEn,
    formatFlowSpokenDialogue: realCore.formatFlowSpokenDialogue,
    context: () => ({ id: 'proj_hook_preset', root: tmp }),
    voiceStatus: () => 'ready',
    prepareFlow: () => ({
      projectId: 'proj_hook_preset',
      name: 'Hook Preset Test',
      revision: 'rev-hook',
      downloadDirectory: dlDir,
      totalBlueprintScenes: 2,
      scenes: [
        {
          scene: 1,
          duration: 5,
          flowDurationSec: 6,
          sceneTitle: 'Hook',
          copy: 'Esto nadie te lo cuenta.',
          hookCameraPreset: 'lean-in',
          promptScaffoldEn: p1,
          emotion: 'normal',
          flowSpec: { model: 'Omni 1.2 Flash', durationSec: 6, characterMention: '@personaje_ciro', characterName: 'Personaje_Ciro' },
          status: 'pending',
        },
        {
          scene: 2,
          duration: 6,
          flowDurationSec: 7,
          sceneTitle: 'Cierre',
          copy: 'Cierre directo a cámara.',
          promptScaffoldEn: p2,
          emotion: 'normal',
          flowSpec: { model: 'Omni 1.2 Flash', durationSec: 7, characterMention: '@personaje_ciro', characterName: 'Personaje_Ciro' },
          status: 'pending',
        },
      ],
    }),
    registerFlow: (_id, sceneNum, file) => {
      registered.push({ sceneNum, file });
      return { ok: true, scene: sceneNum, file };
    },
    resolveFile: (p) => p,
    status: () => ({ flow: { status: 'ready', message: '2/2', scenes: [] } }),
  };

  const dryRes = await flowMod.runProjectFlow('proj_hook_preset', {
    visualFallback: false,
    dryRun: true,
    overrides: { core: hookCore, runtimeRoot },
  });
  assert.equal(dryRes.ok, true);
  assert.equal(dryRes.targetScenes[0].hookCameraPreset, 'lean-in');
  assert.equal(dryRes.targetScenes[1].hookCameraPreset, undefined);

  const res = await flowMod.runProjectFlow('proj_hook_preset', {
    visualFallback: false,
    verifyDialogue: false,
    overrides: {
      core: hookCore,
      runtimeRoot,
      wsEndpoint: mock.wsEndpoint,
      sleepFn: async () => {},
    },
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(mock.state.submissions.length, 2);
  assert.ok(mock.state.submissions[0].prompt.includes(realCore.FLOW_HOOK_VISUAL_PRESETS_EN['lean-in']));
  assert.ok(mock.state.submissions[1].prompt.includes(realCore.FLOW_FIXED_VISUAL_BLOCK_EN));
  assert.equal(registered.length, 2);
});

test('Live Google Flow .batch-container DOM extracts asb tileId, scopedPrompt, matches scenes 1-to-1 ignoring prior episodes with same [Scene XX of YY] tag, and rejects duplicates as ambiguous', () => {
  const { matchRecoveryCard, matchesSceneDialogue, promptDigest, summarizeGrid } = require('../packages/core/flow/recovery.cjs');
  const realCore = require('../packages/core/projects.cjs');

  const scenes = [
    {
      scene: 1,
      copy: 'Giras el celular y las cajas se ven a saltos. ¿Por qué pasa hasta con trípode? Mira por qué pasa y cómo lo puedes comprobar con dos tomas del mismo estante.',
      flowSpec: { characterMention: '@personaje_ciro' },
    },
    {
      scene: 3,
      copy: 'Por eso parece que la caja salta, aunque el giro haya sido parejo. Ahora mira qué pasa si le das unos segundos más al mismo giro.',
      flowSpec: { characterMention: '@personaje_ciro' },
    },
    {
      scene: 5,
      copy: 'ya sabes qué hacer para mostrar todo el estante: dale más tiempo al giro. ¿Qué estante de tu tienda grabarías primero con un giro más lento?',
      flowSpec: { characterMention: '@personaje_ciro' },
    },
  ];

  // Mirrors live Google Flow .batch-container cards (no data-tile-id, no data-prompt, no ISO createdAt, /asb/ thumbnail IDs)
  const liveTiles = [
    {
      domIndex: 0,
      tileId: 'asb:ANqvLOallcVhmY6hOF8hkErVlijgPPktmK1RvRDHyIXsOnxYR9lVB9HzYoXvumJ-',
      dataPrompt: null,
      createdAt: null,
      scopedPrompt: 'download undo delete Personaje_Ciro looks directly into the camera and speaks these exact words verbatim in natural Latin American Spanish: "ya sabes qué hacer para mostrar todo el estante: dale más tiempo al giro. ¿Qué estante de tu tienda grabarías primero con un giro más lento?" Delivery: Warm. [Scene 05 of 05] Fecha de creación: 3 dic. 2026',
      hasReadyVideo: true,
      hasSpinner: false,
    },
    {
      domIndex: 1,
      tileId: 'asb:ANqvLOYJCsUPp4E2IOc7_SWkRyqNSFFVRWhdY-OmtDHUJ8g9QQ5-zS-csxzwAmPl',
      dataPrompt: null,
      createdAt: null,
      // Truncated UI variant (trailing ellipsis)
      scopedPrompt: 'download undo delete Personaje_Ciro looks directly into the camera and speaks these exact words verbatim in natural Latin American Spanish: "Por eso parece que la caja salta, aunque el giro haya sido parejo. Ahora mira qué pasa si le das unos segundos más al mismo..." [Scene 03 of 05]',
      hasReadyVideo: true,
      hasSpinner: false,
    },
    {
      domIndex: 2,
      tileId: 'asb:ANqvLObfc0xve8W7_emLUl9JppANksLMfE2MzOXs7rOHppRQ_89_efs4SxpVo491',
      dataPrompt: null,
      createdAt: null,
      scopedPrompt: 'download undo delete Personaje_Ciro looks directly into the camera and speaks these exact words verbatim right away in natural Latin American Spanish: "Giras el celular y las cajas se ven a saltos. ¿Por qué pasa hasta con trípode? Mira por qué pasa y cómo lo puedes comprobar con dos tomas del mismo estante." [Scene 01 of 05]',
      hasReadyVideo: true,
      hasSpinner: false,
    },
    // Distractors from a prior episode in the same Flow project carrying identical [Scene 01/03/05 of 05] tags
    {
      domIndex: 3,
      tileId: 'asb:ANqvLObvswEMzgQQPG3-6U8w6E0GxUMV_qpIj7xCYTLtpGL2w82_FCPtDy4ABbZz',
      dataPrompt: null,
      createdAt: null,
      scopedPrompt: 'download Personaje_Ciro speaks: "Eso ayuda a que los próximos correos lleguen a tu bandeja." [Scene 05 of 05] Fecha de creación: 2 dic. 2026',
      hasReadyVideo: true,
      hasSpinner: false,
    },
    {
      domIndex: 4,
      tileId: 'asb:ANqvLOYaX3nSJetZVP0x1T7Gq5Dv0K-4yB-6Y9QRggXPx-Qq_3PdD6b2uBaKe0BD',
      dataPrompt: null,
      createdAt: null,
      scopedPrompt: 'download Personaje_Ciro speaks: "Tu cliente te escribe. Su correo acaba en no deseados." [Scene 01 of 05] Fecha de creación: 2 dic. 2026',
      hasReadyVideo: true,
      hasSpinner: false,
    },
  ];

  const summary = summarizeGrid({ tiles: liveTiles });
  assert.equal(summary.length, 5);
  assert.ok(summary.every((card) => card.tileId?.startsWith('asb:') && Boolean(card.promptSha256)));

  const expectedDomIndex = { 1: 2, 3: 1, 5: 0 };
  for (const sc of scenes) {
    const row = {
      tileId: null,
      promptSha256: promptDigest(sc.copy),
      baselineTileIds: [],
      reservedAt: '2026-12-03T19:01:00.000Z',
    };
    const matched = matchRecoveryCard(sc, row, liveTiles, true, realCore);
    assert.equal(matched.ambiguous, false, `Scene ${sc.scene} should not be ambiguous`);
    assert.equal(matched.tile?.domIndex, expectedDomIndex[sc.scene], `Scene ${sc.scene} must match exact card`);
  }

  // Prior episode tile with same [Scene 01 of 05] tag must never match Scene 1 dialogue
  assert.equal(matchesSceneDialogue(liveTiles[4].scopedPrompt, scenes[0], realCore), false);

  // Two ready cards with identical dialogue must fail closed as ambiguous
  const dupTiles = [...liveTiles, { ...liveTiles[0], domIndex: 5, tileId: 'asb:DUP1234567890123456' }];
  const amb = matchRecoveryCard(scenes[2], { tileId: null, promptSha256: promptDigest(scenes[2].copy), baselineTileIds: [], reservedAt: '2026-12-03T19:01:00.000Z' }, dupTiles, true, realCore);
  assert.equal(amb.tile, null);
  assert.equal(amb.ambiguous, true);
});

test('waitForFlowProjectHydrated sets narrow viewport and waits for async Flow SPA grid hydration', async () => {
  const { waitForFlowProjectHydrated } = require('../packages/core/flow/page-driver.cjs');
  const viewports = [];
  let evalCount = 0;
  const fakePage = {
    _sleepFn: async () => {},
    async setNarrowViewport(w, h) {
      viewports.push([w, h]);
    },
    async evaluate() {
      evalCount += 1;
      // 1st call: SPA blank; 2nd call: composer ready; 3rd call: grid empty; 4th call: grid hydrated
      return evalCount === 2 || evalCount >= 4;
    },
  };
  await waitForFlowProjectHydrated(fakePage, { timeoutMs: 2000, gridWaitMs: 2000 });
  assert.deepEqual(viewports, [[800, 1000]]);
  assert.equal(evalCount, 4);
});

test('2-phase Flow recovery (Gate 2A via redo + chip stripping): disambiguates Attempt 2 from truncated Attempt 1 card without data-prompt or ISO createdAt', async (t) => {
  const copy =
    'Giras el celular rápido y las cajas parecen saltar en pantalla aunque uses trípode profesional en tu tienda.';
  const fixture = await makeVisualFlowFixture(t, [copy], {
    batchContainerMode: true,
    dropAfterFirstSubmit: true,
  });

  // Crash right after Attempt 1 submit; inject /asb/ videoSrc so tiles expose live `asb:` tileId without data-tile-id
  await assert.rejects(fixture.run(), { code: 'FLOW_BROWSER_CLOSED' });

  // Simulate Attempt 1 having been burned-subtitles earlier and Attempt 2 now pending recovery,
  // while BOTH Attempt 1's old card (off initial viewport!) and Attempt 2's reinforced card sit in `.batch-container`
  // with identical truncated scopedPrompt prefixes and NO ISO createdAt!
  const attempt1Body = `[Scene 1 of 1] "${copy}"`;
  const attempt2Body = `[Scene 1 of 1] "${copy}"\n${flowMod.FLOW_ANTI_SUBTITLES_REINFORCEMENT_EN}`;
  const { promptDigest } = require('../packages/core/flow/recovery.cjs');

  fixture.mock.state.tiles = [
    {
      id: 'asb:ATTEMPT2_REINFORCED_CARD_ID_1234567890',
      polls: 5,
      mode: 'ready',
      videoSrc: 'https://flow.google.com/asb/ATTEMPT2_REINFORCED_CARD_ID_1234567890',
      prompt: attempt2Body,
      scopedPrompt: `download redo Personaje_Ciro looks directly and speaks: "${copy.slice(0, 64)}..." Fecha de creación: 3 dic. 2026`,
    },
    {
      id: 'asb:ATTEMPT1_STALE_CARD_ID_09876543210000',
      polls: 5,
      mode: 'ready',
      videoSrc: 'https://flow.google.com/asb/ATTEMPT1_STALE_CARD_ID_09876543210000',
      prompt: attempt1Body,
      scopedPrompt: `download redo Personaje_Ciro looks directly and speaks: "${copy.slice(0, 64)}..." Fecha de creación: 3 dic. 2026`,
    },
    {
      id: 'char-ciro-tile',
      polls: 99,
      mode: 'character',
      videoSrc: '',
      prompt: '',
    },
  ];
  // A pre-existing draft is never ours to erase, even when a card requires redo.
  fixture.mock.state.promptValue = 'DIRTY LEFTOVER COMPOSER TEXT BEFORE REDO';
  fixture.mock.state.boundCharacterChip = 'Personaje_Ciro';

  fixture.attempts.set(1, {
    count: 2,
    outcome: 'uncertain',
    submissions: [
      {
        attempt: 1,
        phase: 'validated',
        outcome: 'settled',
        disposition: 'burned_subtitles',
        projectUrl: 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1',
        promptSha256: promptDigest(attempt1Body),
        baselineTileIds: [],
        reservedAt: '2026-12-03T18:00:00.000Z',
        durationSec: 7,
      },
      {
        attempt: 2,
        phase: 'reserved',
        observed: {},
        projectUrl: 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1',
        promptSha256: promptDigest(attempt2Body),
        // Even with empty baselineTileIds (simulating Attempt 1 scrolled off-screen), Gate 2A promptSha256 rejects Attempt 1!
        baselineTileIds: [],
        reservedAt: '2026-12-03T18:05:00.000Z',
        durationSec: 7,
      },
    ],
  });

  const blocked = await fixture.run({ collectOnly: true });
  assert.equal(blocked.pendingScenes[0].code, 'FLOW_COMPOSER_OCCUPIED');
  assert.equal(fixture.mock.state.promptValue, 'DIRTY LEFTOVER COMPOSER TEXT BEFORE REDO');
  assert.equal(fixture.mock.state.boundCharacterChip, 'Personaje_Ciro');
  assert.equal(fixture.mock.state.submissions.length, 1, 'solo queda el envío inicial');
  fixture.mock.state.promptValue = '';
  fixture.mock.state.boundCharacterChip = null;
  const recovered = await fixture.run({ collectOnly: true });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.completedScenes.length, 1);
  assert.equal(recovered.completedScenes[0].recoveredFromFlow, true);
  assert.equal(recovered.completedScenes[0].attempt, 2);
  // Composer must also be left completely clean after Gate 2A redo inspection
  assert.equal(fixture.mock.state.promptValue, '');
  assert.equal(fixture.mock.state.boundCharacterChip, null);
});

test('2-phase Flow recovery (Gates 2B & 2D): enforces duration tolerance and phonetic/Whisper gate on both DOM-recovered and Save-First clips', async (t) => {
  // 1. Gate 2B: Duration mismatch on recovered card (0.25s template vs 7s requested) fails closed when verifyDuration=true
  const durFixture = await makeVisualFlowFixture(
    t,
    ['Esta toma recuperada dura mucho menos de los siete segundos solicitados.'],
    { showCardPrompt: true, dropAfterFirstSubmit: true },
  );
  await assert.rejects(durFixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  const durRes = await durFixture.run({ collectOnly: true }, { verifyDuration: true });
  assert.equal(durRes.ok, false);
  assert.equal(durRes.registered?.size ?? durFixture.registered.size, 0);
  assert.equal(durRes.pendingScenes[0].code, 'FLOW_DURATION_MISMATCH');

  // 2. Gate 2D (DOM recovery): recovered card whose audio fails phonetic/Whisper gate is NEVER registered as ready
  const dlgFixture = await makeVisualFlowFixture(
    t,
    ['Esta oración completa tiene una segunda mitad que fue truncada en la toma vieja.'],
    { showCardPrompt: true, dropAfterFirstSubmit: true },
  );
  await assert.rejects(dlgFixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  const dlgCollectRes = await dlgFixture.run(
    { collectOnly: true },
    {
      auditFlowClipDialogue: async () => ({
        dialogue: 'omissions_detected',
        coverageRatio: 0.58,
        tailTruncated: true,
        omittedWords: ['segunda', 'mitad', 'truncada'],
      }),
    },
  );
  assert.equal(dlgCollectRes.ok, false);
  assert.equal(dlgFixture.registered.size, 0, 'Must never register a recovered clip that failed phonetic verification');
  assert.equal(dlgCollectRes.pendingScenes[0].code, 'FLOW_DIALOGUE_UNVERIFIED');

  // 3. Gate 2D (Save-First disk recovery): an unregistered clip saved before OCR/dialogue finish cannot bypass dialogue verification on resume
  const saveFirstFixture = await makeVisualFlowFixture(t, [
    'Toma guardada en disco antes de completar las compuertas multimodales.',
  ]);
  const first = await saveFirstFixture.run({}, { auditFlowClipSubtitles: async () => null });
  assert.equal(first.pendingScenes[0].code, 'FLOW_OCR_UNAVAILABLE');
  assert.equal(saveFirstFixture.registered.size, 0);

  const second = await saveFirstFixture.run(
    { collectOnly: true },
    {
      auditFlowClipDialogue: async () => ({
        dialogue: 'no_speech',
        coverageRatio: 0,
        tailTruncated: false,
        omittedWords: ['Toma', 'guardada'],
      }),
    },
  );
  assert.equal(second.ok, false);
  assert.equal(saveFirstFixture.registered.size, 0, 'Save-First resume must reject clip failing dialogue gate');
  assert.equal(second.pendingScenes[0].code, 'FLOW_DIALOGUE_UNVERIFIED');
});

test('Live Flow card without tileId/videoSrc never triggers premature ready/download, recovers in-session after FLOW_DOWNLOAD_FAILED, and --scene respects visualFallback+montageReady', async (t) => {
  // 1. page-driver listVideoTilesSnapshot: Live Flow card with only play_arrow (no tileId, no videoSrc, no imgSrc, no data-state="ready") must NOT report hasReadyVideo=true
  const { listVideoTilesSnapshot } = require('../packages/core/flow/page-driver.cjs');
  const buildFakeLiveSnapshotPage = ({ imgSrc = '', videoSrc = '' }) => ({
    async evaluate(fn, arg) {
      const makeTile = () => ({
        getAttribute: () => null,
        setAttribute: () => assert.fail('No se deben marcar las tarjetas'),
        closest: () => null,
        parentElement: null,
        innerText: 'Personaje_Ciro looks directly into the camera',
        querySelector: (sel) => {
          if (sel === 'video') return videoSrc ? { currentSrc: videoSrc, getAttribute: () => videoSrc, querySelector: () => null } : null;
          if (sel === 'img') return imgSrc ? { currentSrc: imgSrc, getAttribute: () => imgSrc } : null;
          return null;
        },
        querySelectorAll: (sel) => (sel === arg.iconSel ? [{ textContent: 'play_arrow' }] : []),
      });
      const prevDoc = global.document;
      const prevWin = global.window;
      global.window = Object.freeze({ location: { href: 'https://flow.google.com/project/test-project-19' } });
      global.document = {
        body: { innerText: '' },
        querySelector: (sel) => (sel.includes('flow-prompt-box') ? {} : null),
        querySelectorAll: (sel) => (sel === arg.tileSel ? [makeTile()] : []),
      };
      try {
        return fn(arg);
      } finally {
        global.document = prevDoc;
        global.window = prevWin;
      }
    },
  });
  const unhydratedSnap = await listVideoTilesSnapshot(buildFakeLiveSnapshotPage({ imgSrc: '', videoSrc: '' }));
  assert.equal(unhydratedSnap.isLiveFlow, true);
  assert.equal(unhydratedSnap.tiles.length, 1);
  assert.equal(unhydratedSnap.tiles[0].tileId, null);
  assert.equal(unhydratedSnap.tiles[0].hasReadyVideo, false, 'Unhydrated Live Flow card with only play_arrow must not report ready');

  const hydratedSnap = await listVideoTilesSnapshot(
    buildFakeLiveSnapshotPage({ imgSrc: 'https://flow.google.com/asb/ANqvLOHydratedLiveCard1234567890' }),
  );
  assert.equal(hydratedSnap.tiles[0].tileId, 'asb:ANqvLOHydratedLiveCard1234567890');
  assert.equal(hydratedSnap.tiles[0].hasReadyVideo, true, 'Hydrated Live Flow card with /asb/ thumbnail must report ready');

  // 2. In-session recovery after transient FLOW_DOWNLOAD_FAILED succeeds in 1 browser launch without spending a 2nd credit
  const copy = 'El chat con IA de Air Canada prometió un descuento que no existía.';
  const todayIso = new Date().toISOString().slice(0, 10);
  const dlFixture = await makeVisualFlowFixture(t, [copy], {
    batchContainerMode: true,
    showCardPrompt: false,
  });
  let injectedDownloadFailures = 0;
  let dlLaunches = 0;
  const dlRes = await dlFixture.run(
    {},
    {
      launchBrowser: async (opts) => {
        dlLaunches += 1;
        const browser = await cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: dlFixture.mock.wsEndpoint });
        const origAttach = browser.attachPage.bind(browser);
        browser.attachPage = async (...a) => {
          const page = await origAttach(...a);
          const origAwaitDownload = page.awaitDownload.bind(page);
          page.awaitDownload = async (triggerFn, dir, dlOpts) => {
            // Fail the initial 3 download tries inside downloadTopVideoTileMp4 (triggering FLOW_DOWNLOAD_FAILED),
            // then hydrate the Live Flow card with its real /asb/ tileId so in-session recovery collects it!
            if (injectedDownloadFailures < 3) {
              injectedDownloadFailures += 1;
              if (injectedDownloadFailures === 3 && dlFixture.mock.state.tiles[0]) {
                dlFixture.mock.state.tiles[0].videoSrc = 'https://flow.google.com/asb/IN_SESSION_HYDRATED_ID_1234567890';
                dlFixture.mock.state.tiles[0].dateLabel = todayIso;
              }
              throw Object.assign(new Error('Simulated transient Flow card re-render timeout'), { code: 'FLOW_DOWNLOAD_FAILED' });
            }
            return origAwaitDownload(triggerFn, dir, dlOpts);
          };
          const origEval = page.evaluate.bind(page);
          page.evaluate = async (fn, ...rest) => {
            if (injectedDownloadFailures > 0 && injectedDownloadFailures <= 3 && typeof fn === 'function' && fn.toString().includes('fetch(')) {
              return null;
            }
            return origEval(fn, ...rest);
          };
          return page;
        };
        return browser;
      },
    },
  );
  assert.equal(dlRes.ok, true, JSON.stringify(dlRes));
  assert.equal(dlRes.completedScenes.length, 1);
  assert.equal(dlRes.pendingScenes.length, 0);
  assert.equal(dlFixture.registered.size, 1, 'In-session recovery must register clip directly (not candidate)');
  assert.equal(dlFixture.mock.state.submissions.length, 1, 'In-session recovery must spend 0 extra Flow credits');
  assert.equal(dlLaunches, 1, 'In-session recovery must reuse the same open browser session');
  assert.equal(injectedDownloadFailures, 3);

  // 3. --scene N respects accepted visualFallback when montageReady=true (must NOT recover or relaunch Chrome)
  const fallbackGuardFixture = await makeVisualFlowFixture(t, ['Escena aceptada como visual fallback.'], {
    showCardPrompt: true,
  });
  fallbackGuardFixture.accepted.set(1, { scene: 1, code: 'FLOW_TILE_REJECTED', reason: 'Cobertura visual aceptada' });
  fallbackGuardFixture.attempts.set(1, {
    count: 1,
    outcome: 'uncertain',
    submissions: [{
      attempt: 1,
      phase: 'submitted',
      observed: { submitted: new Date().toISOString() },
      projectUrl: 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1',
      promptSha256: 'abc123',
      baselineTileIds: [],
      reservedAt: new Date().toISOString(),
      durationSec: 7,
    }],
  });
  fallbackGuardFixture.sealMontage();
  const guardedRes = await fallbackGuardFixture.run({ scene: 1 });
  assert.equal(guardedRes.skippedAll, true, 'Accepted visualFallback with montageReady must skip even under --scene 1');
  assert.equal(fallbackGuardFixture.browserLaunches(), 0);

  // 4. --scene 1 DOES recover an unvalidated attempt 2 even when attempt 1 left scene.status === 'ready'
  const sceneReplaceFixture = await makeVisualFlowFixture(t, [copy], {
    batchContainerMode: true,
    dropAfterFirstSubmit: true,
  });
  await assert.rejects(sceneReplaceFixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  // Simulate attempt 1 already registered (status='ready') while attempt 2 sits ready in Flow after FLOW_DOWNLOAD_FAILED
  const { promptDigest } = require('../packages/core/flow/recovery.cjs');
  const attempt2Body = `[Scene 1 of 1] ${copy}`;
  sceneReplaceFixture.registered.set(1, { scene: 1, file: '/tmp/old-attempt1.mp4', status: 'ready', attempt: 1 });
  sceneReplaceFixture.mock.state.tiles = [
    {
      id: 'asb:SCENE1_ATTEMPT2_RECOVERY_ID_9876543210',
      polls: 5,
      mode: 'ready',
      videoSrc: 'https://flow.google.com/asb/SCENE1_ATTEMPT2_RECOVERY_ID_9876543210',
      prompt: attempt2Body,
      scopedPrompt: `download redo Personaje_Ciro ${attempt2Body} Fecha de creación: 6 dic. 2026`,
    },
    { id: 'char-ciro-tile', polls: 99, mode: 'character', videoSrc: '', prompt: '' },
  ];
  sceneReplaceFixture.attempts.set(1, {
    count: 2,
    outcome: 'settled',
    code: 'FLOW_DOWNLOAD_FAILED',
    reason: 'Se agotaron los intentos de descarga de la tarjeta de Flow.',
    submissions: [
      { attempt: 1, phase: 'validated', outcome: 'settled', tileId: 'asb:OLD_ATTEMPT1_ID_1111111111', projectUrl: 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1', promptSha256: 'old', baselineTileIds: [], reservedAt: '2026-12-06T20:00:00.000Z', durationSec: 7 },
      { attempt: 2, phase: 'ready', observed: { submitted: '2026-12-06T21:36:17.941Z' }, projectUrl: 'https://flow.google.com/fx/es/tools/flow/project/mock-proj-1', promptSha256: promptDigest(attempt2Body), baselineTileIds: ['asb:OLD_ATTEMPT1_ID_1111111111'], reservedAt: '2026-12-06T21:36:17.927Z', durationSec: 7 },
    ],
  });
  const recoveredScene1 = await sceneReplaceFixture.run({ scene: 1 });
  assert.equal(recoveredScene1.ok, true, JSON.stringify(recoveredScene1));
  assert.equal(recoveredScene1.completedScenes.length + (recoveredScene1.candidateScenes?.length || 0), 1);
});

test('V01: Gate 2D preVerifiedRecoveryAudit is preserved intact in visualFallback recovery when subtitle OCR runs (both direct and candidate modes)', async (t) => {
  // 1. Direct recovery (montage not yet sealed): updateFlowSceneDialogueValidation, completedScenes, and dialogueAudit preserve Gate 2D phonetic result
  const dialogueUpdates = [];
  let dialogueAuditCalls = 0;
  let ocrCalls = 0;
  const baseCoreCheck = await makeVisualFlowFixture(
    t,
    ['Segunda verificación directa con actualización en manifest.'],
    {
      onAttemptPhase(state, phase) {
        if (phase === 'identified' && !state._droppedV01) {
          state._droppedV01 = true;
          state.dropNextCommand = true;
        }
      },
    },
  );
  await assert.rejects(baseCoreCheck.run(), { code: 'FLOW_BROWSER_CLOSED' });

  const customCore = {
    context: () => ({ root: baseCoreCheck.tmp }),
    voiceStatus: () => 'ready',
    montageStatus: () => 'pending',
    probeFlowVideo,
    prepareFlow: (_id, opts) => ({
      scenes: [
        {
          scene: 1,
          copy: 'Segunda verificación directa con actualización en manifest.',
          duration: 7,
          needsFlow: true,
          status: 'pending',
          visualAttempt: baseCoreCheck.attempts.get(1),
          promptScaffoldEn: '@personaje_ciro [Scene 1 of 1] Segunda verificación directa con actualización en manifest.',
        },
      ],
      revision: 'rev1',
      inputHash: 'in_v01',
      flowStorySha256: 'story_v01',
      downloadDirectory: path.join(baseCoreCheck.tmp, 'saved'),
      flowOutcome: 'pending',
      visualFallbackScenes: [],
      ...(opts ? {} : {}),
    }),
    noteFlowVisualAttempt: (_id, { scene, attempt, phase, at, details }) => {
      const item = baseCoreCheck.attempts.get(scene).submissions.at(-1);
      assert.equal(item.attempt, attempt);
      Object.assign(item, details);
      if (phase) {
        item.phase = phase;
        item.observed[phase] = at;
      }
    },
    finishFlowVisualAttempt: (_id, { scene, outcome, code, reason }) => {
      const prev = baseCoreCheck.attempts.get(scene);
      baseCoreCheck.attempts.set(scene, { ...prev, outcome, ...(code ? { code, reason } : {}) });
    },
    registerFlow: (_id, item) => {
      const rec = { ...item, sha256: 'f'.repeat(64), validation: { dialogue: 'not_checked', hasAudio: true } };
      baseCoreCheck.registered.set(item.scene, rec);
      return rec;
    },
    updateFlowSceneDialogueValidation: (_id, payload) => {
      dialogueUpdates.push(payload);
      const prev = baseCoreCheck.registered.get(payload.scene);
      const updated = {
        ...prev,
        validation: {
          ...prev.validation,
          dialogue: payload.dialogue,
          coverageRatio: payload.coverageRatio,
          gateTier: payload.gateTier,
          minWordScore: payload.minWordScore,
          minWindow3Score: payload.minWindow3Score,
          burnedInSubtitles: payload.burnedInSubtitles,
        },
      };
      baseCoreCheck.registered.set(payload.scene, updated);
      return updated;
    },
    status: () => ({ flow: { scenes: [] } }),
  };

  const recoveredDirect = await baseCoreCheck.run(
    {},
    {
      core: customCore,
      auditFlowClipSubtitles: async () => {
        ocrCalls += 1;
        return { ok: true, burnedInSubtitles: false, samples: [] };
      },
      auditFlowClipDialogue: async () => {
        dialogueAuditCalls += 1;
        return {
          dialogue: 'verified',
          gateTier: 'wav2vec2',
          coverageRatio: 0.99,
          minWordScore: 0.74,
          minWindow3Score: 0.83,
          omittedWords: [],
          repeatedSpans: [],
          tailTruncated: false,
        };
      },
    },
  );
  assert.equal(recoveredDirect.ok, true, JSON.stringify(recoveredDirect));
  assert.equal(dialogueAuditCalls, 1, 'Gate 2D must run phonetic audit once without re-running after registerFlow');
  assert.equal(ocrCalls, 1, 'Subtitle OCR must run once in visualFallback');
  assert.equal(recoveredDirect.completedScenes.length, 1);
  assert.equal(recoveredDirect.completedScenes[0].dialogue, 'verified');
  assert.equal(recoveredDirect.completedScenes[0].gateTier, 'wav2vec2');
  assert.equal(recoveredDirect.completedScenes[0].coverageRatio, 0.99);
  assert.equal(recoveredDirect.completedScenes[0].burnedInSubtitles, false);
  assert.equal(dialogueUpdates.length, 1);
  assert.equal(dialogueUpdates[0].dialogue, 'verified');
  assert.equal(dialogueUpdates[0].coverageRatio, 0.99);
  assert.equal(dialogueUpdates[0].burnedInSubtitles, false);
  assert.equal(recoveredDirect.dialogueAudit?.[0]?.ok, true);
  assert.equal(recoveredDirect.dialogueAudit?.[0]?.dialogue, 'verified');

  // 2. Candidate recovery (after montageReady): candidate.validation preserves Gate 2D phonetic result instead of 'not_checked'
  const candFixture = await makeVisualFlowFixture(
    t,
    ['Toma tardía recuperada como candidata tras sellar el montaje.'],
    { showCardPrompt: true, dropAfterFirstSubmit: true },
  );
  await assert.rejects(candFixture.run(), { code: 'FLOW_BROWSER_CLOSED' });
  candFixture.accepted.set(1, { scene: 1, code: 'FLOW_SUBMIT_UNCERTAIN', reason: 'Cobertura visual temporal' });
  candFixture.sealMontage();
  const candRes = await candFixture.run(
    { scene: 1, collectOnly: true },
    {
      auditFlowClipDialogue: async () => ({
        dialogue: 'verified',
        gateTier: 'hybrid_whisper',
        coverageRatio: 0.97,
        minWordScore: 0.65,
        omittedWords: [],
        repeatedSpans: [],
        tailTruncated: false,
      }),
    },
  );
  assert.equal(candRes.ok, true);
  assert.equal(candRes.candidateScenes.length, 1);
  assert.equal(candRes.candidateScenes[0].dialogue, 'verified');
  assert.equal(candRes.candidateScenes[0].gateTier, 'hybrid_whisper');
  assert.equal(candRes.candidateScenes[0].coverageRatio, 0.97);
  const subCandidate = candFixture.attempts.get(1).submissions[0].candidate;
  assert.ok(subCandidate, 'Expected candidate payload on recovered submission');
  assert.equal(subCandidate.validation.dialogue, 'verified');
  assert.equal(subCandidate.validation.burnedInSubtitles, false);
});

test('V02: phonetic failures (no_speech, stutter_detected, rejected omissions) never pass as validated/completed, and prevBest restoration enforces phonetic gate + passes flowScope & preserveMontage', async (t) => {
  // 1. visualFallback mode: no_speech, stutter_detected, and rejected omissions fail closed after 2 attempts (0 registered, never phase=validated, fallbackEligible=true)
  const vfFixture = await makeVisualFlowFixture(t, [
    'Escena uno completamente muda.',
    'Escena dos con tartamudeo repetido.',
    'Escena tres con omisiones graves rechazadas.',
  ]);
  const vfAuditCalls = { 1: 0, 2: 0, 3: 0 };
  const vfRes = await vfFixture.run(
    {},
    {
      auditFlowClipDialogue: async ({ scene }) => {
        vfAuditCalls[scene] += 1;
        if (scene === 1) {
          return { dialogue: 'no_speech', coverageRatio: 0, omittedWords: ['Escena', 'muda'], tailTruncated: false };
        }
        if (scene === 2) {
          return {
            dialogue: 'stutter_detected',
            coverageRatio: 0.95,
            omittedWords: [],
            repeatedSpans: [{ startWordIndex: 1, endWordIndex: 3, text: 'dos con tartamudeo' }],
            tailTruncated: false,
          };
        }
        return {
          dialogue: 'omissions_detected',
          coverageRatio: vfAuditCalls[scene] === 1 ? 0.76 : 0.52,
          omittedWords: ['omisiones', 'graves', 'rechazadas'],
          omittedCount: 3,
          tailTruncated: true,
        };
      },
    },
  );
  assert.equal(vfRes.ok, false);
  assert.deepEqual(vfAuditCalls, { 1: 2, 2: 2, 3: 2 });
  assert.equal(vfRes.completedScenes.length, 0, 'No scene failing phonetic gate may enter completedScenes');
  assert.equal(vfFixture.registered.size, 0, 'No scene failing phonetic gate may be registered in manifest.flow.scenes');
  assert.deepEqual(
    vfRes.pendingScenes.map((p) => [p.scene, p.code, p.fallbackEligible]),
    [
      [1, 'FLOW_DIALOGUE_UNVERIFIED', true],
      [2, 'FLOW_DIALOGUE_UNVERIFIED', true],
      [3, 'FLOW_DIALOGUE_UNVERIFIED', true],
    ],
  );
  for (const scNum of [1, 2, 3]) {
    const att = vfFixture.attempts.get(scNum);
    assert.equal(att.count, 2);
    assert.equal(att.code, 'FLOW_DIALOGUE_UNVERIFIED');
    for (const sub of att.submissions) {
      assert.notEqual(sub.phase, 'validated', `Scene ${scNum} attempt ${sub.attempt} must never be marked validated`);
      assert.equal(sub.observed.validated, undefined);
      assert.equal(sub.disposition, 'dialogue_failed');
    }
  }
  // Resume respects 2-attempt terminal cap and never resurrects disqualified clips from Save-First disk
  const vfResume = await vfFixture.run();
  assert.equal(vfResume.ok, false);
  assert.equal(vfResume.completedScenes.length, 0);
  assert.equal(vfFixture.browserLaunches(), 1);

  // 2. Strict mode (!visualFallback): phonetic failures after retry record missing_video (FLOW_DIALOGUE_UNVERIFIED) and return ok: false
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-v02-strict-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const runtimeRoot = path.join(tmp, 'runtime');
  fs.mkdirSync(studioData, { recursive: true });
  const tpl = makeValidMp4(path.join(tmp, 'strict-tpl.mp4'), { color: 'navy', durationSec: 0.25 });
  const strictMock = await startMockFlowCdpServer({ liveMode: true, mp4Templates: [tpl] });
  t.after(() => strictMock.close());
  const customCfg = {
    ...baseCfg,
    root: tmp,
    projectsRoot,
    episodesRoot: path.join(projectsRoot, 'episodes'),
    exportsRoot: path.join(projectsRoot, 'exports'),
    studioData,
    flowRuntimeRoot: runtimeRoot,
  };
  const isolatedCore = loadIsolatedCore(customCfg);
  const projectId = 'proj_v02_strict';
  const masterWav = 'tts_voz_ciro_1x_fiel_v02.wav';
  const bpFile = 'blueprint_voz_ciro_flow_v02.json';
  const escenas = [
    { escena: 1, nombre_escena: 'Muda', duracion_seg: 8, needsFlow: true, copy: 'Clip mudo que no debe aprobarse.' },
    { escena: 2, nombre_escena: 'Tartamuda', duracion_seg: 8, needsFlow: true, copy: 'Clip con tartamudeo persistente.' },
  ];
  const scriptText = escenas.map((e) => e.copy).join(' ');
  const fp = crypto.createHash('sha256').update(JSON.stringify([scriptText, 'auto'])).digest('hex');
  fs.writeFileSync(path.join(studioData, masterWav), Buffer.from('RIFF0000WAVE'));
  fs.writeFileSync(path.join(studioData, bpFile), JSON.stringify({ titulo: 'V02 Strict', escenas }));
  fs.writeFileSync(
    path.join(studioData, 'projects.json'),
    JSON.stringify([
      {
        id: projectId,
        name: 'V02 Strict',
        scriptText,
        voiceId: 'auto',
        masterWavFileName: masterWav,
        jsonFileName: bpFile,
        calibration: { status: 'ready', fingerprint: fp },
      },
    ]),
  );
  const pipelineCallbacks = [];
  const strictRes = await flowMod.runProjectFlow(projectId, {
    visualFallback: false,
    verifyDialogue: true,
    onSceneRegistered: (rec) => pipelineCallbacks.push(rec),
    overrides: {
      core: isolatedCore,
      cfg: customCfg,
      runtimeRoot,
      sleepFn: async () => {},
      launchBrowser: (opts) => cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: strictMock.wsEndpoint }),
      auditFlowClipDialogue: async ({ scene }) =>
        scene === 1
          ? { dialogue: 'no_speech', coverageRatio: 0, omittedWords: ['Clip', 'mudo'], tailTruncated: false }
          : {
              dialogue: 'stutter_detected',
              coverageRatio: 1,
              omittedWords: [],
              repeatedSpans: [{ text: 'tartamudeo persistente' }],
              tailTruncated: false,
            },
    },
  });
  assert.equal(strictRes.ok, false);
  assert.equal(strictRes.completedScenes.length, 0);
  assert.equal(pipelineCallbacks.length, 0, 'onSceneRegistered must never fire for rejected phonetic clips');
  assert.deepEqual(
    strictRes.pendingScenes.map((p) => [p.scene, p.code, p.recordedMissing]),
    [
      [1, 'FLOW_DIALOGUE_UNVERIFIED', true],
      [2, 'FLOW_DIALOGUE_UNVERIFIED', true],
    ],
  );
  const stAfterStrict = isolatedCore.status(projectId);
  assert.notEqual(stAfterStrict.flow.status, 'ready');
  assert.deepEqual(
    stAfterStrict.flow.scenes.map((s) => [s.scene, s.status, s.missingCode]),
    [
      [1, 'missing_video', 'FLOW_DIALOGUE_UNVERIFIED'],
      [2, 'missing_video', 'FLOW_DIALOGUE_UNVERIFIED'],
    ],
  );

  // 3. Attempt 2 pre-registration failure (:2953-3014):
  //    - Scene 1 had phonetic failure on Attempt 1 (stutter_detected) -> MUST NOT restore prevBest!
  //    - Scene 2 had valid Tier-1 verified soft escalation on Attempt 1 (cov 0.90) -> MUST restore prevBest passing flowScope & preserveMontage!
  const restoreTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-v02-prevbest-'));
  t.after(() => fs.rmSync(restoreTmp, { recursive: true, force: true }));
  const restoreMp4 = makeValidMp4(path.join(restoreTmp, 'restore.mp4'));
  let restoreClock = Date.now();
  const restoreMock = await startMockFlowCdpServer({
    liveMode: true,
    mp4TemplatePath: restoreMp4,
    nowFn: () => restoreClock,
  });
  t.after(() => restoreMock.close());

  const restoreAttempts = new Map();
  const registerPayloads = [];
  const restoreScenes = [
    {
      scene: 1,
      copy: 'Escena uno con tartamudeo en intento uno y rechazo en intento dos.',
      duration: 7,
      needsFlow: true,
      status: 'pending',
      promptScaffoldEn: '@personaje_ciro [Scene 1 of 2] Escena uno con tartamudeo en intento uno y rechazo en intento dos.',
    },
    {
      scene: 2,
      copy: 'Escena dos verificada en intento uno y rechazo pre-registro en intento dos.',
      duration: 7,
      needsFlow: true,
      status: 'pending',
      promptScaffoldEn: '@personaje_ciro [Scene 2 of 2] Escena dos verificada en intento uno y rechazo pre-registro en intento dos.',
    },
  ];
  const expectedScope = { revision: 'rev_v02_scope', inputHash: 'hash_v02_scope', storySha256: 'story_v02_scope' };
  const restoreCore = {
    context: () => ({ root: restoreTmp }),
    voiceStatus: () => 'ready',
    montageStatus: () => 'ready',
    probeFlowVideo,
    prepareFlow: () => ({
      scenes: restoreScenes.map((s) => ({
        ...s,
        ...(restoreAttempts.has(s.scene) ? { visualAttempt: restoreAttempts.get(s.scene) } : {}),
      })),
      revision: expectedScope.revision,
      inputHash: expectedScope.inputHash,
      flowStorySha256: expectedScope.storySha256,
      downloadDirectory: path.join(restoreTmp, 'saved'),
      flowOutcome: 'pending',
      visualFallbackScenes: [],
    }),
    reserveFlowVisualAttempt: (_id, { scene, reservation }) => {
      const prev = restoreAttempts.get(scene);
      const count = (prev?.count || 0) + 1;
      if (count === 2) {
        // Force Attempt 2 of BOTH scenes to fail pre-registration with tile rejection in Flow!
        restoreMock.state.alwaysRejectScene = '[Scene';
      }
      const next = {
        count,
        outcome: 'uncertain',
        submissions: [...(prev?.submissions || []), { ...reservation, phase: 'reserved', attempt: count, observed: {} }],
      };
      restoreAttempts.set(scene, next);
      return count;
    },
    noteFlowVisualAttempt: (_id, { scene, attempt, phase, at, details }) => {
      const item = restoreAttempts.get(scene).submissions.at(-1);
      assert.equal(item.attempt, attempt);
      Object.assign(item, details);
      if (phase) {
        item.phase = phase;
        item.observed[phase] = at;
      }
    },
    finishFlowVisualAttempt: (_id, { scene, outcome, code, reason }) => {
      const prev = restoreAttempts.get(scene);
      restoreAttempts.set(scene, { ...prev, outcome, ...(code ? { code, reason } : {}) });
    },
    registerFlow: (_id, payload) => {
      registerPayloads.push(payload);
      return {
        ...payload,
        sha256: 'e'.repeat(64),
        validation: { dialogue: 'not_checked', hasAudio: true },
        ...(payload.preserveMontage ? { candidate: true } : {}),
      };
    },
    status: () => ({ flow: { scenes: [] } }),
  };

  // Use preserveMontage validation by testing both standard visualFallback (preserveMontage: false) and verifying flowScope
  const restoreRes = await flowMod.runProjectFlow('proj_restore_v02', {
    visualFallback: true,
    overrides: {
      core: restoreCore,
      runtimeRoot: path.join(restoreTmp, 'runtime'),
      nowFn: () => restoreClock,
      sleepFn: async (ms) => {
        restoreClock += ms;
      },
      auditFlowClipSubtitles: async () => ({ ok: true, burnedInSubtitles: false }),
      launchBrowser: (opts) => cdpMod.launchFlowBrowser({ ...opts, wsEndpoint: restoreMock.wsEndpoint }),
      auditFlowClipDialogue: async ({ scene }) => {
        if (scene === 1) {
          return {
            dialogue: 'stutter_detected',
            coverageRatio: 0.96,
            omittedWords: [],
            repeatedSpans: [{ text: 'tartamudeo en intento' }],
            tailTruncated: false,
          };
        }
        return {
          dialogue: 'verified',
          coverageRatio: 0.90,
          minWordScore: 0.62,
          omittedWords: [],
          omittedCount: 0,
          tailTruncated: false,
        };
      },
    },
  });

  assert.equal(restoreRes.ok, false, 'Scene 1 failed both attempts so overall run must report pending fallback');
  assert.equal(registerPayloads.length, 1, 'Only valid Tier-1 verified Scene 2 prevBest may be registered');
  assert.equal(registerPayloads[0].scene, 2);
  assert.equal(registerPayloads[0].attempt, 1);
  assert.deepEqual(registerPayloads[0].flowScope, expectedScope, 'Restoring prevBest must pass flowScope to registerFlow');
  assert.equal(typeof registerPayloads[0].preserveMontage, 'boolean', 'Restoring prevBest must pass preserveMontage to registerFlow');
  assert.deepEqual(restoreRes.completedScenes.map((c) => [c.scene, c.saveBestKeptAttempt]), [[2, 1]]);
  assert.deepEqual(restoreRes.pendingScenes.map((p) => p.scene), [1]);
});

test('Flow configura acceso y comprueba por separado los controles activos sin modificarlos', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Sin solicitudes'], { accessOnly: true });
  const state = fixture.mock.state;
  const overrides = { runtimeRoot: path.join(fixture.tmp, 'runtime'), wsEndpoint: fixture.mock.wsEndpoint, sleepFn: async () => {} };
  const verify = () => flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  const ready = await verify();
  assert.equal(ready.configurationVerified, true);
  assert.deepEqual(ready.configuration, {
    video: true, mode: 'ingredients', model: 'Omni 1.2 Flash', resolution: '720p',
    aspectRatio: '9:16', outputs: 1, durationSec: 8,
  });
  assert.ok(Date.parse(ready.configurationCheckedAt));
  assert.equal(state.settingsOpen, false);
  Object.assign(state, { selectedResolution: '360p', selectedOutputs: 'x4', selectedModel: 'Otro' });
  const changed = await verify();
  assert.equal(changed.liveVerified, true);
  assert.equal(changed.configurationVerified, false);
  assert.equal(changed.configurationIssue, 'FLOW_CONFIGURATION_MISMATCH');
  assert.equal(changed.configuration.outputs, 4);
  assert.equal(changed.configuration.resolution, '360p');
  assert.equal(changed.configuration.model, 'Otro');
  const cached = stateMod.readFlowDoctorState(overrides);
  assert.deepEqual(cached.configuration, changed.configuration);
  assert.equal(cached.liveVerified, false);
  assert.deepEqual(state.submissions, []);
  assert.equal(state.selectedOutputs, 'x4');
  assert.equal(state.promptValue, '');
  assert.equal(state.boundCharacterChip, null);
});

test('Flow comprueba la entidad real y conserva intacto un borrador del usuario', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Sin video'], { accessOnly: true, entityBinding: true });
  const state = fixture.mock.state;
  const overrides = { runtimeRoot: path.join(fixture.tmp, 'runtime'), wsEndpoint: fixture.mock.wsEndpoint, sleepFn: async () => {} };
  const verify = () => flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  const ready = await verify();
  assert.equal(ready.bindingVerified, true);
  assert.equal(ready.bindingIssue, null);
  assert.ok(Date.parse(ready.bindingCheckedAt));
  assert.equal(state.promptValue, '');
  assert.equal(state.boundCharacterChip, null);
  state.promptValue = 'Mi borrador de película';
  const occupied = await verify();
  assert.equal(occupied.bindingIssue, 'FLOW_COMPOSER_OCCUPIED');
  assert.equal(occupied.bindingVerified, false);
  assert.equal(occupied.characterCiroVerified, true);
  assert.equal(occupied.sessionStatus, 'ready');
  assert.equal(state.bindingAttempts, 1);
  assert.equal(state.promptValue, 'Mi borrador de película');
  assert.deepEqual(state.submissions, []);
});

test('Flow recupera una vinculación transitoria sin duplicar el envío o la reserva', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Una sola solicitud.'], { entityBinding: true, dropFirstBinding: true });
  const result = await fixture.run();
  assert.equal(result.completedScenes.length, 1);
  assert.equal(fixture.mock.state.bindingAttempts, 2);
  assert.equal(fixture.mock.state.submissions.length, 1);
  assert.equal(fixture.attempts.get(1).count, 1);
});

test('Flow distingue una entidad inconsistente de una cuenta desconectada', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Sin enviar.'], { entityBinding: true, badEntityId: true, accessOnly: true });
  const overrides = { runtimeRoot: path.join(fixture.tmp, 'runtime'), wsEndpoint: fixture.mock.wsEndpoint, sleepFn: async () => {} };
  const live = await flowMod.inspectFlowAccount({ verifyLive: true, overrides });
  assert.equal(live.liveVerified, true);
  assert.equal(live.bindingIssue, 'FLOW_CHARACTER_NOT_BOUND');
  assert.equal(live.bindingVerified, false);
  await assert.rejects(fixture.run(), { code: 'FLOW_CHARACTER_NOT_BOUND' });
  assert.equal(fixture.mock.state.bindingAttempts, 3);
  const cached = stateMod.readFlowDoctorState(overrides);
  assert.equal(cached.sessionStatus, 'ready');
  assert.equal(cached.characterCiroVerified, true);
  assert.equal(cached.bindingIssue, 'FLOW_CHARACTER_NOT_BOUND');
  assert.equal(cached.cooldownActive, false);
  assert.deepEqual(fixture.mock.state.submissions, []);
  assert.equal(fixture.attempts.size, 0);
});

for (const [caseName, settings, error] of [
  ['el editor asocia otro personaje con nombre parecido', { wrongChip: 'Personaje_Ciro_Alternativo' }, 'FLOW_CHARACTER_NOT_BOUND'],
  ['la interfaz cambia a cuatro salidas tras asociar el personaje', { driftAfterBinding: true }, 'FLOW_CONFIGURATION_MISMATCH'],
]) {
  test('Flow detiene el envío antes de reservar cuando ' + caseName, async (t) => {
    const fixture = await makeVisualFlowFixture(t, ['Esta toma no debe enviarse.'], { accessOnly: true, ...settings });
    await assert.rejects(fixture.run(), { code: error });
    assert.equal(fixture.attempts.size, 0);
    assert.deepEqual(fixture.mock.state.submissions, []);
    assert.deepEqual(fixture.mock.state.trashedTileIds, []);
  });
}

test('Flow bloquea una resolución y una cantidad de salidas no confirmadas en el editor', async (t) => {
  const fixture = await makeVisualFlowFixture(t, ['Sin gasto'], { accessOnly: true });
  Object.assign(fixture.mock.state, { selectedResolution: '360p', selectedOutputs: 'x4' });
  await assert.rejects(fixture.run(), { code: 'FLOW_CONFIGURATION_MISMATCH' });
  assert.deepEqual(fixture.mock.state.submissions, []);
  assert.equal(fixture.attempts.size, 0);
  for (const code of ['FLOW_OVERLAY_BLOCKED', 'FLOW_SETTINGS_POPOVER_UNAVAILABLE', 'FLOW_CONFIGURATION_MISMATCH']) {
    assert.equal(flowMod.flowProviderBlocker({code}, 'ep'), true);
  }
});

async function supportFixture(t, options = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-support-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'project');
  const ep = path.join(root, 'episode');
  const file = path.join(ep, 'work/flow-support/metal.json');
  for (const folder of [dir, path.dirname(file)]) fs.mkdirSync(folder, { recursive: true });
  const request = { id: 'metal', prompt: 'Una moneda esmaltada gira en el borde.', durationSec: 4 };
  const core = require('../packages/core/projects.cjs');
  const { runSupport } = require('../packages/core/flow/support.cjs');
  core.atomic(file, request);
  let now = Date.now();
  const mock = await startMockFlowCdpServer({
    liveMode: true, characterAvailable: false, nowFn: () => now,
    mp4TemplatePath: makeValidMp4(path.join(root, 'sample.mp4'), { durationSec: 4, size: '720x1280' }),
    ...options,
  });
  t.after(() => mock.close());
  const ctx = { revision: 'r1', inputHash: 'source', manifest: { flow: {} } };
  const workflow = { presenter: true };
  const overrides = {
    runtimeRoot: path.join(root, 'runtime'), wsEndpoint: mock.wsEndpoint,
    nowFn: () => now, sleepFn: async ms => { now += ms; },
    core: { ...core, context: () => ctx, voiceStatus: () => 'ready',
      projectDir: () => dir, episodeDirectory: () => ep, editorial: { workflowRequest: () => workflow } },
    verifyDuration: true,
    auditFlowClipDialogue: () => assert.fail('un plano de apoyo no lleva diálogo'),
    auditFlowClipSubtitles: () => assert.fail('no debe aplicarse el perfil de Ciro'),
  };
  const state = stateMod.defaultFlowState();
  state.workspaces.characterProjectUrl = mock.state.url;
  stateMod.writeFlowState(state, overrides);
  const run = (input = file) => runSupport('project', input, overrides);
  return { file, ep, dir, mock, workflow, ctx, request, core, run, overrides };
}

test('Flow apoyo · sesión común, sin ingrediente, sin diálogo, recurso mudo y reutilización sin gasto', async t => {
  const { ep, mock, ctx, run, core, file, request, overrides } = await supportFixture(t, { creditBalance: 14 });
  const output = await run();
  assert.equal(output.ok, true);
  assert.match(output.file, /^assets\/flow-metal-[a-f0-9]{12}\.mp4$/);
  const asset = path.join(ep, output.file);
  assert.equal(core.probeFlowVideo(asset).hasAudioStream, false);
  assert.equal(core.fileHash(asset), output.sha256);
  assert.equal(mock.state.submissions.length, 1);
  const shot = mock.state.submissions[0];
  assert.equal(shot.durationSec, 4);
  assert.equal(shot.boundCharacterChip, null);
  assert.equal(mock.state.bindingAttempts, 0);
  assert.match(shot.prompt, /Una moneda esmaltada/);
  assert.doesNotMatch(shot.prompt, /personaje_ciro|speaks these exact words/i);
  assert.deepEqual(ctx.manifest.flow, {});
  assert.equal(stateMod.readFlowState(overrides).account.characterCiroVerified, false);
  assert.equal((await run('work/flow-support/metal.json')).cached, true);
  assert.equal(mock.state.accountMenuReads, 1);
  assert.equal(stateMod.readFlowState(overrides).account.creditBalance.remaining, 14);
  core.atomic(file, { ...request, prompt: 'Otro plano' });
  await assert.rejects(run(), { code: 'FLOW_SUPPORT_CONFLICT' });
  assert.equal(mock.state.submissions.length, 1);
});

test('Flow apoyo · respeta bloqueo, sin Flow, referencia no compatible y borrador existente', async t => {
  const { run, workflow, core, file, request, mock, ctx } = await supportFixture(t);
  workflow.presenter = false;
  await assert.rejects(run(), { code: 'WORKFLOW_FLOW_DISABLED' });
  workflow.presenter = true;
  workflow.reuseMedia = true;
  await assert.rejects(run(), { code: 'WORKFLOW_FLOW_DISABLED' });
  workflow.reuseMedia = false;
  ctx.manifest.preview = { status: 'ready' };
  await assert.rejects(run(), { code: 'FLOW_SUPPORT_INACTIVE' });
  delete ctx.manifest.preview;
  await assert.rejects(run('../metal.json'), { code: 'FLOW_SUPPORT_PATH' });
  for (const invalid of [{ prompt: '@personaje_ciro dice algo' }, { durationSec: 16 }, { id: 'otro' }]) {
    core.atomic(file, { ...request, ...invalid });
    await assert.rejects(run(), { code: 'FLOW_SUPPORT_REQUEST' });
  }
  core.atomic(file, { ...request, reference: 'assets/image.png' });
  await assert.rejects(run(), { code: 'FLOW_SUPPORT_REFERENCE_UNAVAILABLE' });
  core.atomic(file, request);
  ctx.manifest.flow.visualPlan = { blocker: { code: 'FLOW_RATE_LIMITED', reason: 'Espera' } };
  await assert.rejects(run(), { code: 'FLOW_RATE_LIMITED' });
  delete ctx.manifest.flow.visualPlan;
  mock.state.promptValue = 'texto escrito por el usuario';
  await assert.rejects(run(), { code: 'FLOW_COMPOSER_OCCUPIED' });
  assert.equal(mock.state.promptValue, 'texto escrito por el usuario');
  mock.state.promptValue = '';
  mock.state.boundCharacterChip = 'Personaje_Ciro';
  await assert.rejects(run(), { code: 'FLOW_COMPOSER_OCCUPIED' });
  assert.equal(mock.state.boundCharacterChip, 'Personaje_Ciro');
  assert.equal(mock.state.submissions.length, 0);
});

test('Flow apoyo · verifica la cuenta y el perfil de video antes de consumir créditos', async t => {
  const { run, mock } = await supportFixture(t);
  mock.state.selectedOutputs = 'x4';
  await assert.rejects(run(), { code: 'FLOW_CONFIGURATION_MISMATCH' });
  mock.state.activeEmail = 'other@example.org';
  await assert.rejects(run(), { code: 'FLOW_WRONG_ACCOUNT' });
  assert.equal(mock.state.submissions.length, 0);
});

test('Flow apoyo · un rechazo nunca supone otro envío de pago', async t => {
  const { run, mock } = await supportFixture(t, { alwaysRejectScene: 'moneda' });
  await assert.rejects(run(), { code: 'FLOW_TILE_REJECTED' });
  await assert.rejects(run(), { code: 'FLOW_TILE_REJECTED' });
  assert.equal(mock.state.submissions.length, 1);
});

test('Flow apoyo · tras agotar la espera recupera solo su tarjeta, sin repetir el envío', async t => {
  const { run, mock, overrides } = await supportFixture(t, { neverSettleScene: 'moneda', showCardPrompt: true });
  await assert.rejects(run(), { code: 'FLOW_GENERATION_TIMEOUT' });
  // A restored episode can have its job journal but no local workspace state.
  fs.unlinkSync(stateMod.resolveFlowPaths(overrides).stateFile);
  const id = accounts.registerAccount({ email: 'nueva@example.org' }, overrides);
  accounts.updateAccount({ id, makeDefault: true }, overrides);
  overrides.accountId = id;
  await assert.rejects(run(), { code: 'FLOW_ACCOUNT_CONFLICT' });
  delete overrides.accountId;
  const tile = mock.state.tiles.find(item => item.mode === 'never-settles');
  assert.ok(tile);
  tile.mode = 'ready';
  const prompt = tile.prompt;
  tile.prompt = '[Scene 1 of 1] Personaje_Ciro speaking';
  await assert.rejects(run(), { code: 'FLOW_SUBMIT_UNCERTAIN' });
  assert.equal(mock.state.downloadAttempts, 0);
  tile.prompt = prompt;
  const result = await run();
  assert.equal(result.timing.recoveredScenes, 1);
  assert.equal(mock.state.submissions.length, 1);
});
