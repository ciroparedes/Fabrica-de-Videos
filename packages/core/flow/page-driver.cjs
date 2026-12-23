'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { sleep } = require('./cdp.cjs');
const { FLOW_PRESENTER_SPEC } = require('./profile.cjs');
const { projectIdentity, SCENE_TAG } = require('./recovery.cjs');
const { assertValidMp4File, primarySignal } = require('./policy.cjs');
const { classifyFlowSignal } = require('./signals.cjs');

const FLOW_BASE_URL = 'https://flow.google.com/';
const FLOW_LOGIN_URL = 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fflow.google.com%2F';
const TILE_SELECTOR = 'flow-tile-container, [data-flow-tile], .flow-tile-container, article[data-tile-id]';
const ICON_SELECTOR =
  'i, mat-icon, flow-material-icon, [data-mat-icon-name], [fonticon], i.material-icons, .google-symbols';

async function nap(page, ms) {
  if (page && typeof page._sleepFn === 'function') {
    await page._sleepFn(ms);
    await new Promise((resolve) => setImmediate(resolve));
    return;
  }
  await sleep(ms);
}

async function waitForPage(page, predicateFn, arg = null, { timeoutMs = 20000, intervalMs = 200, label = 'condición DOM' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const value = await page.evaluate(predicateFn, arg);
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await nap(page, intervalMs);
  }
  throw new Error(`Timeout esperando ${label} tras ${timeoutMs}ms${lastErr ? ` (${lastErr.message})` : ''}.`);
}

const DOM_HELPERS_SOURCE = `
  const sceneTag = ${SCENE_TAG};
  const extractTileStableId = (el) => {
    if (!el || typeof el.getAttribute !== 'function') return null;
    const attrId =
      el.getAttribute('data-tile-id') ||
      el.getAttribute('data-media-id') ||
      el.getAttribute('data-generation-id') ||
      el.getAttribute('data-item-id') ||
      null;
    if (attrId) return attrId;
    if (typeof el.querySelector === 'function') {
      const vid = el.querySelector('video');
      const img = el.querySelector('img[src*="/asb/"]') || el.querySelector('img.thumbnail') || el.querySelector('img');
      const rawUrl =
        (vid && (vid.currentSrc || vid.getAttribute('src') || (vid.querySelector('source')?.src ?? ''))) ||
        (img && (img.currentSrc || img.getAttribute('src'))) ||
        '';
      if (rawUrl) {
        try {
          const pathStr =
            typeof URL === 'function'
              ? new URL(rawUrl, window.location?.href || 'https://flow.google.com').pathname
              : String(rawUrl);
          const m = pathStr.match(/\\/asb\\/([A-Za-z0-9_-]{16,})/);
          if (m) return 'asb:' + m[1].slice(0, 64);
        } catch {}
      }
    }
    return null;
  };

  const findSingleTileCardScope = (el, tileSel) => {
    if (!el) return null;
    const hasSingleTile = (node) => Boolean(node && typeof node.querySelectorAll === 'function' && node.querySelectorAll(tileSel).length === 1);
    const preferred = el.closest?.('.batch-container, flow-batch-item, [data-batch-id]');
    if (hasSingleTile(preferred)) return preferred;
    let cur = el.parentElement;
    let fallback = null;
    for (let depth = 0; depth < 6 && cur && cur !== document.body; depth += 1) {
      if (!hasSingleTile(cur)) break;
      fallback = cur;
      const txt = String(cur.innerText || cur.textContent || '');
      if (
        /speaks these exact words|personaje_ciro|fecha de creaci[oó]n/i.test(txt) || txt.match(sceneTag) ||
        cur.querySelector?.('button[aria-label*="Descargar" i], button[aria-label*="Download" i], button[aria-label*="Expandir" i]')
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    const gridTile = el.closest?.('flow-grid-tile-container');
    if (hasSingleTile(gridTile)) return gridTile;
    // A parent shared by multiple cards would bind every action to its first video.
    return fallback;
  };

  const resolveVideoTile = ({ tileSel, idx, tid, strict, cardPrompt, createdAt }) => {
    const tiles = Array.from(document.querySelectorAll(tileSel));
    if (tid) {
      const matches = tiles.filter(tile => extractTileStableId(tile) === tid);
      return matches.length === 1 ? matches[0] : null;
    }
    if (!cardPrompt) return strict ? null : tiles[idx] || null;
    const matches = tiles.filter(tile => {
      const time = tile.getAttribute?.('data-created-at') || tile.querySelector('time[data-role="created-at"]')?.getAttribute('datetime');
      if (createdAt && time !== createdAt) return false;
      if (strict && !createdAt && tile.getAttribute?.('data-prompt')) return false;
      const scope = findSingleTileCardScope(tile, tileSel);
      const prompt = tile.getAttribute?.('data-prompt') || scope?.innerText || scope?.textContent;
      return prompt && prompt.replace(/\\s+/g, ' ').trim() === cardPrompt.replace(/\\s+/g, ' ').trim();
    });
    return matches.length === 1 ? matches[0] : null;
  };

  const findVisibleEditor = () => {
    const selectors = [
      'textarea[data-flow-prompt]',
      '.flow-composer textarea',
      'flow-prompt-box [contenteditable="true"][role="textbox"]',
      '[contenteditable="true"][role="textbox"]',
      'textarea',
      '[contenteditable="true"]',
    ];
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel));
      const visible = els.find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      if (visible) return visible;
    }
    return document.querySelector(selectors.join(', '));
  };

  const computeSafeTileClickPoint = (tile, targetEl) => {
    const el = targetEl || tile;
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const vp = document.querySelector('cdk-virtual-scroll-viewport');
    const vpTop = vp ? vp.getBoundingClientRect().top : 0;
    const box = document.querySelector('flow-prompt-box');
    const boxTop = box ? box.getBoundingClientRect().top : 0;
    const maxSafeY = boxTop > 200 ? Math.min(r.bottom - 14, boxTop - 28) : r.bottom - 14;
    const minSafeY = Math.max(r.top + 18, vpTop > 0 ? vpTop + 20 : 132);
    const cx = r.left + r.width / 2;
    let safeY =
      maxSafeY >= minSafeY
        ? Math.min(maxSafeY, Math.max(minSafeY, r.top + r.height * 0.4))
        : r.top + r.height / 2;
    if (typeof document.elementFromPoint === 'function' && maxSafeY >= minSafeY) {
      const candidates = [0.4, 0.28, 0.58, 0.18, 0.75].map((f) =>
        Math.round(minSafeY + (maxSafeY - minSafeY) * f),
      );
      const hitTarget = tile || el;
      const directHit = candidates.find((cy) => {
        const hit = document.elementFromPoint(Math.round(cx), cy);
        return hit && (hit === hitTarget || hitTarget.contains(hit));
      });
      if (Number.isFinite(directHit)) safeY = directHit;
    }
    return { x: cx, y: safeY };
  };
`;

function evalWithHelpers(page, fn, ...args) {
  const expr = `(() => {
    ${DOM_HELPERS_SOURCE}
    return (${fn.toString()})(...${JSON.stringify(args)});
  })()`;
  return page.evaluate(expr);
}

async function inspectInteractiveDialogState(page) {
  return page
    .evaluate(() => {
      const isVis = (el) => {
        if (!el || typeof el.getBoundingClientRect !== 'function') return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) {
          return false;
        }
        return true;
      };
      const isDisabled = (el) =>
        Boolean(el.disabled) ||
        el.getAttribute?.('aria-disabled') === 'true' ||
        el.hasAttribute?.('disabled');
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const vw = window.innerWidth || 800;
      const vh = window.innerHeight || 1000;

      const explicitDialogs = Array.from(
        document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], mat-dialog-container, .cdk-overlay-pane',
        ),
      ).filter((el) => {
        if (!isVis(el)) return false;
        if (el.closest('flow-prompt-box, cdk-virtual-scroll-viewport')) return false;
        // Skip Flow's own settings popover (contains radio/slider controls)
        if (el.querySelector('[role="radio"], input[type="range"]')) return false;
        const r = el.getBoundingClientRect();
        return r.width >= 200 && r.height >= 140;
      });

      const roots = explicitDialogs.length
        ? explicitDialogs
        : Array.from(document.querySelectorAll('div, section, aside')).filter((el) => {
            if (!isVis(el)) return false;
            if (el.closest('flow-prompt-box, cdk-virtual-scroll-viewport, header, nav')) return false;
            const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
            if (!style || (style.position !== 'fixed' && style.position !== 'absolute')) return false;
            const z = Number.parseInt(style.zIndex || '0', 10);
            if (!Number.isFinite(z) || z < 50) return false;
            const r = el.getBoundingClientRect();
            const coversArea = r.width * r.height >= vw * vh * 0.22;
            if (!coversArea) return false;
            if (el.querySelector('flow-prompt-box, [role="radio"], input[type="range"]')) return false;
            return Boolean(el.querySelector('button, [role="button"]'));
          });

      if (!roots.length) {
        return { open: false, action: null, snippet: null };
      }

      const FORBIDDEN_RE =
        /registros?\s+de\s+cambios?|changelog|delete|trash|eliminar|borrar|sign\s*out|cerrar\s+sesi[oó]n|salir|upgrade|suscrib/i;
      const DISMISS_RE =
        /^(?:comenzar|empezar|get\s+started|got\s+it|entendido|aceptar|accept|continuar|continue|done|listo|cerrar|close|dismiss|skip|omitir|no,?\s*gracias|no\s*thanks|ok)$/i;
      const NEXT_RE =
        /^(?:→|->|next|siguiente|avanzar|arrow_forward|arrow_forward_ios|chevron_right|navigate_next)$/i;

      const DISMISS_ARIA_RE =
        /\b(?:comenzar|empezar|get\s+started|got\s+it|entendido|cerrar|close|dismiss|skip|omitir|no,?\s*gracias|no\s*thanks)\b/i;
      const NEXT_ARIA_RE = /\b(?:next|siguiente|avanzar)\b/i;

      let bestDismiss = null;
      let bestNext = null;
      let snippet = '';

      for (const root of roots) {
        const text = norm(root.innerText || root.textContent || '');
        if (!snippet && text) snippet = text.slice(0, 180);
        const buttons = Array.from(root.querySelectorAll('button, [role="button"]')).filter((btn) => {
          if (!isVis(btn)) return false;
          if (btn.tagName === 'A' || btn.closest('a[href]')) return false;
          return true;
        });
        for (const btn of buttons) {
          const labelText = norm(btn.innerText || btn.textContent || '');
          const aria = norm(btn.getAttribute?.('aria-label') || '');
          const iconEl = btn.querySelector?.(
            'mat-icon, i, flow-material-icon, [data-mat-icon-name], [fonticon], .google-symbols, svg title',
          );
          const iconText = norm(
            iconEl?.textContent ||
              iconEl?.getAttribute?.('data-mat-icon-name') ||
              iconEl?.getAttribute?.('fonticon') ||
              '',
          );
          const combined = `${labelText} ${aria} ${iconText}`;
          if (FORBIDDEN_RE.test(combined)) continue;
          if (isDisabled(btn)) continue;
          const r = btn.getBoundingClientRect();
          const pt = { x: r.left + r.width / 2, y: r.top + r.height / 2, label: labelText || aria || iconText };
          if (
            DISMISS_RE.test(labelText) ||
            DISMISS_RE.test(aria) ||
            DISMISS_ARIA_RE.test(aria) ||
            /^close$/i.test(iconText)
          ) {
            if (!bestDismiss) bestDismiss = { kind: 'dismiss', ...pt };
          } else if (
            NEXT_RE.test(labelText) ||
            NEXT_RE.test(aria) ||
            NEXT_ARIA_RE.test(aria) ||
            NEXT_RE.test(iconText)
          ) {
            if (!bestNext) bestNext = { kind: 'next', ...pt };
          }
        }
      }

      return {
        open: true,
        action: bestDismiss || bestNext || null,
        snippet: snippet || null,
      };
    })
    .catch(() => ({ open: false, action: null, snippet: null }));
}

async function dismissOverlays(page) {
  const hasAnyOverlay = () =>
    page
      .evaluate(() => {
        const isVis = (el) => {
          if (!el || typeof el.getBoundingClientRect !== 'function') return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        if (document.querySelector('input.editable-text-input.editing')) return true;
        if (document.querySelector('flow-prompt-box button.add-menu-trigger[aria-expanded="true"]')) return true;
        const overlayNodes = Array.from(
          document.querySelectorAll(
            '.cdk-overlay-backdrop, .cdk-overlay-pane, .cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"], .cdk-overlay-container [role="dialog"], .cdk-overlay-container [role="option"], .cdk-overlay-container input[type="range"], [role="menu"], [role="dialog"], [aria-modal="true"], mat-dialog-container, [data-radix-popper-content-wrapper]',
          ),
        );
        return overlayNodes.some(isVis);
      })
      .catch(() => false);

  let dismissed = false;
  for (let pass = 0; pass < 2; pass += 1) {
    if (!(await hasAnyOverlay())) {
      const dialogCheck = await inspectInteractiveDialogState(page);
      if (!dialogCheck.open) {
        return { dismissed, blockedByDialog: false, dialogTextSnippet: null };
      }
      break;
    }
    await page.pressKey('Escape').catch(() => {});
    dismissed = true;
    await nap(page, 140);
  }

  // Handle interactive onboarding / changelog modals (e.g. "Side-by-side Tools..." carousel) that ignore Escape.
  for (let step = 0; step < 6; step += 1) {
    const dialogState = await inspectInteractiveDialogState(page);
    if (!dialogState.open) {
      return { dismissed, blockedByDialog: false, dialogTextSnippet: null };
    }
    if (!dialogState.action) {
      await page.pressKey('Escape').catch(() => {});
      await nap(page, 140);
      const afterEsc = await inspectInteractiveDialogState(page);
      return {
        dismissed,
        blockedByDialog: Boolean(afterEsc.open),
        dialogTextSnippet: afterEsc.snippet || dialogState.snippet || null,
      };
    }
    if (typeof page.clickPoint === 'function') {
      await page.clickPoint(dialogState.action.x, dialogState.action.y).catch(() => {});
    }
    dismissed = true;
    await nap(page, 220);
  }

  const finalDialog = await inspectInteractiveDialogState(page);
  return {
    dismissed,
    blockedByDialog: Boolean(finalDialog.open),
    dialogTextSnippet: finalDialog.snippet || null,
  };
}

async function forceEscapeAndDismiss(page) {
  await page.pressKey('Escape').catch(() => {});
  await nap(page, 120);
  await dismissOverlays(page);
}

async function inspectPageSecurityAndAccount(page) {
  return page.evaluate(() => {
    const href = String(window.location?.href || '');
    const host = String(window.location?.hostname || '').toLowerCase();
    const bodyText = String(document.body?.innerText || '');

    const recaptchaIframes = Array.from(document.querySelectorAll('iframe[src*="recaptcha" i]'));
    const isPassiveEnterpriseBadge = (el) => {
      const src = String(el.getAttribute('src') || '');
      const dataSize = String(el.getAttribute('data-size') || '').toLowerCase();
      return (
        (/\/enterprise\/anchor/i.test(src) && /[?&]size=invisible\b/i.test(src)) ||
        dataSize === 'invisible'
      );
    };
    const hasInteractiveRecaptcha = recaptchaIframes.some((el) => !isPassiveEnterpriseBadge(el));
    const hasOtherCaptcha = Boolean(
      document.querySelector(
        'iframe[src*="turnstile" i], iframe[src*="hcaptcha" i], #captcha-form, .g-recaptcha, [data-captcha]',
      ),
    );
    const hasCaptcha = hasInteractiveRecaptcha || hasOtherCaptcha || /\/sorry\/index/i.test(href);
    if (hasCaptcha) {
      return { status: 'challenge', href, email: null };
    }

    const onGoogleAuth =
      host.includes('accounts.google.') ||
      host.includes('gds.google.') ||
      /\/ServiceLogin|\/signin\/|\/AccountChooser|\/CheckCookie/i.test(href);
    if (onGoogleAuth) {
      return { status: 'login_redirect', href, email: null };
    }

    // The public page contains a promotional video and links to projects.
    // Neither establishes a signed-in workspace, even with Google cookies.
    if (host === 'flow.google.com' && /^\/(?:[\w-]+\/)?about(?:\/|$)/i.test(window.location.pathname)) {
      return { status: 'logged_out', href, emails: [] };
    }

    const visible = (el) => {
      const box = el?.getBoundingClientRect();
      return box && box.width > 0 && box.height > 0;
    };
    const avatarBtn = Array.from(document.querySelectorAll(
      'button[aria-label*="Detalles de la cuenta" i], button[aria-label*="Account details" i], button[aria-label*="Google Account" i], button[aria-label*="Cuenta de Google" i], a[aria-label*="Google Account" i], a[aria-label*="Cuenta de Google" i], button[data-account-menu], button:has(img[src*="googleusercontent"])',
    )).find(visible);
    const avatarRect = avatarBtn?.getBoundingClientRect();
    const candidates = new Set();
    const readEmail = (text) => {
      for (const email of String(text || '').match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) || []) candidates.add(email.toLowerCase());
    };
    // An address in a prompt, tile, title or invitation is not the active account.
    if (avatarBtn) {
      for (const key of ['data-email', 'aria-label', 'title']) readEmail(avatarBtn.getAttribute(key));
      readEmail(avatarBtn.innerText);
    }
    const hasSignInCta =
      !avatarBtn &&
      !document.querySelector('textarea, [contenteditable="true"], flow-prompt-box') &&
      /\b(sign in|iniciar sesi[oó]n|acceder|create with google flow|crear con google flow)\b/i.test(bodyText);

    return {
      status: hasSignInCta ? 'logged_out' : 'ok',
      href,
      emails: [...candidates],
      avatarCenter: avatarRect ? { x: avatarRect.left + avatarRect.width / 2, y: avatarRect.top + avatarRect.height / 2 } : null,
    };
  });
}

function isFlowWorkspaceUrl(href, baseUrl = FLOW_BASE_URL) {
  try {
    const url = new URL(href);
    return ['https://flow.google.com', 'https://labs.google', new URL(baseUrl).origin].includes(url.origin) &&
      !url.username && !url.password && !/^\/(?:[\w-]+\/)?about(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

function assertFlowAccess(check, baseUrl) {
  if (check.status === 'challenge') {
    throw Object.assign(new Error('Google solicita verificación humana. Usa "npm run fabrica -- flow login".'),
      { code: 'FLOW_CHALLENGE_BLOCKED' });
  }
  if (check.status === 'login_redirect' || check.status === 'logged_out') {
    throw Object.assign(new Error('Google Flow requiere iniciar sesión. Usa "npm run fabrica -- flow login".'),
      { code: 'FLOW_AUTH_REQUIRED', cooldownReason: 'sesion' });
  }
  if (!isFlowWorkspaceUrl(check.href, baseUrl)) {
    throw Object.assign(new Error('No se pudo confirmar el sitio de Google Flow.'), { code: 'FLOW_ACCOUNT_UNVERIFIED' });
  }
}

// Scope the balance to the signed-in user's menu. The editor also shows
// prices, refresh times and unrelated numbers in prompts and old clips.
async function readAccountPanel(page, withCredits) {
  return page.evaluate((withCredits) => {
    const emails = new Set();
    const balances = new Set();
    for (const panel of document.querySelectorAll('[role="menu"], [role="dialog"], .cdk-overlay-pane, [data-radix-popper-content-wrapper]')) {
      const rect = panel.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const text = panel.innerText || '';
      const addresses = text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) || [];
      for (const mail of addresses) emails.add(mail.toLowerCase());
      if (!withCredits || !addresses.length) continue;
      for (const raw of text.split('\n')) {
        const line = raw.normalize('NFKC').trim().replace(/\s+/g, ' ');
        const parts = line.split(/(?:Google Flow|AI|Flow) credits?|cr[eé]ditos? (?:de )?(?:Google Flow|IA|Flow)/i);
        if (parts.length !== 2 || (parts[0] && parts[1])) continue;
        const amount = (parts[0] || parts[1].replace(/^:/, '')).trim();
        if (!/^(?:\d+|\d{1,3}([,. ])\d{3}(?:\1\d{3})*)$/.test(amount)) continue;
        const remaining = Number(amount.replace(/[,. ]/g, ''));
        if (Number.isSafeInteger(remaining)) balances.add(remaining);
      }
    }
    return { emails: [...emails], remaining: balances.size === 1 ? [...balances][0] : null };
  }, withCredits);
}

async function verifyActiveAccount(page, expectedEmail, { baseUrl = FLOW_BASE_URL, withCredits = false } = {}) {
  const expected = String(expectedEmail || '').trim().toLowerCase();
  let check = await inspectPageSecurityAndAccount(page);
  assertFlowAccess(check, baseUrl);
  let emails = check.emails;
  let remaining = null;
  const readBalance = withCredits && emails.length === 1 && emails[0] === expected;
  if ((!emails.length || readBalance) && check.avatarCenter) {
    if (!withCredits) await dismissOverlays(page);
    await page.clickPoint(check.avatarCenter.x, check.avatarCenter.y);
    try {
      for (let i = 0; i < 6; i++) {
        await nap(page, 180);
        check = await inspectPageSecurityAndAccount(page);
        assertFlowAccess(check, baseUrl);
        const panel = await readAccountPanel(page, withCredits);
        emails = check.emails.length ? check.emails : panel.emails;
        if (withCredits && panel.emails.length === 1 && panel.emails[0] === expected) {
          remaining = panel.remaining;
        }
        if (emails.length && (!withCredits || remaining !== null)) break;
      }
    } finally {
      await page.pressKey('Escape').catch(() => {});
      if (!withCredits) await nap(page, 120);
    }
  }
  if (!expected || emails.length !== 1) {
    throw Object.assign(new Error('Flow no permitió identificar una única cuenta activa. Verifica la cuenta en Chrome.'),
      { code: 'FLOW_ACCOUNT_UNVERIFIED' });
  }
  if (emails[0] !== expected) {
    throw Object.assign(new Error('La cuenta activa en Flow es distinta de la configurada. Usa "npm run fabrica -- flow login".'),
      { code: 'FLOW_WRONG_ACCOUNT', activeEmail: emails[0], expectedEmail: expected });
  }
  return { verifiedEmail: emails[0], href: check.href, ...(withCredits ? { remaining } : {}) };
}

async function clickByMatIcon(page, iconNames, { scopeSelector = null, optional = false } = {}) {
  const names = Array.isArray(iconNames) ? iconNames : [iconNames];
  const pt = await page.evaluate(
    ({ targets, scope, iconSel }) => {
      const root = scope ? document.querySelector(scope) : document;
      if (!root) return null;
      const icons = Array.from(root.querySelectorAll(iconSel));
      for (const target of targets) {
        const matches = icons.filter((el) => {
          const text = (el.textContent || '').trim();
          const attr = (el.getAttribute('data-mat-icon-name') || el.getAttribute('fonticon') || '').trim();
          return text === target || attr === target;
        });
        if (!matches.length) continue;
        const wrapped = matches.map((icon) => {
          const ancestor = icon.closest(
            'button, [role="radio"], [role="tab"], [role="menuitem"], [role="option"], a, mat-button-toggle',
          );
          return {
            clickable: ancestor || icon,
            hasInteractiveAncestor: Boolean(ancestor),
          };
        });
        const chosen =
          wrapped.find(({ clickable, hasInteractiveAncestor }) => {
            if (!hasInteractiveAncestor) return false;
            const r = clickable.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }) ||
          wrapped.find(({ clickable }) => {
            const r = clickable.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          }) ||
          wrapped[0];
        const clickable = chosen.clickable;
        if (clickable.hasAttribute('disabled') || clickable.getAttribute('aria-disabled') === 'true') {
          return { disabled: true, target };
        }
        clickable.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        const r = clickable.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return {
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
            selected:
              clickable.getAttribute('aria-checked') === 'true' ||
              clickable.getAttribute('aria-selected') === 'true' ||
              clickable.classList.contains('mat-button-toggle-checked') ||
              clickable.classList.contains('active'),
            target,
          };
        }
      }
      return null;
    },
    { targets: names, scope: scopeSelector, iconSel: ICON_SELECTOR },
  );

  if (!pt) {
    if (optional) return null;
    throw Object.assign(
      new Error(`No se encontró el control mat-icon [${names.join(', ')}] en la interfaz de Google Flow.`),
      { code: 'FLOW_SELECTOR_NOT_FOUND' },
    );
  }
  if (pt.disabled) {
    if (optional) return pt;
    throw Object.assign(new Error(`El control mat-icon "${pt.target}" está deshabilitado en Google Flow.`), {
      code: 'FLOW_CONTROL_DISABLED',
    });
  }
  if (!pt.selected) {
    await page.clickPoint(pt.x, pt.y);
    await nap(page, 200);
  }
  return pt;
}

// The visible label may include Material icons. Match a complete name, never
// a prefix (e.g. Personaje_Ciro_Alternativo), and reject ambiguous candidates.
function characterControl({ role, targetName }) {
  const normalize = value => String(value || '').trim().toLowerCase().replace(/^@/, '');
  const target = normalize(targetName);
  const chip = role === 'bound';
  const visible = el => {
    const rect = el.getBoundingClientRect();
    return rect.width && rect.height && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  };
  const roots = chip ? Array.from(document.querySelectorAll('[contenteditable="true"], textarea'))
    .filter(visible).map(el => el.closest('flow-prompt-box, .flow-composer, [data-flow-composer]')).filter(Boolean) : [document];
  if (roots.length !== 1) return null;
  const root = roots[0];
  const selector = chip
    ? 'flow-character-ingredient-chip, [data-character-chip], [data-mention-chip], .character-chip'
    : role === 'tile' ? 'flow-character-tile'
      : '[data-character-option], flow-add-menu-asset-item button[role="option"], [role="dialog"] button, flow-mobile-add-menu button, flow-add-menu button, .cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container button, mat-option, [role="listbox"] [role="option"]';
  const nodes = Array.from(root.querySelectorAll(selector)).filter(visible);
  const controlName = el => {
    const label = el.getAttribute('data-character-chip') || el.innerText || el.textContent || el.getAttribute('aria-label');
    return String(label || '').toLowerCase().trim().split(/\s+/)
      .filter(word => !/^(?:accessibility_new|favorite|favorite_border|more_vert|person|close|cancel|check|remove|delete|clear|add|add_2)$/.test(word))
      .join(' ').replace(/^@/, '');
  };
  // The current editor has an icon-only ingredient and a separate ProseMirror entity.
  // A matching string in the prompt, gallery or suggestion list is not a binding.
  if (chip) {
    const mentions = Array.from(root.querySelectorAll('[contenteditable="true"] .mention-chip, [contenteditable="true"] [data-reference-type]'));
    if (mentions.length) {
      const entity = mentions[0];
      const id = entity.getAttribute('data-entity-id')?.trim();
      if (nodes.length !== 1 || mentions.length !== 1 || !visible(entity) ||
          !['', target].includes(controlName(nodes[0])) ||
          entity.getAttribute('contenteditable') !== 'false' || entity.getAttribute('data-reference-type') !== 'entity' ||
          !id || id !== entity.getAttribute('data-mention-id') ||
          normalize(entity.innerText || entity.textContent) !== target) return null;
      return { entityId: id };
    }
    // Some older editors mirror the selected chip inside the prompt.
    if (nodes.length > 1 && (nodes.length !== 2 || nodes.filter(el => el.closest('[contenteditable="true"]')).length !== 1)) return null;
  }
  const matches = nodes.filter(el => {
    if (role === 'option') {
      const title = el.querySelector('.asset-title');
      const type = el.querySelector('.type-subtitle');
      if (title || type) {
        return normalize(title?.textContent) === target &&
          /^(carácter|caracter|personaje|character)$/.test(normalize(type?.textContent));
      }
    }
    return controlName(el) === target;
  });
  if (!matches.length || (chip && matches.length !== nodes.length) || (!chip && matches.length !== 1)) return null;
  const r = matches[0].getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

async function openCharacterMenu(page) {
  const addPt = await page.evaluate(() => {
    const button = document.querySelector(
      'flow-prompt-box button[aria-label*="Agregar" i], flow-prompt-box button[aria-label*="Add" i]',
    );
    if (!button || button.disabled || button.getAttribute('aria-expanded') === 'true') return null;
    const r = button.getBoundingClientRect();
    return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });
  if (!addPt) return false;
  await page.clickPoint(addPt.x, addPt.y);
  return true;
}

async function projectContainsSavedCharacter(page, charName) {
  if (!charName) return false;
  if (await page.evaluate(characterControl, { role: 'tile', targetName: charName })) return true;
  if (!await openCharacterMenu(page)) return false;
  try {
    for (let i = 0; i < 8; i++) {
      await nap(page, 175);
      if (await page.evaluate(characterControl, { role: 'option', targetName: charName }) ||
          await page.evaluate(characterControl, { role: 'tile', targetName: charName })) return true;
    }
    return false;
  } finally {
    await forceEscapeAndDismiss(page);
  }
}

// Discovery is read-only. Probe the binding separately only in an empty composer.
async function ensureDedicatedFlowProject(page, existingProjectUrl = null, {
  baseUrl = FLOW_BASE_URL, expectedEmail, requiredCharacterName = 'Personaje_Ciro',
  preferredCharacterProjectUrl = null, currentUrl = null, supportOnly = false,
} = {}) {
  // A silent shot may only use the editor already bound to this production or
  // profile. Never navigate into another project or select its saved characters.
  const pinnedProject = supportOnly && projectIdentity(existingProjectUrl, baseUrl);
  if (supportOnly && !pinnedProject) {
    throw Object.assign(new Error('Falta el editor verificado de Flow para este plano.'),
      {code: 'FLOW_COMPOSER_MISSING'});
  }
  const pending = new Set();
  const visited = new Set();
  const enqueue = (url) => {
    const id = projectIdentity(url, baseUrl);
    if (id && !visited.has(id)) pending.add(id);
  };
  if (!supportOnly) enqueue(currentUrl);
  enqueue(existingProjectUrl);
  if (!supportOnly) {
    enqueue(preferredCharacterProjectUrl);
    pending.add(baseUrl);
  }
  await page.setNarrowViewport(800, 1000);
  let sawComposer = false;
  let verifiedEmail = null;
  for (const target of pending) {
    if (visited.has(target) || visited.size >= 10) continue;
    visited.add(target);
    const openingProject = projectIdentity(target, baseUrl);
    if (target !== currentUrl) await page.goto(target);
    let view;
    // Stop as soon as a login redirect appears. A public project link is not an editor.
    for (let i = 0; i < 50; i++) {
      const account = await inspectPageSecurityAndAccount(page).catch(() => null);
      if (account && account.href !== 'about:blank') {
        if (account.status === 'logged_out' || account.status === 'login_redirect') {
          const warning = await inspectFlowAlertError(page);
          if (warning) throw Object.assign(new Error(warning.message), warning);
        }
        assertFlowAccess(account, baseUrl);
        view = await page.evaluate(() => {
          const visible = el => {
            const r = el?.getBoundingClientRect();
            return r?.width > 0 && r.height > 0;
          };
          const box = document.querySelector('flow-prompt-box');
          const composer = box
            ? visible(box.querySelector('[contenteditable="true"]')) &&
              visible(box.querySelector('button[aria-label*="configuración" i], button[aria-label*="settings" i]'))
            : visible(document.querySelector('textarea[data-flow-prompt], .flow-composer textarea'));
          const links = Array.from(document.querySelectorAll('a[href*="/project/"]')).filter(visible).map(a => a.href);
          return { composer, links };
        }).catch(() => null);
        // The project sidebar loads before the editor. Links only signal readiness on the project list.
        if (account.avatarCenter || account.emails?.length) {
          const inProject = projectIdentity(account.href, baseUrl);
          if (inProject ? view?.composer : !openingProject && view?.links.length) break;
        }
      }
      await nap(page, 200);
    }
    // An outage may replace the editor entirely. Check before dismissing
    // notices, opening the account menu or trying other workspaces.
    const warning = await inspectFlowAlertError(page);
    if (warning) throw Object.assign(new Error(warning.message), warning);
    const account = await verifyActiveAccount(page, expectedEmail, { baseUrl });
    verifiedEmail = account.verifiedEmail;
    const project = projectIdentity(account.href, baseUrl);
    if (project) visited.add(project);
    if (supportOnly && project !== pinnedProject) break;
    if (!view?.composer || !project) {
      if (!supportOnly) for (const href of view?.links || []) enqueue(href);
      continue;
    }
    sawComposer = true;
    await dismissOverlays(page);
    const found = supportOnly || await projectContainsSavedCharacter(page, requiredCharacterName);
    const final = await inspectPageSecurityAndAccount(page);
    assertFlowAccess(final, baseUrl);
    if (found && projectIdentity(final.href, baseUrl) === project) {
      return { url: project, verifiedEmail: account.verifiedEmail };
    }
  }
  if (sawComposer && !supportOnly) {
    throw Object.assign(new Error('No se encontró Personaje_Ciro en los proyectos accesibles de Flow.'),
      { code: 'FLOW_CHARACTER_NOT_BOUND', verifiedEmail });
  }
  throw Object.assign(new Error('Google reconoció la cuenta, pero no se pudo abrir el editor de Flow. Vuelve a comprobar el acceso antes de iniciar sesión otra vez.'),
    { code: 'FLOW_COMPOSER_MISSING', verifiedEmail });
}

async function openSettingsPopover(page) {
  const readPopoverState = () =>
    page.evaluate(() => {
      const isLive = Boolean(document.querySelector('flow-prompt-box'));
      if (!isLive) return { isLive: false, open: true, hasSlider: true, btn: null };
      const controls = Array.from(
        document.querySelectorAll('.cdk-overlay-container [role="radio"], .cdk-overlay-container input[type="range"]'),
      ).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      const slider = document.querySelector(
        '.cdk-overlay-container input[type="range"][aria-label*="Longitud" i], .cdk-overlay-container input[type="range"], input[type="range"][aria-label*="Longitud" i], input[type="range"]',
      );
      const sliderVis = Boolean(slider && slider.getBoundingClientRect().width > 0);
      if (controls.length > 0) {
        return { isLive: true, open: true, hasSlider: sliderVis, btn: null };
      }
      const btn = document.querySelector(
        'flow-prompt-box button[aria-label*="configuración" i], flow-prompt-box button[aria-label*="settings" i], button[aria-label*="configuración" i], button[aria-label*="settings" i]',
      );
      if (!btn) return { isLive: true, open: false, hasSlider: false, btn: null, blockedByOverlay: false };
      const r = btn.getBoundingClientRect();
      const pt = r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      let blockedByOverlay = false;
      if (pt && typeof document.elementFromPoint === 'function') {
        const hit = document.elementFromPoint(Math.round(pt.x), Math.round(pt.y));
        if (!hit || !btn.contains(hit)) {
          blockedByOverlay = true;
        }
      }
      return {
        isLive: true,
        open: false,
        hasSlider: false,
        btn: pt,
        blockedByOverlay,
      };
    });

  let state = await readPopoverState();
  if (!state.isLive || state.open) return state;

  // Dismiss any foreign menu/dialog backdrop so it never absorbs our click on the settings button
  let lastOverlayState = await dismissOverlays(page);
  state = await readPopoverState();
  if (state.open) return state;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (!state.btn || state.blockedByOverlay) break;
    await page.clickPoint(state.btn.x, state.btn.y);
    const opened = await waitForPage(
      page,
      () =>
        Array.from(
          document.querySelectorAll('.cdk-overlay-container [role="radio"], .cdk-overlay-container input[type="range"]'),
        ).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }),
      null,
      { timeoutMs: 2500, intervalMs: 100, label: 'panel de configuración de Google Flow' },
    ).catch(() => false);
    if (opened) {
      return readPopoverState();
    }
    if (attempt === 1) {
      await forceEscapeAndDismiss(page);
      lastOverlayState = await dismissOverlays(page);
      state = await readPopoverState();
    }
  }
  const finalState = await readPopoverState();
  return {
    ...finalState,
    blockedByOverlay: Boolean(finalState.blockedByOverlay || lastOverlayState?.blockedByDialog),
    dialogTextSnippet: lastOverlayState?.dialogTextSnippet || null,
  };
}

async function selectOptionInOverlayOrSelect(page, matchPatterns) {
  const patterns = Array.isArray(matchPatterns) ? matchPatterns : [matchPatterns];
  const clicked = await page.evaluate((pats) => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const stripIcons = (s) =>
      norm(s)
        .replace(/^(check|done|arrow_drop_down)\s+/i, '')
        .replace(/\s+(arrow_drop_down|check|done)$/i, '')
        .trim();
    const targets = pats.map(norm);

    for (const sel of document.querySelectorAll('select')) {
      for (const opt of Array.from(sel.options)) {
        const label = norm(opt.textContent || opt.value);
        if (targets.some((t) => label === t || label.includes(t))) {
          if (sel.value !== opt.value) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return { via: 'select', text: opt.textContent.trim(), alreadySelected: sel.value === opt.value };
        }
      }
    }

    const candidates = Array.from(
      document.querySelectorAll(
        '[role="menuitem"], [role="menuitemradio"], [role="option"], [role="radio"], .cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container button, [data-radix-popper-content-wrapper] button, [role="listbox"] [role="option"], [role="radiogroup"] [role="radio"], mat-button-toggle button',
      ),
    ).filter((node) => {
      if (node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true') return false;
      const aria = norm(node.getAttribute('aria-label'));
      if (/^(botón de configuración|settings|cerrar|close|borrar|clear)/.test(aria)) return false;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });

    const getLabel = (node) => norm(node.innerText || node.textContent || node.getAttribute('aria-label'));
    const isAlreadyActive = (el) =>
      el.getAttribute('aria-checked') === 'true' ||
      el.getAttribute('aria-selected') === 'true' ||
      el.classList.contains('mat-button-toggle-checked') ||
      el.classList.contains('active');
    const toPoint = (el) => {
      const r = el.getBoundingClientRect();
      return {
        via: 'point',
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        text: (el.innerText || el.textContent || '').trim(),
        alreadySelected: isAlreadyActive(el),
      };
    };

    for (const t of targets) {
      const exact = candidates.find((node) => {
        const label = getLabel(node);
        const clean = stripIcons(node.innerText || node.textContent || node.getAttribute('aria-label'));
        return label === t || clean === t;
      });
      if (exact) return toPoint(exact);
    }

    for (const t of targets) {
      const partial = candidates.find((node) => {
        const label = getLabel(node);
        if (!label.includes(t)) return false;
        if (label.includes('lower priority') && !t.includes('lower priority')) return false;
        return true;
      });
      if (partial) return toPoint(partial);
    }
    return null;
  }, patterns);

  if (!clicked) return null;
  if (clicked.via === 'point' && !clicked.alreadySelected) {
    await page.clickPoint(clicked.x, clicked.y);
    await nap(page, 200);
  }
  return clicked.text;
}

async function applyDurationInOpenSettings(page, targetSeconds) {
  const sec = Math.round(Number(targetSeconds));

  const nonSliderResult = await page.evaluate((desiredSec) => {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const labelTargets = [`${desiredSec}s`, `${desiredSec} s`, `${desiredSec} sec`, `${desiredSec} seg`];

    for (const sel of document.querySelectorAll(
      'select[data-control="duration"], select[aria-label*="durat" i], select[aria-label*="duraci" i]',
    )) {
      for (const opt of Array.from(sel.options)) {
        const txt = norm(opt.textContent || opt.value);
        if (txt === String(desiredSec) || labelTargets.includes(txt)) {
          sel.value = opt.value;
          sel.dispatchEvent(new Event('input', { bubbles: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, via: 'select', observedSec: desiredSec };
        }
      }
    }

    const buttons = Array.from(
      document.querySelectorAll('.cdk-overlay-container button, [role="option"], [role="radio"]'),
    );
    const btn = buttons.find((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && labelTargets.includes(norm(b.innerText || b.textContent));
    });
    if (btn) {
      const r = btn.getBoundingClientRect();
      return {
        ok: true,
        via: 'point',
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        alreadySelected: btn.getAttribute('aria-checked') === 'true' || btn.getAttribute('aria-selected') === 'true',
        observedSec: desiredSec,
      };
    }

    const slider = document.querySelector(
      '.cdk-overlay-container input[type="range"][aria-label*="Longitud" i], .cdk-overlay-container input[type="range"], input[type="range"][aria-label*="Longitud" i], input[type="range"]',
    );
    if (!slider) return { ok: false, hasSlider: false, sliderVisible: false, observedSec: null };
    const r = slider.getBoundingClientRect();
    return {
      ok: false,
      hasSlider: true,
      sliderVisible: r.width > 0 && r.height > 0,
      min: Number(slider.min || 0),
      max: Number(slider.max || 15),
      step: Number(slider.step || 1) || 1,
      observedSec: null,
    };
  }, sec);

  if (nonSliderResult.ok) {
    if (nonSliderResult.via === 'point' && !nonSliderResult.alreadySelected) {
      await page.clickPoint(nonSliderResult.x, nonSliderResult.y);
      await nap(page, 160);
    }
    return { ok: true, observedSec: sec };
  }

  if (!nonSliderResult.hasSlider || !nonSliderResult.sliderVisible) {
    return { ok: false, observedSec: null };
  }

  const readObservedSecFromSlider = () =>
    page.evaluate(() => {
      const input = document.querySelector(
        '.cdk-overlay-container input[type="range"][aria-label*="Longitud" i], .cdk-overlay-container input[type="range"], input[type="range"][aria-label*="Longitud" i], input[type="range"]',
      );
      if (!input) return null;

      const ariaText = String(input.getAttribute('aria-valuetext') || '');
      const ariaMatch = ariaText.match(/\b(\d{1,2})\s*s(?:ec|eg|egundos|econds)?\b/i);
      if (ariaMatch) return Number(ariaMatch[1]);

      const cfgBtn = document.querySelector(
        'flow-prompt-box button[aria-label*="configuración" i], flow-prompt-box button[aria-label*="settings" i]',
      );
      const btnMatches = Array.from((cfgBtn?.innerText || '').matchAll(/\b(\d{1,2})\s*s\b/gi)).map((m) =>
        Number(m[1]),
      );
      if (btnMatches.length === 1) return btnMatches[0];

      const localScope =
        input.closest('[data-duration-control], mat-slider, label') ||
        input.parentElement?.parentElement ||
        input.closest('.cdk-overlay-pane, [role="dialog"], form, section') ||
        document.body;
      const localMatches = Array.from((localScope?.innerText || '').matchAll(/\b(\d{1,2})\s*s(?:ec|eg)?\b/gi)).map(
        (m) => Number(m[1]),
      );
      if (localMatches.length === 1) return localMatches[0];
      if (
        localMatches.length === 3 &&
        localMatches[0] < localMatches[2] &&
        localMatches[1] >= localMatches[0] &&
        localMatches[1] <= localMatches[2]
      ) {
        return localMatches[1];
      }
      return localMatches[0] ?? btnMatches[0] ?? null;
    });

  const alreadyAtTarget = await readObservedSecFromSlider();
  if (alreadyAtTarget === sec) {
    return { ok: true, observedSec: sec };
  }

  const { min, max, step } = nonSliderResult;

  const applySliderVal = async (val, allowTrackClickFallback = false) => {
    const rect = await page.evaluate((v) => {
      const input = document.querySelector(
        '.cdk-overlay-container input[type="range"][aria-label*="Longitud" i], .cdk-overlay-container input[type="range"], input[type="range"][aria-label*="Longitud" i], input[type="range"]',
      );
      if (!input) return null;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, String(v));
      else input.value = String(v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const r = input.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }, val);
    await nap(page, 100);
    let observed = await readObservedSecFromSlider();
    if (observed !== sec && allowTrackClickFallback && rect && rect.width > 8 && rect.height > 0 && max > min) {
      const ratio = Math.max(0, Math.min(1, (val - min) / (max - min)));
      const px = rect.left + Math.max(2, Math.min(rect.width - 2, ratio * rect.width));
      const py = rect.top + rect.height / 2;
      await page.clickPoint(px, py);
      await nap(page, 100);
      observed = await readObservedSecFromSlider();
    }
    return observed;
  };

  const candidateValues = [];
  if (min === 0 && max === 12 && sec >= 3 && sec <= 15) {
    candidateValues.push(sec - 3);
  }
  if (sec >= min && sec <= max && !candidateValues.includes(sec)) {
    candidateValues.push(sec);
  }
  const primaryCount = candidateValues.length;
  for (let v = min; v <= max && max - min <= 25; v += step) {
    if (!candidateValues.includes(v)) candidateValues.push(v);
  }

  for (let idx = 0; idx < candidateValues.length; idx += 1) {
    const observed = await applySliderVal(candidateValues[idx], idx < primaryCount);
    if (observed === sec) {
      return { ok: true, observedSec: sec };
    }
  }
  return { ok: false, observedSec: null };
}

// Read the active controls only. Merely seeing a model in a gallery or an
// unselected option is not proof that Flow will use it for the next request.
async function readOpenConfiguration(page) {
  return page.evaluate(() => {
    const live = document.querySelector('flow-prompt-box');
    const scope = document.querySelector(live ? '.cdk-overlay-container' : '.flow-composer, [data-flow-composer]');
    if (!scope) return null;
    const visible = el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const selected = el => ['aria-checked', 'aria-selected', 'aria-pressed'].some(k => el.getAttribute(k) === 'true') ||
      el.classList.contains('active') || el.classList.contains('mat-button-toggle-checked');
    const clean = text => String(text || '').trim().replace(/\s+/g, ' ');
    const textOf = el => clean(el?.innerText || el?.textContent || el?.getAttribute('aria-label'));
    const buttons = Array.from(scope.querySelectorAll('button, [role="radio"], [role="tab"], [role="option"]')).filter(visible);
    const labels = buttons.filter(selected).map(el =>
      clean(textOf(el) + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase());
    const single = values => [...new Set(values)].length === 1 ? values[0] : null;
    const active = re => single(labels.map(label => label.match(re)?.[1]).filter(Boolean));
    const select = name => {
      const el = scope.querySelector('select[data-control="' + name + '"]');
      return el && visible(el) ? clean(el.value) : null;
    };
    const summary = textOf(live?.querySelector('button[aria-label*="configuración" i], button[aria-label*="settings" i]'));
    const trigger = buttons.filter(el => /modelo|model/i.test(el.getAttribute('aria-label') || ''));
    const model = select('model') || single(trigger.map(el => textOf(el).replace(/\s+arrow_drop_down$/i, '').trim()));
    const resolution = select('resolution') || active(/\b(\d{3,4}p)\b/);
    const output = select('outputs') || active(/\b(x[1-4])\b/);
    const aspectRatio = active(/\b(?:crop_)?(9_16|16_9|9:16|16:9)\b/)?.replace('_', ':') || null;
    const seconds = Number((select('duration') || summary).match(/\b(\d{1,2})\s*s\b/i)?.[1]);
    const ingredients = labels.some(label => /\b(chrome_extension|extension|widgets|ingredientes|ingredients)\b/.test(label));
    const video = labels.some(label => /\b(videocam|movie|video)\b/.test(label));
    // Fail closed on a stale panel: the collapsed summary also reflects the
    // resolution, aspect ratio and number of outputs in the current editor.
    const badgeRes = summary.match(/\b(\d{3,4}p)\b/i)?.[1];
    const badgeOutput = summary.match(/\b(x[1-4])\b/i)?.[1];
    const badgeAspect = summary.match(/\b(?:crop_)?(9_16|16_9|9:16|16:9)\b/i)?.[1]?.replace('_', ':');
    return {
      video, mode: ingredients ? 'ingredients' : null, model: model || null,
      resolution: badgeRes && badgeRes !== resolution ? null : resolution,
      aspectRatio: badgeAspect && badgeAspect !== aspectRatio ? null : aspectRatio,
      outputs: output && (!badgeOutput || output === badgeOutput) ? Number(output.slice(1)) : null,
      durationSec: Number.isInteger(seconds) ? seconds : null,
    };
  });
}

function assertFlowConfiguration(actual, { durationSec = null } = {}) {
  const spec = FLOW_PRESENTER_SPEC;
  if (!actual?.video || actual.mode !== spec.mode || actual.model?.toLowerCase() !== spec.model.toLowerCase() ||
      actual.aspectRatio !== spec.aspectRatio || actual.resolution !== spec.resolution || actual.outputs !== spec.outputs) {
    throw Object.assign(new Error('Flow no confirmó Video, Ingredientes, Omni 1.2 Flash, 9:16, 720p y una sola salida. No se envió la toma.'),
      { code: 'FLOW_CONFIGURATION_MISMATCH', configuration: actual });
  }
  if (!actual.durationSec || (durationSec && actual.durationSec !== durationSec)) {
    throw Object.assign(new Error('Flow no confirmó la duración de la toma. No se envió.'),
      { code: 'FLOW_DURATION_UNAVAILABLE', requestedDurationSec: durationSec, configuration: actual });
  }
  return actual;
}

async function inspectVideoConfiguration(page, spec = {}) {
  const panel = await openSettingsPopover(page);
  if (!panel.open) throw Object.assign(new Error('No se pudo comprobar el panel de video en Flow.'),
    { code: panel.blockedByOverlay ? 'FLOW_OVERLAY_BLOCKED' : 'FLOW_SETTINGS_POPOVER_UNAVAILABLE' });
  try {
    return assertFlowConfiguration(await readOpenConfiguration(page), spec);
  } finally {
    if (panel.isLive) await page.pressKey('Escape');
  }
}

/**
 * Configure session-level presenter video mode once per session:
 * Video -> Ingredientes -> Omni 1.2 Flash -> 9:16 -> 720p -> x1
 */
async function setupSessionVideoMode(page, spec = {}) {
  const {
    model = FLOW_PRESENTER_SPEC.model,
    resolution = FLOW_PRESENTER_SPEC.resolution,
    outputs = FLOW_PRESENTER_SPEC.outputs,
    durationSec = null,
    requireExactDuration = false,
  } = spec;

  const getOverlayScope = () =>
    page.evaluate(() =>
      document.querySelector('.cdk-overlay-container button, .cdk-overlay-container [role="radio"]')
        ? '.cdk-overlay-container'
        : null,
    );

  const overlayState = await dismissOverlays(page);
  const popoverState = await openSettingsPopover(page);
  if (popoverState?.isLive && !popoverState.open) {
    const blocked = Boolean(popoverState.blockedByOverlay || overlayState?.blockedByDialog);
    const snippet = popoverState.dialogTextSnippet || overlayState?.dialogTextSnippet || '';
    throw Object.assign(
      new Error(
        blocked
          ? `Un modal de Google Flow bloqueó el panel de configuración${snippet ? `: "${snippet.slice(0, 120)}"` : ''}.`
          : 'No se pudo abrir el panel de configuración de Google Flow antes de seleccionar modo video.',
      ),
      { code: blocked ? 'FLOW_OVERLAY_BLOCKED' : 'FLOW_SETTINGS_POPOVER_UNAVAILABLE' },
    );
  }

  let scopeSelector = await getOverlayScope();
  await clickByMatIcon(page, ['videocam', 'movie'], { scopeSelector });

  scopeSelector = await getOverlayScope();
  await clickByMatIcon(page, ['chrome_extension', 'extension', 'widgets'], { scopeSelector, optional: true });
  await clickByMatIcon(page, ['crop_9_16', 'stay_current_portrait'], { scopeSelector });

  const selectedModel = await page.evaluate((requested) => {
    const norm = (s) =>
      String(s || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
        .replace(/\s+arrow_drop_down$/, '')
        .trim();
    const target = norm(requested);
    const trigger = document.querySelector('.cdk-overlay-container button[aria-label*="modelo" i], .cdk-overlay-container button[aria-label*="model" i]');
    if (trigger && trigger.getBoundingClientRect().width > 0) {
      const txt = norm(trigger.innerText || trigger.textContent);
      if (txt === target) return requested;
    }
    for (const sel of document.querySelectorAll('select')) {
      for (const opt of Array.from(sel.options)) {
        if (norm(opt.textContent || opt.value) === target) {
          if (sel.value !== opt.value) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return opt.textContent.trim();
        }
      }
    }
    return null;
  }, model);

  if (!selectedModel) {
    const modelTrigger = await page.evaluate(() => {
      const controls = document.querySelectorAll(
        '.cdk-overlay-container button[aria-label*="model" i], .cdk-overlay-container [data-control="model"]',
      );
      const found = Array.from(controls).find(b => b.getBoundingClientRect().width > 0 && !b.disabled);
      if (!found) return null;
      const r = found.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (modelTrigger) {
      await page.clickPoint(modelTrigger.x, modelTrigger.y);
      await nap(page, 220);
      await selectOptionInOverlayOrSelect(page, [model]);
      await openSettingsPopover(page);
      scopeSelector = await getOverlayScope();
      await clickByMatIcon(page, ['chrome_extension', 'extension', 'widgets'], { scopeSelector, optional: true });
      await clickByMatIcon(page, ['crop_9_16', 'stay_current_portrait'], { scopeSelector });
    }
  }

  if (resolution) {
    await selectOptionInOverlayOrSelect(page, [resolution, `${resolution} (`]);
  }
  if (outputs) {
    await selectOptionInOverlayOrSelect(page, [`x${outputs}`, `${outputs} output`, `${outputs} resultado`]);
  }

  try {
    if (Number(durationSec) > 0) await applyDurationInOpenSettings(page, Number(durationSec));
    return assertFlowConfiguration(await readOpenConfiguration(page),
      { durationSec: requireExactDuration ? Number(durationSec) : null });
  } finally {
    await forceEscapeAndDismiss(page);
  }
}

/**
 * Set exact integer scene duration (`3..15s`) per scene.
 * Performs 0 clicks if the live settings summary button already displays `${sec}s` + `9:16`.
 */
async function setExactSceneDuration(page, durationSec, { model = 'Omni 1.2 Flash' } = {}) {
  const sec = Math.round(Number(durationSec));
  if (!Number.isInteger(sec) || sec < 1) {
    throw Object.assign(new Error(`Duración de escena inválida para Flow: ${durationSec}s`), {
      code: 'FLOW_DURATION_UNAVAILABLE',
      requestedDurationSec: durationSec,
    });
  }

  await dismissOverlays(page);

  const summaryCheck = await page.evaluate((desiredSec) => {
    const box = document.querySelector('flow-prompt-box');
    if (!box) return { isLive: false, matchesExact: false };
    const btn = box.querySelector('button[aria-label*="configuración" i], button[aria-label*="settings" i]');
    const txt = (btn?.innerText || btn?.textContent || '').replace(/\s+/g, ' ').trim();
    const low = txt.toLowerCase();
    const has916 = !low.includes('crop_16_9') && (low.includes('crop_9_16') || low.includes('9:16'));
    const secMatches = Array.from(txt.matchAll(/\b(\d{1,2})\s*s\b/gi)).map((m) => Number(m[1]));
    return {
      isLive: true,
      text: txt,
      matchesExact: Boolean(has916 && secMatches.length === 1 && secMatches[0] === desiredSec),
    };
  }, sec);

  if (summaryCheck.isLive && summaryCheck.matchesExact) {
    return { ok: true, observedSec: sec, skippedClick: true };
  }

  let check = { ok: false, observedSec: null };
  try {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await openSettingsPopover(page);
      const scopeSelector = await page.evaluate(() =>
        document.querySelector('.cdk-overlay-container [role="radio"]') ? '.cdk-overlay-container' : null,
      );
      await clickByMatIcon(page, ['crop_9_16', 'stay_current_portrait'], { scopeSelector, optional: true });
      check = await applyDurationInOpenSettings(page, sec);
      if (check.ok) break;
      if (attempt === 1) {
        await forceEscapeAndDismiss(page);
      }
    }
  } finally {
    await forceEscapeAndDismiss(page);
  }

  if (!check.ok) {
    throw Object.assign(
      new Error(
        `Google Flow no ofreció exactamente ${sec}s para ${model} en esta sesión. La escena se mantiene pendiente sin redondear ni truncar.`,
      ),
      { code: 'FLOW_DURATION_UNAVAILABLE', requestedDurationSec: sec },
    );
  }

  // Final verification on live composer button if it displays a duration badge
  const postBadge = await page.evaluate(() => {
    const btn = document.querySelector(
      'flow-prompt-box button[aria-label*="configuración" i], flow-prompt-box button[aria-label*="settings" i]',
    );
    if (!btn) return null;
    const txt = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
    const secMatches = Array.from(txt.matchAll(/\b(\d{1,2})\s*s\b/gi)).map((m) => Number(m[1]));
    return secMatches.length === 1 ? secMatches[0] : null;
  });
  if (postBadge !== null && postBadge !== sec) {
    throw Object.assign(
      new Error(`El resumen de configuración de Google Flow quedó en ${postBadge}s en lugar de ${sec}s.`),
      { code: 'FLOW_DURATION_UNAVAILABLE', requestedDurationSec: sec, observedDurationSec: postBadge },
    );
  }

  return { ok: true, observedSec: sec, skippedClick: false };
}

async function composerEmpty(page) {
  return evalWithHelpers(page, () => {
    const editor = findVisibleEditor();
    if (!editor) return false;
    const isTextarea = editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT';
    const txt = String((isTextarea ? editor.value : editor.innerText ?? editor.textContent) || '').trim();
    if (txt) return false;
    const hasChip = Boolean(
      document.querySelector(
        'flow-prompt-box flow-ingredient-chip, flow-prompt-box flow-character-ingredient-chip, [data-ingredient-chip], [data-character-chip], [data-mention-chip], flow-prompt-box .mention-chip, flow-prompt-box button[aria-label*="Borrar" i], flow-prompt-box button[aria-label*="Clear" i]',
      ),
    );
    return !hasChip;
  }).catch(() => false);
}

async function assertComposerEmpty(page, message = 'Se conserva el borrador de Flow. Deja el editor vacío para continuar.') {
  if (!await composerEmpty(page)) {
    throw Object.assign(new Error(message), { code: 'FLOW_COMPOSER_OCCUPIED' });
  }
}

async function assertSupportPrompt(page, body) {
  const exact = await evalWithHelpers(page, expected => {
    const editor = findVisibleEditor();
    if (!editor) return false;
    const scope = editor.closest('flow-prompt-box, [data-flow-composer], .flow-composer, form') || document;
    const attached = scope.querySelector(
      'flow-ingredient-chip, flow-character-ingredient-chip, [data-ingredient-chip], [data-character-chip], ' +
      '[data-mention-chip], .mention-chip, [data-chip-remove], [data-ingredient-id]',
    );
    const text = /^(TEXTAREA|INPUT)$/.test(editor.tagName)
      ? editor.value : editor.innerText ?? editor.textContent ?? '';
    return !attached && !editor.querySelector('[contenteditable="false"]') &&
      text.replace(/\s+/gu, ' ').trim() === expected;
  }, body.replace(/\s+/gu, ' ').trim());
  if (!exact) throw Object.assign(new Error('El plano de apoyo requiere únicamente su texto, sin ingredientes.'),
    {code: 'FLOW_PROMPT_VERIFICATION_FAILED'});
}

async function clearComposerState(page) {
  await dismissOverlays(page);
  if (await composerEmpty(page)) return;

  const clearBtn = await page.evaluate(() => {
    const b = document.querySelector(
      'flow-prompt-box button[aria-label*="Borrar" i], flow-prompt-box button[aria-label*="Clear" i]',
    );
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });
  if (clearBtn) {
    await page.clickPoint(clearBtn.x, clearBtn.y);
    await nap(page, 90);
  }

  for (let i = 0; i < 8; i++) {
    const chipClose = await page.evaluate(() => {
      const root =
        document.querySelector('flow-prompt-box, [data-flow-composer], .flow-composer, form') || document.body;
      const icons = Array.from(
        root.querySelectorAll(
          '[data-chip-remove], flow-ingredient-chip button.chip-container, flow-ingredient-chip i, flow-ingredient-chip mat-icon, flow-character-ingredient-chip button.chip-container, flow-character-ingredient-chip i, flow-character-ingredient-chip mat-icon, mat-chip button mat-icon, .ingredient-chip button mat-icon, flow-prompt-box button[aria-label="Ingrediente"]',
        ),
      );
      const closeEl = icons.find((el) => {
        const parentBtn = el.closest('button');
        if (parentBtn) {
          const aria = (parentBtn.getAttribute('aria-label') || '').toLowerCase();
          if (
            parentBtn.classList.contains('add-menu-trigger') ||
            parentBtn.getAttribute('aria-haspopup') === 'true' ||
            /\b(agregar|add)\b/i.test(aria)
          ) {
            return false;
          }
          if (/^ingrediente$/i.test(aria.trim())) return true;
        }
        return /^(close|cancel|clear)$/i.test((el.textContent || '').trim()) || el.hasAttribute('data-chip-remove');
      });
      if (!closeEl) return null;
      const btn = closeEl.closest('button') || closeEl;
      const r = btn.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    if (!chipClose) break;
    await page.clickPoint(chipClose.x, chipClose.y);
    await nap(page, 80);
  }

  const editorInfo = await evalWithHelpers(page, () => {
    const editor = findVisibleEditor();
    if (!editor) throw new Error('No se encontró el cuadro de prompt de Google Flow.');
    editor.focus();
    if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
      const proto =
        editor.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editor, '');
      else editor.value = '';
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      return { cleared: true };
    }
    const textLeft = String(editor.innerText || '').trim();
    if (textLeft && window.getSelection) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return { cleared: false };
    }
    return { cleared: true };
  });

  if (editorInfo && !editorInfo.cleared) {
    await page.pressKey('Backspace');
    await nap(page, 60);
  }
}

async function focusPromptEditor(page, { atEnd = false } = {}) {
  const center = await evalWithHelpers(page, () => {
    const editor = findVisibleEditor();
    if (!editor) return null;
    editor.scrollIntoView?.({ block: 'nearest' });
    editor.focus();
    const r = editor.getBoundingClientRect();
    return r.width > 0 && r.height > 0
      ? {
          x: r.left + Math.min(40, r.width / 2),
          y: r.top + Math.min(24, r.height / 2),
        }
      : null;
  });
  if (!center) {
    throw Object.assign(new Error('No se encontró el editor de prompt en Google Flow.'), {
      code: 'FLOW_COMPOSER_MISSING',
    });
  }
  await page.clickPoint(center.x, center.y);
  if (atEnd) {
    await evalWithHelpers(page, () => {
      const editor = findVisibleEditor();
      if (!editor) return;
      editor.focus();
      if (editor.tagName !== 'TEXTAREA' && editor.tagName !== 'INPUT' && window.getSelection) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });
  }
  await nap(page, 100);
}

async function bindSavedCharacterChip(page, mention = FLOW_PRESENTER_SPEC.characterMention, expectedName = FLOW_PRESENTER_SPEC.characterName) {
  const isNativeInput = await evalWithHelpers(page, () => {
    const editor = findVisibleEditor();
    return Boolean(editor && (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT'));
  });

  if (isNativeInput) {
    await focusPromptEditor(page);
    await page.insertText(mention);
    await evalWithHelpers(
      page,
      (m) => {
        const editor = findVisibleEditor();
        if (!editor) return;
        if (!editor.value.includes(m)) {
          editor.value = `${m}${editor.value}`;
        }
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: m, inputType: 'insertText' }));
      },
      mention,
    );

    const suggestionPoint = await waitForPage(
      page, characterControl, { role: 'option', targetName: expectedName },
      { timeoutMs: 4000, intervalMs: 120, label: `sugerencia del personaje guardado ${expectedName}` },
    ).catch(() => null);
    if (suggestionPoint) {
      await page.clickPoint(suggestionPoint.x, suggestionPoint.y);
      await nap(page, 180);
    }
  } else {
    await dismissOverlays(page);
    const option = () => waitForPage(page, characterControl, { role: 'option', targetName: expectedName },
      { timeoutMs: 2500, intervalMs: 140 }).catch(() => null);
    // Mention suggestions create both the ingredient and its editor entity.
    // The generic Add menu alone can leave only an anonymous icon.
    await focusPromptEditor(page, { atEnd: true });
    await page.insertText('@');
    let charPt = await option();
    if (!charPt) {
      await page.pressKey('Backspace').catch(() => {});
      await forceEscapeAndDismiss(page);
      if (await openCharacterMenu(page)) charPt = await option();
    }

    if (charPt) {
      await page.clickPoint(charPt.x, charPt.y);
      await nap(page, 280);
    }
    await dismissOverlays(page);
  }

  return assertSavedCharacterChip(page, expectedName);
}

async function assertSavedCharacterChip(page, expectedName = FLOW_PRESENTER_SPEC.characterName, entityId = null) {
  const found = await page.evaluate(characterControl, { role: 'bound', targetName: expectedName });
  if (!found || (entityId && found.entityId !== entityId)) {
    throw Object.assign(
      new Error(
        `No se pudo vincular el personaje guardado "${expectedName}" como chip real en Google Flow. Verifica que exista en la cuenta activa.`,
      ),
      { code: 'FLOW_CHARACTER_NOT_BOUND', characterName: expectedName },
    );
  }
  return { bound: true, characterName: expectedName, entityId: found.entityId || null };
}

// Never use a user's draft as a test bed. This path never presses Submit.
async function probeSavedCharacter(page) {
  await assertComposerEmpty(page);
  try {
    return await bindSavedCharacterChip(page);
  } finally {
    await clearComposerState(page);
    await assertComposerEmpty(page, 'Flow no confirmó el retiro de la selección temporal.');
  }
}

/**
 * Insert the full prompt in a single clean CDP Input.insertText operation
 * and verify before submission that all required substrings (including exact scene.copy) are intact.
 */
async function appendPromptText(page, promptText, { requiredSubstrings = [], diagnostics = null } = {}) {
  const cleanBody = String(promptText || '').trim();
  const modeInfo = await evalWithHelpers(page, () => {
    const editor = findVisibleEditor();
    if (!editor) throw new Error('No se encontró el cuadro de prompt de Google Flow.');
    const isTextarea = editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT';
    const rawCurrent = isTextarea ? editor.value : editor.innerText ?? editor.textContent;
    const hasExisting = Boolean(String(rawCurrent || '').trim());
    return { isTextarea, hasExisting };
  });

  if (modeInfo.isTextarea) {
    await evalWithHelpers(
      page,
      (textToAppend) => {
        const editor = findVisibleEditor();
        editor.focus();
        const current = editor.value || '';
        const next = current.trim() ? `${current.trim()}\n\n${textToAppend}` : textToAppend;
        const proto =
          editor.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(editor, next);
        else editor.value = next;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));
      },
      cleanBody,
    );
  } else {
    await focusPromptEditor(page, { atEnd: true });
    await page.insertText(modeInfo.hasExisting ? ` ${cleanBody}` : cleanBody);
  }

  await nap(page, 140);
  const readEditorText = () =>
    evalWithHelpers(page, () => {
      const editor = findVisibleEditor();
      if (!editor) return '';
      const isTextarea = editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT';
      return String((isTextarea ? editor.value : editor.innerText ?? editor.textContent) || '');
    });

  const normWs = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const findMissingSnippet = (txt) => {
    const normCurrent = normWs(txt);
    for (const snippet of requiredSubstrings) {
      const normSnippet = normWs(snippet);
      if (normSnippet && !normCurrent.includes(normSnippet)) return snippet;
    }
    return null;
  };

  let currentText = await readEditorText();
  let missingSnippet = findMissingSnippet(currentText);
  let flattenedToSingleLine = false;

  // Fallback if ProseMirror stripped/truncated multiline text at `\n` during Input.insertText
  if (missingSnippet && !modeInfo.isTextarea && /\r?\n/.test(cleanBody)) {
    flattenedToSingleLine = true;
    await evalWithHelpers(page, () => {
      const editor = findVisibleEditor();
      if (!editor) return;
      const stripNonChipChildren = (parent) => {
        for (const node of Array.from(parent.childNodes || [])) {
          if (node.nodeType === 3) {
            node.remove?.();
            continue;
          }
          if (node.nodeType !== 1) continue;
          const isDirectChip =
            node.getAttribute?.('contenteditable') === 'false' || /chip/i.test(node.tagName || '');
          if (isDirectChip) continue;
          const wrapsChip = Boolean(node.querySelector?.('[contenteditable="false"], flow-character-ingredient-chip'));
          if (wrapsChip) {
            stripNonChipChildren(node);
          } else {
            node.remove?.();
          }
        }
      };
      stripNonChipChildren(editor);
      editor.focus();
      if (window.getSelection) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });
    const singleLineBody = cleanBody.replace(/\s*\r?\n+\s*/g, ' ').trim();
    await page.insertText(` ${singleLineBody}`);
    await nap(page, 100);
    currentText = await readEditorText();
    missingSnippet = findMissingSnippet(currentText);
  }

  if (missingSnippet) {
    throw Object.assign(
      new Error(
        `La verificación pre-envío falló: el cuadro de Flow no conserva íntegro el fragmento obligatorio "${missingSnippet.slice(0, 64)}...".`,
      ),
      { code: 'FLOW_PROMPT_VERIFICATION_FAILED' },
    );
  }
  if (diagnostics && typeof diagnostics === 'object') {
    diagnostics.flattenedToSingleLine = flattenedToSingleLine;
    diagnostics.editorNewlineCount = (currentText.match(/\n/g) || []).length;
  }
  return currentText;
}

async function inspectFlowComposerCapabilities(page) {
  return page.evaluate(() => {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const visible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const composer = document.querySelector('flow-prompt-box') || document.body;
    const composerButtons = Array.from(composer.querySelectorAll('button, [role="button"], [role="tab"]'))
      .filter(visible)
      .map((el) => clean(el.getAttribute('aria-label') || el.innerText || el.textContent))
      .filter(Boolean)
      .slice(0, 40);
    const allButtons = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"]'))
      .filter(visible)
      .map((el) => clean(el.getAttribute('aria-label') || el.innerText || el.textContent))
      .filter(Boolean);
    const voiceControls = allButtons.filter((t) => /\b(voz|voces|voice|voices|audio)\b/i.test(t)).slice(0, 15);
    const editControls = allButtons.filter((t) => /\b(editar|edit|extender|extend|ampliar|reintentar|remake|regenerate)\b/i.test(t)).slice(0, 15);
    const editor = composer.querySelector('[contenteditable="true"], textarea');
    return {
      url: String(window.location.href),
      editorTag: editor ? editor.tagName : null,
      editorClass: editor ? String(editor.className || '').slice(0, 120) : null,
      composerButtons,
      voiceControls,
      editControls,
    };
  });
}

// A provider stop must take precedence over a simultaneous sign-in prompt.
function flowPageAlert(status, signal) {
  if (status === 'challenge') {
    return { code: 'FLOW_CHALLENGE_BLOCKED', message: 'Google solicita una verificación humana en Chrome.' };
  }
  if (signal) return signal;
  if (status === 'logged_out' || status === 'login_redirect') {
    return { code: 'FLOW_AUTH_REQUIRED', message: 'Google Flow requiere iniciar sesión.' };
  }
  return null;
}

async function inspectFlowAlertError(page) {
  const snap = await listVideoTilesSnapshot(page, { maxTiles: 0 });
  return flowPageAlert(snap.pageSecurityStatus, snap.signal);
}

async function waitForSubmitButtonReady(page, { timeoutMs = 6000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alertErr = await inspectFlowAlertError(page);
    if (alertErr) {
      throw Object.assign(new Error(alertErr.message), alertErr);
    }

    const pt = await page.evaluate((iconSel) => {
      const box = document.querySelector('flow-prompt-box, .flow-composer, [data-flow-composer]');
      if (!box) return null;
      const labeled = box.querySelector('button[aria-label*="Iniciar generación" i], button[aria-label="Generate" i], button[data-flow-submit]');
      const candidates = Array.from(box.querySelectorAll(iconSel))
        .filter(el => /^(arrow_forward|arrow_upward|send)$/.test((el.textContent || '').trim()))
        .map(el => el.closest('button')).filter(Boolean);
      const btn = labeled || (candidates.length === 1 ? candidates[0] : null);
      if (!btn || btn.disabled || btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') {
        return null;
      }
      const r = btn.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (document.elementFromPoint && !btn.contains(document.elementFromPoint(x, y))) return null;
      return { x, y };
    }, ICON_SELECTOR);

    if (pt) return pt;
    await nap(page, 150);
  }

  const finalAlert = await inspectFlowAlertError(page);
  if (finalAlert) {
    throw Object.assign(new Error(finalAlert.message), finalAlert);
  }
  throw Object.assign(new Error('El botón de envío en Google Flow permanece deshabilitado.'), {
    code: 'FLOW_SUBMIT_NOT_READY',
  });
}

async function listVideoTilesSnapshot(page, { maxTiles = 100 } = {}) {
  const snapshot = await page.evaluate(
    ({ limit, tileSel, iconSel, tagSource }) => {
      const sceneTag = new RegExp(tagSource, 'i');
      const href = String(window.location?.href || '');
      const host = String(window.location?.hostname || '').toLowerCase();
      const recaptchaIframes = Array.from(document.querySelectorAll('iframe[src*="recaptcha" i]'));
      const isPassiveBadge = (el) => {
        const src = String(el.getAttribute('src') || '');
        const dataSize = String(el.getAttribute('data-size') || '').toLowerCase();
        return (/\/enterprise\/anchor/i.test(src) && /[?&]size=invisible\b/i.test(src)) || dataSize === 'invisible';
      };
      const hasCaptcha =
        recaptchaIframes.some((el) => !isPassiveBadge(el)) ||
        Boolean(
          document.querySelector(
            'iframe[src*="turnstile" i], iframe[src*="hcaptcha" i], #captcha-form, .g-recaptcha, [data-captcha]',
          ),
        ) ||
        /\/sorry\/index/i.test(href);
      const onGoogleAuth =
        host.includes('accounts.google.') ||
        host.includes('gds.google.') ||
        /\/ServiceLogin|\/signin\/|\/AccountChooser|\/CheckCookie/i.test(href);

      const isLiveFlow = Boolean(document.querySelector('flow-prompt-box'));
      const rawTiles = Array.from(document.querySelectorAll(tileSel));
      const alertNodes = Array.from(
        document.querySelectorAll(
          'flow-credit-banner, [role="alert"], [role="alertdialog"], mat-snack-bar-container, simple-snack-bar, mat-dialog-container, .cdk-overlay-container [role="dialog"]',
        ),
      );
      const nonGlobal = `${tileSel}, flow-add-menu, flow-mobile-add-menu, textarea, [contenteditable="true"], [data-flow-prompt], .batch-prompt-caption`;
      const notices = alertNodes
        .filter((n) => {
          if (n.closest?.(nonGlobal) || n.querySelector?.(nonGlobal)) return false;
          if (n.closest?.('[hidden], [aria-hidden="true"]')) return false;
          if (typeof n.getBoundingClientRect !== 'function') return true;
          const r = n.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map((n) => (n.innerText || n.textContent || '').trim())
        .filter(Boolean);
      const hasAnyEditor = Boolean(document.querySelector('flow-prompt-box, textarea, [contenteditable="true"]'));
      const pageSecurityStatus = hasCaptcha
        ? 'challenge'
        : onGoogleAuth
          ? 'login_redirect'
          : !hasAnyEditor &&
              rawTiles.length === 0 &&
              /\b(sign in|iniciar sesi[oó]n|acceder)\b/i.test(String(document.body?.innerText || ''))
            ? 'logged_out'
            : 'ok';
      // A full-page outage can replace the editor. Never scan the whole gallery for warnings.
      if (!hasAnyEditor && !rawTiles.length && !notices.length) {
        notices.push(String(document.body?.innerText || '').slice(0, 1000));
      }
      if (!limit) return { pageSecurityStatus, notices, tiles: [] };

      const out = [];
      for (let domIndex = 0; domIndex < rawTiles.length && out.length < limit; domIndex += 1) {
        const el = rawTiles[domIndex];
        if (!el || typeof el.querySelector !== 'function') continue;
        if (el.querySelector('flow-character-tile') || el.querySelector('flow-image-tile')) continue;
        const icons = Array.from(el.querySelectorAll(iconSel)).map((i) => (i.textContent || '').trim());
        const lowerIcons = icons.map((x) => x.toLowerCase());
        const video = el.querySelector('video');
        const img = el.querySelector('img');
        const hasVideoNode = Boolean(el.querySelector('flow-video-tile') || video);
        const hasPlay = lowerIcons.includes('play_arrow') || lowerIcons.includes('play_circle');
        const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
        const dataPrompt = el.getAttribute?.('data-prompt') || null;
        const notice = el.querySelector('[role="alert"], [role="alertdialog"], [data-error-message]');
        const statusText = notice?.innerText || text
          .replace(String(dataPrompt || '').replace(/\s+/g, ' ').trim(), '')
          .split(sceneTag, 1)[0].split(/speaks these exact words/i, 1)[0].trim();
        const pctMatch = statusText.match(/\b(\d{1,3})\s*%/);
        const hasSpinner = Boolean(
          pctMatch ||
            /\b(en cola|queued?|generating|generando|creating|creando|processing|procesando)\b/i.test(statusText) ||
            el.querySelector('[role="progressbar"], mat-progress-spinner, mat-progress-bar, [data-generating="true"]'),
        );
        const isCharacterCard =
          !hasVideoNode &&
          !hasPlay &&
          !hasSpinner &&
          (lowerIcons.includes('accessibility_new') || /^@?personaje_ciro$/i.test(statusText));
        if (isCharacterCard) continue;
        const isPureImage =
          !hasVideoNode && !hasPlay && !hasSpinner && (lowerIcons.includes('image') || lowerIcons.includes('photo'));
        if (isPureImage) continue;

        const videoSrc = video
          ? video.currentSrc || video.getAttribute('src') || (video.querySelector('source')?.src ?? '')
          : '';
        const imgSrc = img ? img.currentSrc || img.getAttribute('src') || '' : '';
        const extractStableId = () => {
          const attrId =
            (typeof el.getAttribute === 'function' &&
              (el.getAttribute('data-tile-id') ||
                el.getAttribute('data-media-id') ||
                el.getAttribute('data-generation-id') ||
                el.getAttribute('data-item-id'))) ||
            null;
          if (attrId) return attrId;
          const mediaUrl = videoSrc || imgSrc;
          if (mediaUrl) {
            try {
              const pathStr =
                typeof URL === 'function'
                  ? new URL(mediaUrl, window.location?.href || 'https://flow.google.com').pathname
                  : String(mediaUrl);
              const m = pathStr.match(/\/asb\/([A-Za-z0-9_-]{16,})/);
              if (m) return `asb:${m[1].slice(0, 64)}`;
            } catch {}
          }
          return null;
        };
        const findCardScope = () => {
          const single = (node) => Boolean(node && typeof node.querySelectorAll === 'function' && node.querySelectorAll(tileSel).length === 1);
          const preferred = el.closest?.('.batch-container, flow-batch-item, [data-batch-id]');
          if (single(preferred)) return preferred;
          let cur = el.parentElement;
          let fallback = null;
          for (let depth = 0; depth < 6 && cur && cur !== document.body; depth += 1) {
            if (!single(cur)) break;
            fallback = cur;
            const scopeStr = String(cur.innerText || cur.textContent || '');
            if (
              /speaks these exact words|personaje_ciro|fecha de creaci[oó]n/i.test(scopeStr) || sceneTag.test(scopeStr) ||
              cur.querySelector?.('button[aria-label*="Descargar" i], button[aria-label*="Download" i], button[aria-label*="Expandir" i]')
            ) {
              return cur;
            }
            cur = cur.parentElement;
          }
          const gridTile = el.closest?.('flow-grid-tile-container');
          if (single(gridTile)) return gridTile;
          return fallback;
        };
        const tileId = extractStableId();
        const createdAt = el.getAttribute?.('data-created-at') || el.querySelector('time[data-role="created-at"]')?.getAttribute('datetime') || null;
        const promptScope = findCardScope();
        const scopedPrompt = !dataPrompt && promptScope
          ? String(promptScope.innerText || promptScope.textContent || '').replace(/\s+/g, ' ').trim()
          : null;
        const rejectionMatch = statusText.match(
          /(pol[ií]tica|policy|guidelines|infringe|violat|no se pudo generar|couldn'?t generate|unable to generate|blocked)[^.\n]*/i,
        );
        const policyForbidsRetry = /\b(no reenviar|do not resubmit|prohibited|cuenta suspendida)\b/i.test(statusText);
        const hasReadyVideo = Boolean(
          !hasSpinner &&
            !rejectionMatch &&
            (Boolean(videoSrc) ||
              (hasPlay && (!isLiveFlow || Boolean(tileId) || Boolean(imgSrc))) ||
              (typeof el.getAttribute === 'function' && el.getAttribute('data-state') === 'ready')),
        );
        out.push({
          domIndex,
          tileId,
          dataPrompt,
          createdAt,
          scopedPrompt,
          text,
          hasSpinner,
          percentText: pctMatch ? `${pctMatch[1]}%` : null,
          hasReadyVideo,
          videoSrc: videoSrc || null,
          imgSrc: imgSrc || null,
          statusText,
          policyRejected: Boolean(!hasSpinner && !hasReadyVideo && rejectionMatch),
          policyForbidsRetry,
          rejectionNotice: rejectionMatch ? rejectionMatch[0].trim() : text.slice(0, 200) || null,
        });
      }
      const vp = document.querySelector('cdk-virtual-scroll-viewport');
      return {
        pageSecurityStatus,
        projectUrl: href,
        notices,
        isLiveFlow,
        scrollHeight: vp ? Number(vp.scrollHeight || 0) : 0,
        truncated: out.length === limit && rawTiles.length > limit,
        rawTileCount: out.length,
        tiles: out,
      };
    },
    { limit: maxTiles, tileSel: TILE_SELECTOR, iconSel: ICON_SELECTOR, tagSource: SCENE_TAG.source },
  );
  // Resolve the same typed signal for the submit guard and for polling. A card
  // belongs to its own attempt, never to the whole page or a different batch.
  // Keep each notice's countdown attached to its own reason. An empty balance
  // banner must not hide a concurrent restriction on the entire session.
  const signals = Array.from(snapshot.notices, classifyFlowSignal).filter(Boolean);
  snapshot.signal = primarySignal(signals);
  snapshot.alertText = snapshot.notices.join(' | ') || null;
  delete snapshot.notices;
  snapshot.rateLimited = snapshot.signal?.code === 'FLOW_RATE_LIMITED';
  snapshot.creditExhausted = snapshot.signal?.code === 'FLOW_CREDITS_EXHAUSTED';
  for (const tile of snapshot.tiles) {
    tile.signal = tile.hasReadyVideo ? null : classifyFlowSignal(tile.statusText);
    tile.tileRateLimited = tile.signal?.code === 'FLOW_RATE_LIMITED';
    if (tile.signal) tile.policyRejected = false;
    delete tile.statusText;
  }
  return snapshot;
}

/**
 * Wait until a matching menuitem inside Google Flow's animated bottom sheet / context menu
 * stops moving (2 consecutive stable ticks + elementFromPoint hit check) and click it cleanly.
 */
async function waitStableMenuItemAndClick(page, mode, { timeoutMs = 1500, iconSelector = ICON_SELECTOR } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastPt = null;
  let stableTicks = 0;
  while (Date.now() < deadline) {
    const pt = await page.evaluate(
      ({ targetMode, iconSel }) => {
        const selector =
          targetMode === 'download'
            ? '[role="menuitem"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"], [data-radix-popper-content-wrapper] button'
            : '[role="menuitem"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"]';
        const items = Array.from(document.querySelectorAll(selector));
        const match = items.find((el) => {
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const lbl = `${el.innerText || el.textContent || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
          if (targetMode === 'redo') {
            return /instrucci[oó]n|reuse|prompt|keyboard_return/i.test(lbl);
          }
          if (targetMode === 'download') {
            if (/\b(download|descargar)\b/i.test(lbl) || lbl.includes('descargar') || lbl.includes('download')) {
              return true;
            }
            const icons = Array.from(el.querySelectorAll(iconSel)).map(
              (i) =>
                `${i.textContent || ''} ${i.getAttribute('data-mat-icon-name') || ''} ${i.getAttribute('fonticon') || ''}`,
            );
            return icons.some((ic) => /\b(download|file_download|download_for_offline|save_alt)\b/i.test(ic));
          }
          return false;
        });
        if (!match) return null;
        const r = match.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const isRealBrowser = typeof document.elementFromPoint === 'function';
        const hitOk = isRealBrowser
          ? (() => {
              const hit = document.elementFromPoint(Math.round(x), Math.round(y));
              return Boolean(hit && (hit === match || match.contains(hit)));
            })()
          : true;
        return { x, y, hitOk, isRealBrowser };
      },
      { targetMode: mode, iconSel: iconSelector },
    );

    if (pt) {
      if (!pt.isRealBrowser) {
        await page.clickPoint(pt.x, pt.y);
        return true;
      }
      const samePos = lastPt && Math.abs(pt.x - lastPt.x) <= 1 && Math.abs(pt.y - lastPt.y) <= 1;
      stableTicks = samePos && pt.hitOk ? stableTicks + 1 : 0;
      lastPt = pt;
      if (stableTicks >= 2 && pt.hitOk) {
        await page.clickPoint(pt.x, pt.y);
        return true;
      }
    } else {
      lastPt = null;
      stableTicks = 0;
    }
    await nap(page, 50);
  }
  return false;
}

/**
 * Read the creation prompt / scene tag of a generated video tile:
 * 1) Fast path (~2ms): read an unambiguous scene tag directly from the tile's single-card wrapper DOM.
 * 2) Fallback: click Flow's "Volver a usar la instrucción" (`redo`) button or stabilized context-menu item.
 */
async function readVideoTilePrompt(page, { tileId = null, domIndex = 0 } = {}) {
  const quickCheck = await evalWithHelpers(
    page,
    ({ tileSel, tid, idx }) => {
      const tile = resolveVideoTile({ tileSel, tid, idx });
      if (!tile) return { found: false };
      tile.scrollIntoView?.({ block: 'center', inline: 'nearest' });
      const attrPrompt = tile.getAttribute?.('data-prompt');
      if (attrPrompt) {
        return { found: true, directPrompt: String(attrPrompt), isLive: Boolean(document.querySelector('flow-prompt-box')) };
      }
      const isLive = Boolean(document.querySelector('flow-prompt-box'));
      if (!isLive) {
        return { found: true, directPrompt: String(tile.innerText || tile.textContent || '').trim(), isLive: false };
      }

      // Fast direct-DOM read (~2ms): in Flow 800x1000, single-tile .batch-container cards show the prompt right below the tile
      const cardScope = findSingleTileCardScope(tile, tileSel);
      if (cardScope && typeof cardScope.querySelectorAll === 'function') {
        const tilesInScope = cardScope.querySelectorAll(tileSel).length;
        if (tilesInScope === 1) {
          const scopeText = String(cardScope.innerText || cardScope.textContent || '').replace(/\s+/g, ' ').trim();
          const tagMatches = Array.from(scopeText.matchAll(sceneTag));
          const uniqueScenes = new Set(tagMatches.map((m) => Number(m[1])));
          if (uniqueScenes.size === 1 || (!uniqueScenes.size && /speaks these exact words|personaje_ciro/i.test(scopeText))) {
            return { found: true, directPrompt: scopeText, isLive: true, fastDomHit: true };
          }
        }
      }

      const actionScope = cardScope || tile;
      const redoBtn =
        actionScope.querySelector(
          'button[aria-label*="instrucción" i], button[aria-label*="Reuse" i], button[aria-label*="prompt" i]',
        ) ||
        Array.from(actionScope.querySelectorAll('button')).find((b) =>
          /\b(redo|undo|keyboard_return)\b/i.test(b.innerText || b.textContent || ''),
        );
      if (redoBtn && typeof redoBtn.click === 'function') {
        redoBtn.click();
        return { found: true, clickedRedo: true, isLive: true };
      }
      const safePt = computeSafeTileClickPoint(tile);
      return {
        found: true,
        clickedRedo: false,
        isLive: true,
        center: safePt,
        fallbackText: String(tile.innerText || tile.textContent || '').trim(),
      };
    },
    { tileSel: TILE_SELECTOR, tid: tileId, idx: domIndex },
  );

  if (!quickCheck?.found) return '';
  if (typeof quickCheck.directPrompt === 'string') return quickCheck.directPrompt;

  if (!quickCheck.clickedRedo && quickCheck.center) {
    const px = Math.round(quickCheck.center.x);
    const py = Math.round(quickCheck.center.y);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: px,
      y: py,
      button: 'right',
      clickCount: 1,
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: px,
      y: py,
      button: 'right',
      clickCount: 1,
    });
    const clickedRedoFromMenu = await waitStableMenuItemAndClick(page, 'redo', { timeoutMs: 1400 });
    if (!clickedRedoFromMenu) {
      await forceEscapeAndDismiss(page);
      return quickCheck.fallbackText || '';
    }
  }

  // Wait until full restored prompt (not just an intermediate chip label like "Personaje_Ciro") is populated
  const readDeadline = Date.now() + 1800;
  let restoredText = '';
  while (Date.now() < readDeadline) {
    restoredText = await evalWithHelpers(page, () => {
      const editor = findVisibleEditor();
      if (!editor) return '';
      const isTextarea = editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT';
      return String((isTextarea ? editor.value : editor.innerText ?? editor.textContent) || '').trim();
    });
    if (restoredText.match(SCENE_TAG) || /Dialogue:/i.test(restoredText) || restoredText.length >= 40) {
      break;
    }
    await nap(page, 50);
  }
  // Single fast click on Flow's Clear button (~60ms vs 450ms full clearComposerState)
  const fastClearPt = await page.evaluate(() => {
    const b = document.querySelector(
      'flow-prompt-box button[aria-label*="Borrar" i], flow-prompt-box button[aria-label*="Clear" i]',
    );
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });
  if (fastClearPt) {
    await page.clickPoint(fastClearPt.x, fastClearPt.y);
    await nap(page, 50);
  }
  return restoredText || quickCheck.fallbackText || '';
}

/**
 * Scrolls the entire Google Flow `cdk-virtual-scroll-viewport` (when present) and returns
 * every stable `tileId` currently present in the project, resetting scroll back to top.
 */
async function scanAllProjectTileIds(page, { maxViews = 40, stepSleepMs = 120 } = {}) {
  const seenIds = new Set();
  let anyTruncated = false;
  let finishedScroll = false;

  const firstSnap = await listVideoTilesSnapshot(page, { maxTiles: 100 });
  anyTruncated ||= Boolean(firstSnap?.truncated);
  for (const tile of firstSnap?.tiles || []) {
    if (tile?.tileId) seenIds.add(tile.tileId);
  }
  if (!firstSnap?.scrollHeight) {
    return { tileIds: [...seenIds], fullyScanned: !anyTruncated, lastSnapshot: firstSnap };
  }

  await page.evaluate(() => {
    const vp = document.querySelector('cdk-virtual-scroll-viewport');
    if (vp) {
      vp.scrollTop = 0;
      vp.dispatchEvent(new Event('scroll'));
    }
  }).catch(() => {});

  let lastSnapshot = firstSnap;
  for (let view = 0; view < maxViews; view += 1) {
    if (view > 0) {
      const snap = await listVideoTilesSnapshot(page, { maxTiles: 100 });
      lastSnapshot = snap;
      anyTruncated ||= Boolean(snap?.truncated);
      for (const tile of snap?.tiles || []) {
        if (tile?.tileId) seenIds.add(tile.tileId);
      }
    }
    const scrolled = await page.evaluate(() => {
      const vp = document.querySelector('cdk-virtual-scroll-viewport');
      if (!vp || vp.scrollHeight <= vp.clientHeight) return false;
      const before = vp.scrollTop;
      vp.scrollTop = Math.min(
        vp.scrollHeight - vp.clientHeight,
        before + Math.max(240, vp.clientHeight * 0.85),
      );
      vp.dispatchEvent(new Event('scroll'));
      return vp.scrollTop > before + 2;
    }).catch(() => false);
    if (!scrolled) {
      finishedScroll = true;
      break;
    }
    await nap(page, stepSleepMs);
  }

  await page.evaluate(() => {
    const vp = document.querySelector('cdk-virtual-scroll-viewport');
    if (vp) {
      vp.scrollTop = 0;
      vp.dispatchEvent(new Event('scroll'));
    }
  }).catch(() => {});

  return {
    tileIds: [...seenIds],
    fullyScanned: finishedScroll && !anyTruncated,
    lastSnapshot,
  };
}

/**
 * Gate 2A full-prompt reader:
 * - Returns `data-prompt` directly when present, or tile text in non-live mock DOM (`!isLive`).
 * - In live Google Flow (`.batch-container` without `data-prompt`), NEVER short-circuits on truncated `scopedPrompt`:
 *   requires an empty editor before `redo`, extracts the full restored prompt excluding chip nodes,
 *   and clears only the prompt restored by this operation.
 */
async function readFullRestoredTilePrompt(page, { tileId, scopedPrompt, createdAt } = {}) {
  const identity = { tileSel: TILE_SELECTOR, tid: tileId, cardPrompt: scopedPrompt, createdAt, strict: true };
  const preCheck = await evalWithHelpers(
    page,
    (ref) => {
      const tile = resolveVideoTile(ref);
      if (!tile) return { found: false };
      tile.scrollIntoView?.({ block: 'center', inline: 'nearest' });
      const attrPrompt = tile.getAttribute?.('data-prompt');
      const isLive = Boolean(document.querySelector('flow-prompt-box'));
      if (attrPrompt) {
        return { found: true, directPrompt: String(attrPrompt), isLive };
      }
      if (!isLive) {
        return { found: true, directPrompt: String(tile.innerText || tile.textContent || '').trim(), isLive: false };
      }
      return { found: true, isLive: true };
    },
    identity,
  );

  if (!preCheck?.found) return '';
  if (typeof preCheck.directPrompt === 'string') return preCheck.directPrompt;

  await assertComposerEmpty(page);
  let restored = false;
  try {
    const triggerRes = await evalWithHelpers(
      page,
      (ref) => {
        const tile = resolveVideoTile(ref);
        if (!tile) return { found: false };
        tile.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        const cardScope = findSingleTileCardScope(tile, ref.tileSel);
        const actionScope = cardScope || tile;
        const redoBtn =
          actionScope.querySelector?.(
            'button[aria-label*="instrucción" i], button[aria-label*="Reuse" i], button[aria-label*="prompt" i]',
          ) ||
          Array.from(actionScope.querySelectorAll?.('button') || []).find((b) =>
            /\b(redo|undo|keyboard_return)\b/i.test(b.innerText || b.textContent || ''),
          );
        if (redoBtn && typeof redoBtn.click === 'function') {
          redoBtn.click();
          return { found: true, clickedRedo: true };
        }
        return { found: true, clickedRedo: false, center: computeSafeTileClickPoint(tile) };
      },
      identity,
    );

    if (!triggerRes?.found) return '';

    if (!triggerRes.clickedRedo) {
      if (!triggerRes.center) return '';
      const px = Math.round(triggerRes.center.x);
      const py = Math.round(triggerRes.center.y);
      await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: px,
        y: py,
        button: 'right',
        clickCount: 1,
      });
      await page.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: px,
        y: py,
        button: 'right',
        clickCount: 1,
      });
      const clickedRedoFromMenu = await waitStableMenuItemAndClick(page, 'redo', { timeoutMs: 1400 });
      if (!clickedRedoFromMenu) {
        await forceEscapeAndDismiss(page);
        return '';
      }
    }

    restored = true;
    const readDeadline = Date.now() + 1800;
    let restoredText = '';
    while (Date.now() < readDeadline) {
      const previousText = restoredText;
      restoredText = await evalWithHelpers(page, () => {
        const editor = findVisibleEditor();
        if (!editor) return '';
        if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
          return String(editor.value || '').trim();
        }
        const isChipNode = (node) => {
          if (!node || typeof node.tagName !== 'string') return false;
          const tag = node.tagName.toLowerCase();
          return (
            tag === 'flow-character-ingredient-chip' ||
            /chip/i.test(tag) ||
            node.getAttribute?.('contenteditable') === 'false' ||
            node.hasAttribute?.('data-character-chip') ||
            node.hasAttribute?.('data-ingredient-chip')
          );
        };
        if (editor.childNodes && editor.childNodes.length > 0) {
          const parts = [];
          const walkDom = (node) => {
            if (!node) return;
            if (node.nodeType === 3) {
              parts.push(node.nodeValue || '');
              return;
            }
            if (node.nodeType !== 1 || isChipNode(node)) return;
            for (const child of Array.from(node.childNodes || [])) walkDom(child);
          };
          walkDom(editor);
          return parts.join(' ').replace(/\s+/g, ' ').trim();
        }
        if (Array.isArray(editor.children) && editor.children.length > 0) {
          const parts = [];
          const walkMock = (el) => {
            if (!el || isChipNode(el)) return;
            if (Array.isArray(el.children) && el.children.length > 0) {
              for (const ch of el.children) walkMock(ch);
            } else {
              parts.push(String(el.textContent || ''));
            }
          };
          walkMock(editor);
          return parts.join(' ').replace(/\s+/g, ' ').trim();
        }
        return String(editor.innerText ?? editor.textContent ?? '').replace(/\s+/g, ' ').trim();
      });
      // The scene tag now arrives first. Wait for the restored text to settle
      // before comparing the full digest, even when the prefix already matches.
      if (restoredText && restoredText === previousText) break;
      await nap(page, 50);
    }
    return restoredText || '';
  } finally {
    if (restored) await clearComposerState(page).catch(() => {});
  }
}

async function click720pSubmenuIfPresent(page, { isDownloadStarted = null } = {}) {
  const deadline = Date.now() + 260;
  while (Date.now() < deadline) {
    if (typeof isDownloadStarted === 'function' && isDownloadStarted()) return;
    const subPt = await page.evaluate(() => {
      const items = Array.from(
        document.querySelectorAll(
          '[role="menuitem"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"], [data-radix-popper-content-wrapper] button',
        ),
      );
      const match = items.find((el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const txt = `${el.innerText || el.textContent || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
        return txt.includes('720p') || txt.includes('tamaño original') || txt.includes('original size');
      });
      if (!match) return null;
      const r = match.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (subPt) {
      await page.clickPoint(subPt.x, subPt.y);
      return;
    }
    await nap(page, 40);
  }
}

async function clickDownloadMenuItem(page, timeoutMs = 1500, { isDownloadStarted = null } = {}) {
  const clicked = await waitStableMenuItemAndClick(page, 'download', { timeoutMs });
  if (!clicked) return false;
  await click720pSubmenuIfPresent(page, { isDownloadStarted });
  return true;
}

async function triggerTile720pDownload(
  page,
  { domIndex = 0, tileId = null, isDownloadStarted = null, strictIdentity = false, cardPrompt = null, createdAt = null } = {},
) {
  const identity = { tileSel: TILE_SELECTOR, idx: domIndex, tid: tileId, strict: strictIdentity, cardPrompt, createdAt };
  const tileMeta = await evalWithHelpers(
    page,
    (ref) => {
      const tile = resolveVideoTile(ref);
      if (!tile) return null;
      tile.scrollIntoView?.({ block: 'center', inline: 'nearest' });
      const vid = tile.querySelector('video');
      const targetEl = vid && vid.getBoundingClientRect().width > 0 ? vid : tile;
      const safePt = computeSafeTileClickPoint(tile, targetEl);
      return {
        isLive: Boolean(document.querySelector('flow-prompt-box')),
        resolvedTileId: extractTileStableId(tile),
        center: safePt,
      };
    },
    identity,
  );

  if (!tileMeta) {
    throw Object.assign(new Error('No se encontró la tarjeta de video generada en Google Flow.'), {
      code: 'FLOW_SELECTOR_NOT_FOUND',
    });
  }

  // On Live Google Flow, right-click context menu directly opens "Descargar" safely above flow-prompt-box
  if (tileMeta.isLive && tileMeta.center) {
    const px = Math.round(tileMeta.center.x);
    const py = Math.round(tileMeta.center.y);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: px,
      y: py,
      button: 'right',
      clickCount: 1,
      ...(tileMeta.resolvedTileId ? { _mockTileId: tileMeta.resolvedTileId } : {}),
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: px,
      y: py,
      button: 'right',
      clickCount: 1,
    });
    const clickedFromCtx = await clickDownloadMenuItem(page, 1400, { isDownloadStarted });
    if (clickedFromCtx) return;
    await forceEscapeAndDismiss(page);
  }

  // Fallback 1: Direct download button/icon on target tile or enclosing single-tile card (.batch-container)
  const directPt = await evalWithHelpers(page,
    (ref, iconSel) => {
      const tile = resolveVideoTile(ref);
      if (!tile) return null;
      const scope = findSingleTileCardScope(tile, ref.tileSel) || tile;

      const ariaBtn = Array.from(scope.querySelectorAll('button, a, [role="button"]')).find((el) => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const lbl = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.toLowerCase();
        return /\b(descargar|download)\b/i.test(lbl) || el.hasAttribute('download');
      });
      if (ariaBtn) {
        const r = ariaBtn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }

      const icons = Array.from(scope.querySelectorAll(iconSel));
      const dlIcon = icons.find((el) => {
        const t = `${el.textContent || ''} ${el.getAttribute('data-mat-icon-name') || ''} ${el.getAttribute('fonticon') || ''}`.trim();
        return /\b(download|file_download|download_for_offline|save_alt)\b/i.test(t);
      });
      if (!dlIcon) return null;
      const clickable = dlIcon.closest('button, a, [role="button"], [role="menuitem"]') || dlIcon;
      const r = clickable.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    },
    identity, ICON_SELECTOR,
  );

  if (directPt) {
    await page.clickPoint(directPt.x, directPt.y);
    await click720pSubmenuIfPresent(page, { isDownloadStarted });
    return;
  }

  // Fallback 2: Options menu button (more_vert / more_horiz) on target tile
  const morePt = await evalWithHelpers(page,
    (ref, iconSel) => {
      const tile = resolveVideoTile(ref);
      if (!tile) return null;
      const buttons = Array.from(tile.querySelectorAll('button, [role="button"]'));
      const match = buttons.find((b) => {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const lbl = `${b.innerText || b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.toLowerCase();
        if (/more_vert|more_horiz|m[aá]s opciones|more options|opciones/i.test(lbl)) return true;
        const icons = Array.from(b.querySelectorAll(iconSel)).map(
          (i) => `${i.textContent || ''} ${i.getAttribute('data-mat-icon-name') || ''} ${i.getAttribute('fonticon') || ''}`,
        );
        return icons.some((ic) => /\b(more_vert|more_horiz)\b/i.test(ic));
      });
      if (!match) return null;
      const r = match.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    identity, ICON_SELECTOR,
  );

  if (morePt) {
    await page.clickPoint(morePt.x, morePt.y);
    const clickedFromMore = await clickDownloadMenuItem(page, 1200, { isDownloadStarted });
    if (clickedFromMore) return;
    await forceEscapeAndDismiss(page);
  }

  // Fallback 3 (non-live): Right-click context menu on tile center
  if (!tileMeta.isLive && tileMeta.center) {
    const px = Math.round(tileMeta.center.x);
    const py = Math.round(tileMeta.center.y);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: px,
      y: py,
      button: 'right',
      clickCount: 1,
    });
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: px,
      y: py,
      button: 'right',
      clickCount: 1,
    });
    const clickedFromCtx = await clickDownloadMenuItem(page, 1200, { isDownloadStarted });
    if (clickedFromCtx) return;
  }

  throw Object.assign(
    new Error('No se encontró el botón ni opción de menú Descargar/Download en la tarjeta de Google Flow.'),
    { code: 'FLOW_SELECTOR_NOT_FOUND' },
  );
}

async function tryAuthenticatedVideoSrcFallback(page, { domIndex, tileId, strictIdentity, cardPrompt, createdAt }, downloadDir) {
  const videoSrc = await evalWithHelpers(page,
      (ref) => {
        const tile = resolveVideoTile(ref);
        const vid = tile?.querySelector?.('video');
        return vid ? vid.currentSrc || vid.getAttribute('src') || (vid.querySelector('source')?.src ?? '') : '';
      },
      { tileSel: TILE_SELECTOR, idx: domIndex, tid: tileId, strict: strictIdentity, cardPrompt, createdAt },
    )
    .catch(() => '');

  if (!videoSrc || !/^(https?:|blob:)/i.test(videoSrc)) return null;

  const base64Data = await page
    .evaluate(async (src) => {
      if (typeof fetch !== 'function') return null;
      const resp = await fetch(src, { credentials: 'include' });
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      if (!buf || buf.byteLength < 64 || buf.byteLength > 80 * 1024 * 1024) return null;
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunkSize = 32768;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return btoa(binary);
    }, videoSrc)
    .catch(() => null);

  if (typeof base64Data !== 'string' || !base64Data) return null;
  fs.mkdirSync(downloadDir, { recursive: true });
  const dest = path.join(downloadDir, `flow-src-${crypto.randomUUID()}.mp4`);
  fs.writeFileSync(dest, Buffer.from(base64Data, 'base64'));
  return { filePath: dest, suggestedFilename: path.basename(dest) };
}

async function downloadTopVideoTileMp4(
  page,
  { domIndex = 0, tileId = null, downloadDir, watchdogTimeoutMs = 45000, strictIdentity = false,
    cardPrompt = null, createdAt = null, validateDownload = assertValidMp4File } = {},
) {
  const isLiveFlow = await page.evaluate(() => Boolean(document.querySelector('flow-prompt-box')));
  const maxDownloadTries = isLiveFlow ? 3 : 1;
  const attemptTimeoutMs = isLiveFlow ? watchdogTimeoutMs : 90000;
  let downloaded = null;
  let lastDlErr = null;
  const ref = { domIndex, tileId, strictIdentity, cardPrompt, createdAt };

  try {
    for (let dlTry = 1; dlTry <= maxDownloadTries; dlTry += 1) {
      try {
        downloaded = await page.awaitDownload(
          (dlCtx) => triggerTile720pDownload(page, { ...ref, isDownloadStarted: dlCtx?.isDownloadStarted || null }),
          downloadDir,
          { timeoutMs: attemptTimeoutMs },
        );
        validateDownload(downloaded.filePath);
        break;
      } catch (err) {
        if (downloaded?.filePath) fs.rmSync(downloaded.filePath, { force: true });
        downloaded = null;
        if (!['FLOW_DOWNLOAD_FAILED', 'FLOW_INVALID_CONTAINER', 'FLOW_SELECTOR_NOT_FOUND'].includes(err.code)) throw err;
        lastDlErr = err;
        await forceEscapeAndDismiss(page);
      }
      if (dlTry < maxDownloadTries) {
        await nap(page, 350);
      }
    }

    if (!downloaded) {
      downloaded = await tryAuthenticatedVideoSrcFallback(page, ref, downloadDir);
      if (downloaded) {
        try { validateDownload(downloaded.filePath); }
        catch (error) { fs.rmSync(downloaded.filePath, { force: true }); throw error; }
      }
    }
    if (!downloaded) {
      if (lastDlErr?.code === 'FLOW_INVALID_CONTAINER') throw lastDlErr;
      throw Object.assign(new Error('Se agotaron los intentos de descarga de la tarjeta de Flow.', { cause: lastDlErr }), { code: 'FLOW_DOWNLOAD_FAILED' });
    }

    let mp4FilePath = downloaded.filePath;
    if (!mp4FilePath.toLowerCase().endsWith('.mp4')) {
      mp4FilePath = `${downloaded.filePath}.mp4`;
      fs.renameSync(downloaded.filePath, mp4FilePath);
    }
    const remoteUrl = await page.evaluate(() => String(window.location.href));
    return {
      filePath: mp4FilePath,
      suggestedFilename: downloaded.suggestedFilename,
      remoteUrl,
    };
  } finally {
    await dismissOverlays(page);
  }
}

async function waitForFlowProjectHydrated(page, { timeoutMs = 20000, gridWaitMs = 10000 } = {}) {
  if (typeof page.setNarrowViewport === 'function') {
    await page.setNarrowViewport(800, 1000).catch(() => {});
  }
  const hasProjectUi = () => {
    const isVis = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    if (document.querySelector('flow-tile-container, [data-tile-id], flow-grid-tile-container, .video-tile, video')) {
      return true;
    }
    const box = document.querySelector('flow-prompt-box [contenteditable="true"][role="textbox"]');
    if (isVis(box)) return true;
    const legacy = document.querySelector('textarea[data-flow-prompt], .flow-composer textarea');
    return isVis(legacy);
  };
  await waitForPage(page, hasProjectUi, null, {
    timeoutMs,
    label: 'proyecto de Google Flow para recuperación',
  }).catch(() => null);

  if (gridWaitMs > 0) {
    const hasTiles = () =>
      Boolean(
        document.querySelector(
          'flow-tile-container img[src*="/asb/"], flow-tile-container video, [data-tile-id], .video-tile, flow-grid-tile-container',
        ),
      );
    await waitForPage(page, hasTiles, null, {
      timeoutMs: gridWaitMs,
      intervalMs: 250,
      label: 'cuadrícula de tarjetas de Google Flow',
    }).catch(() => null);
  }
}

module.exports = {
  FLOW_BASE_URL,
  FLOW_LOGIN_URL,
  dismissOverlays,
  forceEscapeAndDismiss,
  openSettingsPopover,
  inspectPageSecurityAndAccount,
  isFlowWorkspaceUrl,
  verifyActiveAccount,
  projectContainsSavedCharacter,
  ensureDedicatedFlowProject,
  waitForFlowProjectHydrated,
  setupSessionVideoMode,
  inspectVideoConfiguration,
  configureVideoComposer: setupSessionVideoMode,
  setExactSceneDuration,
  clearComposerState,
  bindSavedCharacterChip,
  assertComposerEmpty,
  assertSupportPrompt,
  probeSavedCharacter,
  assertSavedCharacterChip,
  appendPromptText,
  inspectFlowComposerCapabilities,
  flowPageAlert,
  inspectFlowAlertError,
  waitForSubmitButtonReady,
  listVideoTilesSnapshot,
  scanAllProjectTileIds,
  readVideoTilePrompt,
  readFullRestoredTilePrompt,
  downloadTopVideoTileMp4,
  downloadVideoTileMp4: downloadTopVideoTileMp4,
};
