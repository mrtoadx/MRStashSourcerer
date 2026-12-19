// ==UserScript==
// @name         MRStash Sourcerer
// @namespace    mrstash.userscripts
// @version      1.0.0
// @description  Select text on any page to search your Stash library for it, and get per-thumbnail "Send to JDownloader" buttons on sites you add rules for.
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @connect      *
// @run-at       document-idle
// @noframes
// ==/UserScript==

/*
 * Two features:
 *
 *  1. Library search. Select text on any page and a small "Search scenes" bubble appears next to
 *     the selection. Clicking it opens your Stash search (search.urlTemplate, {q} = the selection).
 *     Also in the Tampermonkey menu: "Search scenes for selection".
 *
 *  2. Send to JDownloader. On pages matched by a rule (jd.rules), every thumbnail/card matched by
 *     the rule's thumbnailSelector gets a round "+" button. Clicking it POSTs the card's link(s) to
 *     JDownloader's Click'n'Load endpoint (<jd.host>/flash/add).
 *
 * Settings: Tampermonkey menu -> "Sourcerer settings", or Alt+Shift+O on any page. They're stored
 * with GM_setValue, so they're shared by every site, and open tabs pick up rule changes live.
 *
 * Network: JD is usually a plain-http LAN address. Pages served over https can't fetch() it
 * (mixed content + CORS), so sends go through GM_xmlhttpRequest. Without GM_xmlhttpRequest the
 * script falls back to a no-cors fetch(), which only works on http pages and can't see the result.
 */

(function () {
  'use strict';

  const STORE_KEY = 'sourcerer:config:v1';
  const P = 'sourcerer'; // CSS class / data attribute prefix

  // ── GM feature detection (lets the script degrade outside Tampermonkey) ──
  const gm = {
    xhr: typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : null,
    get: typeof GM_getValue === 'function' ? GM_getValue : null,
    set: typeof GM_setValue === 'function' ? GM_setValue : null,
    onChange: typeof GM_addValueChangeListener === 'function' ? GM_addValueChangeListener : null,
    menu: typeof GM_registerMenuCommand === 'function' ? GM_registerMenuCommand : null,
  };

  // ── Defaults ────────────────────────────────────────────────────────
  const DEFAULTS = {
    search: {
      // {q} is replaced with the URL-encoded selection; without {q} the selection is appended.
      urlTemplate: 'http://terropox:9999/scenes?q={q}',
      openInNewTab: true,
      // %s shows (a shortened copy of) the selected text.
      buttonLabel: 'Search scenes for "%s"',
      selectionButton: true,
    },
    jd: {
      host: 'http://192.168.1.123:9666',
      rules: [
        {
          name: 'Def',
          enabled: true,
          match: '^https?://(www\\.)?xyz\\.(net|com)/',
          thumbnailSelector: '.post_el_small',
          urlExtractor: {
            type: 'querySelectorAll_attr',
            selector: 'a.extlink',
            attribute: 'href',
            labelFrom: 'parent_text',
            preferQuality: true,
          },
          packageNameTemplate: '{thumbAttr:a.post_time@title}',
          position: 'tr',
          hoverOnly: false,
        },
      ],
    },
  };

  const clone = (o) => JSON.parse(JSON.stringify(o));

  function normalize(stored) {
    const s = (stored && typeof stored === 'object') ? stored : {};
    return {
      search: Object.assign({}, DEFAULTS.search, s.search || {}),
      jd: Object.assign({}, clone(DEFAULTS.jd), s.jd || {}),
    };
  }

  function readStored() {
    try {
      if (gm.get) return gm.get(STORE_KEY, null);
      return JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    } catch (e) { return null; }
  }

  function writeStored(cfg) {
    if (gm.set) gm.set(STORE_KEY, cfg);
    else { try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) {} }
  }

  let config = normalize(readStored());

  // ── HTTP (GM_xmlhttpRequest, else no-cors fetch) ────────────────────
  function request(method, url, headers, body) {
    if (gm.xhr) {
      return new Promise((resolve, reject) => {
        gm.xhr({
          method, url, headers, data: body, timeout: 15000,
          onload: (r) => resolve({ status: r.status }),
          onerror: () => reject(new Error('unreachable')),
          ontimeout: () => reject(new Error('timed out')),
        });
      });
    }
    return fetch(url, { method, headers, body, mode: 'no-cors' })
      .then((r) => ({ status: r.type === 'opaque' ? 0 : r.status }));
  }

  const jdHost = () => (config.jd.host || '').replace(/\/+$/, '');

  async function jdSend({ urls, source, packageName }) {
    const host = jdHost();
    if (!host) return { ok: false, error: 'no JD host configured' };
    const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
    if (!list.length) return { ok: false, error: 'no urls' };
    const body = new URLSearchParams();
    body.set('urls', list.join('\n'));
    body.set('source', source || '');
    body.set('referer', source || '');
    if (packageName) body.set('package', packageName);
    try {
      const r = await request('POST', host + '/flash/add',
        { 'Content-Type': 'application/x-www-form-urlencoded' }, body.toString());
      // 0 = opaque no-cors response: sent, result unknown.
      if (r.status === 0 || (r.status >= 200 && r.status < 400)) return { ok: true, unconfirmed: r.status === 0 };
      return { ok: false, error: 'HTTP ' + r.status };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'unreachable' };
    }
  }

  async function jdTest(host) {
    host = (host || '').replace(/\/+$/, '');
    if (!host) return { ok: false, error: 'no host' };
    try {
      const r = await request('GET', host + '/', {}, undefined);
      return { ok: true, status: r.status };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'refused' };
    }
  }

  // ── Styles ──────────────────────────────────────────────────────────
  // Buttons live inside the page's cards, so they use page-level CSS. Everything else (selection
  // bubble, toast, settings) lives in a shadow root so the site's CSS can't touch it.
  const PAGE_CSS = `
.${P}-btn {
  all: unset; box-sizing: border-box;
  position: absolute; min-width: 28px; height: 28px; border-radius: 14px;
  border: none; cursor: pointer; display: flex; align-items: center;
  justify-content: center; padding: 0 8px; margin: 0; gap: 4px;
  box-shadow: 0 2px 6px rgba(0,0,0,0.35); z-index: 2147483646;
  transition: transform 0.1s, background 0.15s, opacity 0.15s; color: #fff;
  font: 600 11px/1 system-ui, sans-serif;
  pointer-events: auto;
}
.${P}-btn:hover  { transform: scale(1.1); }
.${P}-btn:active { transform: scale(0.95); }
.${P}-btn svg    { width: 16px; height: 16px; display: block; }
.${P}-btn .${P}-count { font-size: 11px; font-weight: 700; }
.${P}-pos-tr { top: 6px; right: 6px; }
.${P}-pos-tl { top: 6px; left: 6px; }
.${P}-pos-br { bottom: 6px; right: 6px; }
.${P}-pos-bl { bottom: 6px; left: 6px; }
.${P}-state-idle    { background: #2ecc71; }
.${P}-state-idle:hover { background: #27ae60; }
.${P}-state-sending { background: #3498db; cursor: wait; }
.${P}-state-sent    { background: #16a085; cursor: default; }
.${P}-state-error   { background: #e74c3c; }
.${P}-hover-only { opacity: 0; }
[data-${P}-host]:hover .${P}-hover-only,
.${P}-hover-only:focus-visible,
.${P}-hover-only.${P}-state-sending,
.${P}-hover-only.${P}-state-sent,
.${P}-hover-only.${P}-state-error { opacity: 1; }
@keyframes ${P}-spin { to { transform: rotate(360deg); } }
.${P}-spin { animation: ${P}-spin 0.8s linear infinite; transform-origin: center; }
`;

  const UI_CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: system-ui, sans-serif; }
.bubble {
  position: fixed; z-index: 2147483647; display: none; max-width: 320px;
  padding: 7px 12px; border-radius: 16px; border: none; cursor: pointer;
  background: #2d6cdf; color: #fff; font: 600 13px/1.2 system-ui, sans-serif;
  box-shadow: 0 3px 10px rgba(0,0,0,0.35); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.bubble:hover { background: #2259bd; }
.bubble.show { display: block; }
.toast {
  position: fixed; z-index: 2147483647; right: 16px; bottom: 16px; max-width: 360px;
  padding: 10px 14px; border-radius: 8px; color: #fff; background: #333;
  font: 13px/1.35 system-ui, sans-serif; box-shadow: 0 3px 12px rgba(0,0,0,0.4);
  white-space: pre-wrap; display: none;
}
.toast.show { display: block; }
.toast.error { background: #b83227; }
.backdrop {
  position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,0.55);
  display: flex; align-items: flex-start; justify-content: center; overflow: auto; padding: 24px 12px;
}
.panel {
  width: min(760px, 100%); background: #1e1f22; color: #e8e8e8; border-radius: 10px;
  padding: 18px 20px; font-size: 14px; box-shadow: 0 8px 30px rgba(0,0,0,0.5);
}
h1 { font-size: 18px; margin: 0 0 12px; }
h2 { font-size: 15px; margin: 18px 0 6px; color: #9cc1ff; }
label { display: block; margin: 8px 0; }
label.check { display: flex; gap: 8px; align-items: center; }
input[type=text], textarea {
  display: block; width: 100%; margin-top: 4px; padding: 6px 8px; border-radius: 6px;
  border: 1px solid #444; background: #2b2d31; color: #eee; font: 13px ui-monospace, monospace;
}
textarea { min-height: 260px; resize: vertical; }
.hint, .sub { color: #aaa; font-size: 12px; }
code { background: #2b2d31; padding: 0 3px; border-radius: 3px; }
button.b {
  padding: 6px 12px; border-radius: 6px; border: 1px solid #555; background: #2b2d31;
  color: #eee; cursor: pointer; font-size: 13px;
}
button.b:hover { background: #36383e; }
button.primary { background: #2d6cdf; border-color: #2d6cdf; color: #fff; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
.spacer { flex: 1; }
.ok { color: #5fd38d; } .error { color: #ff7b6e; }
details pre { white-space: pre-wrap; font: 12px ui-monospace, monospace; color: #ccc; }
`;

  function addPageStyle() {
    if (document.getElementById(P + '-style')) return;
    const st = document.createElement('style');
    st.id = P + '-style';
    st.textContent = PAGE_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  let uiRoot = null;
  function ui() {
    if (uiRoot) return uiRoot;
    const host = document.createElement('div');
    host.id = P + '-ui';
    document.documentElement.appendChild(host);
    uiRoot = host.attachShadow({ mode: 'open' });
    const st = document.createElement('style');
    st.textContent = UI_CSS;
    uiRoot.appendChild(st);
    return uiRoot;
  }
  const isOurUi = (node) => !!(node && node.nodeType === 1 && node.id === P + '-ui') ||
    !!(node && node.getRootNode && node.getRootNode() === uiRoot);

  // ── Toast (replaces browser notifications) ──────────────────────────
  let toastEl = null, toastTimer = 0;
  function notify(text, isError) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      ui().appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.className = 'toast'; }, isError ? 6000 : 3000);
  }

  // ════════════════════════════════════════════════════════════════════
  //  1. Library search from the selection
  // ════════════════════════════════════════════════════════════════════
  function buildSearchUrl(template, selection) {
    const enc = encodeURIComponent(selection);
    if (template.includes('{q}')) return template.replace(/\{q\}/g, enc);
    return template + enc;
  }

  function searchFor(text) {
    const sel = (text || '').trim();
    if (!sel) { notify('Select some text first.', true); return; }
    const url = buildSearchUrl(config.search.urlTemplate || DEFAULTS.search.urlTemplate, sel);
    if (config.search.openInNewTab) window.open(url, '_blank', 'noopener');
    else location.href = url;
  }

  const MAX_SELECTION = 300;
  let bubble = null;
  let bubbleText = '';

  function currentSelection() {
    const s = window.getSelection && window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount) return null;
    if (isOurUi(s.anchorNode && (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement))) return null;
    const text = s.toString().replace(/\s+/g, ' ').trim();
    if (!text || text.length > MAX_SELECTION) return null;
    return { text, range: s.getRangeAt(0) };
  }

  function hideBubble() {
    if (bubble) bubble.className = 'bubble';
    bubbleText = '';
  }

  function updateBubble() {
    if (!config.search.selectionButton) { hideBubble(); return; }
    // Don't pop up while the user is typing in a field.
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) { hideBubble(); return; }
    const sel = currentSelection();
    if (!sel) { hideBubble(); return; }
    if (!bubble) {
      bubble = document.createElement('button');
      bubble.type = 'button';
      bubble.className = 'bubble';
      // Keep the page selection when the bubble is pressed.
      bubble.addEventListener('mousedown', (e) => e.preventDefault());
      bubble.addEventListener('pointerdown', (e) => e.preventDefault());
      bubble.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const t = bubbleText;
        hideBubble();
        searchFor(t);
      });
      ui().appendChild(bubble);
    }
    bubbleText = sel.text;
    const short = sel.text.length > 32 ? sel.text.slice(0, 30) + '…' : sel.text;
    const label = (config.search.buttonLabel || DEFAULTS.search.buttonLabel);
    bubble.textContent = '🔍 ' + (label.includes('%s') ? label.replace(/%s/g, short) : label);
    bubble.title = 'Search for: ' + sel.text;
    let rect = { left: 0, bottom: 0, top: 0 };
    try {
      const rs = sel.range.getClientRects();
      rect = rs.length ? rs[rs.length - 1] : sel.range.getBoundingClientRect();
    } catch (e) {}
    const vw = window.innerWidth || 800, vh = window.innerHeight || 600;
    let top = rect.bottom + 8;
    if (top > vh - 44) top = Math.max(4, rect.top - 40);
    const left = Math.min(Math.max(4, rect.left), Math.max(4, vw - 330));
    bubble.style.top = top + 'px';
    bubble.style.left = left + 'px';
    bubble.className = 'bubble show';
  }

  let bubbleTimer = 0;
  const scheduleBubble = () => { clearTimeout(bubbleTimer); bubbleTimer = setTimeout(updateBubble, 120); };
  document.addEventListener('mouseup', scheduleBubble, true);
  document.addEventListener('touchend', scheduleBubble, true);
  document.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') scheduleBubble(); }, true);
  document.addEventListener('selectionchange', () => {
    // Clear promptly when the selection goes away; showing waits for mouseup/keyup.
    if (bubbleText && !currentSelection()) hideBubble();
  });
  window.addEventListener('scroll', () => { if (bubbleText) scheduleBubble(); }, { passive: true, capture: true });

  // ════════════════════════════════════════════════════════════════════
  //  2. Send-to-JDownloader buttons
  // ════════════════════════════════════════════════════════════════════

  // ── Quality ranking ─────────────────────────────────────────────────
  const QUALITY_ORDER = [
    '360p', '480p', 'sd',
    '540p',
    '720p', 'hd',
    '1080p', 'fullhd', 'full_hd', 'fhd',
    '1440p', '2k',
    '2160p', '4k', 'uhd',
    '4320p', '8k',
  ];

  function qualityRank(label) {
    if (!label) return -1;
    const l = label.toLowerCase();
    let best = -1;
    QUALITY_ORDER.forEach((tag, i) => {
      const re = new RegExp('(^|[^a-z0-9])' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)', 'i');
      if (re.test(l) && i > best) best = i;
    });
    return best;
  }

  // ── Extractors ──────────────────────────────────────────────────────
  function labelForNode(node, labelFrom) {
    if (!labelFrom || labelFrom === 'parent_text') {
      return node.parentElement ? node.parentElement.textContent : node.textContent;
    }
    if (labelFrom === 'self_text') return node.textContent;
    const m = /^self_attr:(.+)$/.exec(labelFrom);
    if (m) return node.getAttribute(m[1].trim()) || '';
    return node.textContent;
  }

  const EXTRACTORS = {
    querySelector_attr(el, cfg) {
      const t = el.querySelector(cfg.selector);
      return t ? t.getAttribute(cfg.attribute || 'href') : null;
    },
    querySelectorAll_attr(el, cfg) {
      const nodes = [...el.querySelectorAll(cfg.selector)];
      if (!nodes.length) return null;
      const items = nodes.map((n) => ({
        url: n.getAttribute(cfg.attribute || 'href'),
        label: labelForNode(n, cfg.labelFrom),
      })).filter((it) => it.url);
      if (!items.length) return null;
      if (cfg.preferQuality) {
        let bestRank = -1;
        items.forEach((it) => { const r = qualityRank(it.label); if (r > bestRank) bestRank = r; });
        if (bestRank > -1) return items.filter((it) => qualityRank(it.label) === bestRank).map((it) => it.url);
      }
      return items.map((it) => it.url);
    },
    querySelector_text(el, cfg) {
      const t = el.querySelector(cfg.selector);
      return t ? t.textContent.trim() : null;
    },
    self_attr(el, cfg) {
      return el.getAttribute(cfg.attribute);
    },
    dataset(el, cfg) {
      return el.dataset[cfg.key] || null;
    },
    regex_replace(el, cfg) {
      const src = (el.querySelector(cfg.fromSelector) || el).getAttribute(cfg.fromAttribute || 'src');
      if (!src) return null;
      try {
        return src.replace(new RegExp(cfg.pattern, cfg.flags || ''), cfg.replacement);
      } catch (e) {
        console.warn('[Sourcerer] regex_replace error', e);
        return null;
      }
    },
  };

  // Relative links are resolved against the page so JD gets absolute URLs.
  function absolute(u) {
    try { return new URL(u, location.href).href; } catch (e) { return u; }
  }

  function runExtractor(el, cfg) {
    if (!cfg || !cfg.type) return null;
    const fn = EXTRACTORS[cfg.type];
    if (!fn) { console.warn('[Sourcerer] Unknown extractor type:', cfg.type); return null; }
    try {
      const out = fn(el, cfg);
      if (out == null) return null;
      const arr = (Array.isArray(out) ? out : [out]).filter(Boolean).map(absolute);
      const seen = new Set();
      const deduped = arr.filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
      return deduped.length ? deduped : null;
    } catch (e) {
      console.warn('[Sourcerer] Extractor error:', e);
      return null;
    }
  }

  // ── Template engine ─────────────────────────────────────────────────
  function applyTemplate(tmpl, extra = {}, thumb = null) {
    if (!tmpl) return '';
    return tmpl.replace(/\{([^}]+)\}/g, (m, key) => {
      const pathIdx = key.match(/^path\[(\d+)\]$/);
      if (pathIdx) {
        const parts = location.pathname.split('/').filter(Boolean);
        return parts[Number(pathIdx[1]) - 1] || '';
      }
      const thumbText = key.match(/^thumbText:(.+)$/);
      if (thumbText && thumb) {
        const el = thumb.querySelector(thumbText[1].trim());
        return el ? el.textContent.trim() : '';
      }
      const thumbAttr = key.match(/^thumbAttr:(.+)@(.+)$/);
      if (thumbAttr && thumb) {
        const el = thumb.querySelector(thumbAttr[1].trim());
        return el ? (el.getAttribute(thumbAttr[2].trim()) || '') : '';
      }
      switch (key) {
        case 'pageTitle': return document.title;
        case 'host': return location.host;
        case 'pathname': return location.pathname;
        case 'url': return extra.url || '';
        default: return m;
      }
    }).trim();
  }

  function ruleMatches(rule) {
    if (!rule || rule.enabled === false || !rule.match) return false;
    try { return new RegExp(rule.match).test(location.href); }
    catch (e) { console.warn('[Sourcerer] Bad regex in rule', rule.name, e); return false; }
  }

  // ── Sent-URL memory (per tab session) ───────────────────────────────
  const SENT_KEY = P + '.sent';
  const sentUrls = (() => {
    try { return new Set(JSON.parse(sessionStorage.getItem(SENT_KEY) || '[]')); }
    catch (e) { return new Set(); }
  })();
  const rememberSent = (u) => {
    sentUrls.add(u);
    try { sessionStorage.setItem(SENT_KEY, JSON.stringify([...sentUrls])); } catch (e) {}
  };
  const keyForUrls = (urls) => (Array.isArray(urls) ? urls : [urls]).slice().sort().join('|');

  // ── Icons / button state ────────────────────────────────────────────
  const ICONS = {
    plus:    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    spinner: `<svg class="${P}-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 3a9 9 0 1 1-9 9"/></svg>`,
    check:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg>',
    x:       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  };
  const STATES = ['idle', 'sending', 'sent', 'error'];

  function setState(btn, state, title, count) {
    btn.dataset.state = state;
    STATES.forEach((s) => btn.classList.remove(P + '-state-' + s));
    btn.classList.add(P + '-state-' + state);
    const icon = ICONS[state === 'sending' ? 'spinner' : state === 'sent' ? 'check' : state === 'error' ? 'x' : 'plus'];
    const badge = (count && count > 1 && state !== 'error') ? `<span class="${P}-count">${count}</span>` : '';
    btn.innerHTML = icon + badge;
    if (title) btn.title = title;
    btn.setAttribute('aria-label', title || 'Send to JDownloader');
  }

  // Per-thumb state. The click handler reads it at click time, so a rule edit can update a button
  // in place instead of replacing it (that would drop focus, hover and an in-flight send).
  const records = new WeakMap(); // thumb -> { btn, rule, urls, titleList, sig }

  const titleFor = (urls) => urls.length > 1
    ? 'Send ' + urls.length + ' links to JDownloader:\n' + urls.join('\n')
    : 'Send to JDownloader: ' + urls[0];
  const classFor = (rule) =>
    `${P}-btn ${P}-pos-` + (rule.position || 'tr') + (rule.hoverOnly ? ` ${P}-hover-only` : '');
  const sigFor = (rule, urls) => classFor(rule) + '\u0000' + keyForUrls(urls);
  const idleState = (rec) => (sentUrls.has(keyForUrls(rec.urls)) ? 'sent' : 'idle');

  // Buttons often sit inside an <a> card whose site code navigates on pointerdown/mousedown/click.
  // One window capture-phase listener runs before any listener the page put on document or the
  // card, stops the event there, and runs the button's action itself for clicks (mouse, touch,
  // keyboard).
  const btnActions = new WeakMap(); // button -> click action
  const GUARDED = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'touchstart', 'touchend',
    'click', 'auxclick', 'dblclick', 'contextmenu'];
  const ownButton = (t) => {
    const b = t && t.closest ? t.closest('.' + P + '-btn') : null;
    return b && btnActions.has(b) ? b : null;
  };
  GUARDED.forEach((type) => window.addEventListener(type, (e) => {
    const b = ownButton(e.target);
    if (!b) return;
    e.stopPropagation();
    e.stopImmediatePropagation();
    // Leave the down events' default alone so the button still gets :active and focus.
    if (!/(down|start)$/.test(type)) e.preventDefault();
    if (type === 'click' && !e.button) btnActions.get(b)();
  }, true));

  function attachButton(thumb, rule, urls) {
    if (thumb.hasAttribute(`data-${P}-attached`)) return;
    urls = urls || runExtractor(thumb, rule.urlExtractor);
    if (!urls || !urls.length) return;

    thumb.setAttribute(`data-${P}-attached`, '1');
    thumb.setAttribute(`data-${P}-host`, '1');
    if (getComputedStyle(thumb).position === 'static') thumb.style.position = 'relative';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = classFor(rule);
    const rec = { btn, rule, urls, titleList: titleFor(urls), sig: sigFor(rule, urls) };
    records.set(thumb, rec);
    setState(btn, idleState(rec), rec.titleList, urls.length);

    btnActions.set(btn, () => {
      if (btn.dataset.state === 'sending') return;
      const urls = rec.urls, rule = rec.rule;
      setState(btn, 'sending', 'Sending…', urls.length);
      const pkg = rule.packageNameTemplate
        ? applyTemplate(rule.packageNameTemplate, { url: urls.join(', ') }, thumb)
        : undefined;
      const backToIdle = () => {
        if (btn.dataset.state === 'error') setState(btn, idleState(rec), rec.titleList, rec.urls.length);
      };
      jdSend({ urls, source: location.href, packageName: pkg }).then((res) => {
        if (res && res.ok) {
          rememberSent(keyForUrls(urls));
          setState(btn, 'sent', 'Sent ' + urls.length + ' link(s)' + (res.unconfirmed ? ' (unconfirmed)' : ''), urls.length);
        } else {
          const err = (res && res.error) || 'error';
          setState(btn, 'error', 'Failed: ' + err, urls.length);
          notify('JDownloader send failed: ' + err, true);
          setTimeout(backToIdle, 4000);
        }
      });
    });

    thumb.appendChild(btn);
  }

  function detachButton(thumb) {
    const rec = records.get(thumb);
    records.delete(thumb);
    thumb.removeAttribute(`data-${P}-attached`);
    thumb.removeAttribute(`data-${P}-host`);
    if (rec) rec.btn.remove();
    else thumb.querySelectorAll('.' + P + '-btn').forEach((b) => b.remove());
  }

  // ── Scan / observe ──────────────────────────────────────────────────
  let rules = [];

  function scanAll() {
    rules.filter(ruleMatches).forEach((rule) => {
      if (!rule.thumbnailSelector) return;
      let thumbs = [];
      try { thumbs = document.querySelectorAll(rule.thumbnailSelector); }
      catch (e) { console.warn('[Sourcerer] Bad thumbnailSelector in rule', rule.name, e); return; }
      thumbs.forEach((t) => attachButton(t, rule));
    });
  }

  // The first matching rule (in rule order) whose selector matches the thumb and yields URLs owns
  // it, the same precedence scanAll() gives.
  function ownerFor(thumb, active) {
    for (const rule of active) {
      if (!rule.thumbnailSelector) continue;
      let hit = false;
      try { hit = thumb.matches(rule.thumbnailSelector); } catch (e) { hit = false; }
      if (!hit) continue;
      const urls = runExtractor(thumb, rule.urlExtractor);
      if (urls && urls.length) return { rule, urls };
    }
    return null;
  }

  // Apply changed rules without tearing down the page's buttons: unchanged buttons stay the same
  // DOM node, changed ones are patched in place, and only thumbs no rule covers lose their button.
  function reconcile() {
    const active = rules.filter(ruleMatches);
    document.querySelectorAll(`[data-${P}-attached]`).forEach((thumb) => {
      const rec = records.get(thumb);
      const own = rec ? ownerFor(thumb, active) : null;
      if (!rec || !own) { detachButton(thumb); return; }
      rec.rule = own.rule;
      const sig = sigFor(own.rule, own.urls);
      if (sig === rec.sig) return;
      rec.sig = sig;
      rec.urls = own.urls;
      rec.titleList = titleFor(own.urls);
      const state = rec.btn.dataset.state;
      rec.btn.className = classFor(own.rule) + ` ${P}-state-` + state;
      // Leave a send in flight (or its error flash) alone; its own handler settles the button.
      if (state === 'idle' || state === 'sent') setState(rec.btn, idleState(rec), rec.titleList, rec.urls.length);
    });
    scanAll();
  }

  let observerStarted = false;
  function startObserver() {
    if (observerStarted || !document.body) return;
    observerStarted = true;
    let pending = false;
    const obs = new MutationObserver((muts) => {
      for (const m of muts) {
        if (!m.addedNodes.length) continue;
        if ([...m.addedNodes].every((n) => n.classList && n.classList.contains(P + '-btn'))) continue;
        // Our own icon swaps and UI are not new page content.
        if (m.target.closest && m.target.closest('.' + P + '-btn')) continue;
        if (isOurUi(m.target)) continue;
        if (!pending) {
          pending = true;
          (window.requestAnimationFrame || setTimeout)(() => { pending = false; scanAll(); });
        }
        return;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  // Apply a new config: rules are reconciled only when they actually changed, so saving the host
  // or search settings never touches the page's buttons.
  function applyConfig(next) {
    config = normalize(next);
    const nextRules = Array.isArray(config.jd.rules) ? config.jd.rules : [];
    if (JSON.stringify(nextRules) === JSON.stringify(rules)) return;
    rules = nextRules;
    reconcile();
  }

  // ════════════════════════════════════════════════════════════════════
  //  Settings panel
  // ════════════════════════════════════════════════════════════════════
  const HELP = `Rule object:
{
  "name": "Display name",
  "enabled": true,
  "match": "regex tested against location.href",
  "thumbnailSelector": "CSS selector for the card",
  "urlExtractor": { "type": "querySelectorAll_attr", "selector": "a.extlink",
                    "attribute": "href", "labelFrom": "parent_text", "preferQuality": true },
  "packageNameTemplate": "MySite - {thumbAttr:a.post_time@title}",
  "position": "tr | tl | br | bl",
  "hoverOnly": false
}

Extractor types:
  querySelector_attr     { selector, attribute }              first match, single URL
  querySelectorAll_attr  { selector, attribute,               all matches, multi URL
                           labelFrom, preferQuality }
  querySelector_text     { selector }
  self_attr              { attribute }
  dataset                { key }                              reads data-{key} on the thumb
  regex_replace          { fromSelector, fromAttribute, pattern, replacement, flags? }

Multi-URL + quality (querySelectorAll_attr):
  labelFrom:     "parent_text" (default) | "self_text" | "self_attr:NAME"
  preferQuality: true  -> keep only highest-quality link(s) per card
                 false -> send every matching link per card
  Tags low->high: 480p/SD, 720p/HD, 1080p/FullHD, 1440p/2K, 2160p/4K, 4320p/8K.
  If no quality detected, all links are sent.

Template placeholders: {pageTitle} {host} {pathname} {path[N]} {url}
  {thumbText:SEL}  {thumbAttr:SEL@ATTR}`;

  let settingsEl = null;

  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === 'text') n.textContent = v;
      else if (k === 'html') n.innerHTML = v;
      else n.setAttribute(k, v);
    });
    (children || []).forEach((c) => n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return n;
  }

  function closeSettings() {
    if (settingsEl) { settingsEl.remove(); settingsEl = null; }
  }

  function openSettings() {
    if (settingsEl) return;
    const cfg = normalize(readStored());
    const f = {
      searchUrl: el('input', { type: 'text', spellcheck: 'false' }),
      buttonLabel: el('input', { type: 'text', spellcheck: 'false' }),
      newTab: el('input', { type: 'checkbox' }),
      bubbleOn: el('input', { type: 'checkbox' }),
      jdHost: el('input', { type: 'text', spellcheck: 'false' }),
      rules: el('textarea', { spellcheck: 'false' }),
    };
    f.searchUrl.value = cfg.search.urlTemplate || '';
    f.buttonLabel.value = cfg.search.buttonLabel || '';
    f.newTab.checked = cfg.search.openInNewTab !== false;
    f.bubbleOn.checked = cfg.search.selectionButton !== false;
    f.jdHost.value = cfg.jd.host || '';
    f.rules.value = JSON.stringify(cfg.jd.rules || [], null, 2);

    const rulesStatus = el('div', { class: 'sub' });
    const testResult = el('span', { class: 'sub' });
    const saveStatus = el('span', { class: 'sub' });
    const btn = (label, cls) => el('button', { type: 'button', class: 'b' + (cls ? ' ' + cls : ''), text: label });
    const testBtn = btn('Test connection'), formatBtn = btn('Format JSON'), resetBtn = btn('Reset to defaults');
    const cancelBtn = btn('Close'), saveBtn = btn('Save', 'primary');

    function validateRules() {
      try {
        const parsed = JSON.parse(f.rules.value);
        if (!Array.isArray(parsed)) throw new Error('Top-level must be an array');
        rulesStatus.textContent = parsed.length + ' rule(s) — valid JSON';
        rulesStatus.className = 'sub ok';
        return { ok: true, parsed };
      } catch (e) {
        rulesStatus.textContent = 'Error: ' + e.message;
        rulesStatus.className = 'sub error';
        return { ok: false };
      }
    }

    f.rules.addEventListener('input', validateRules);
    formatBtn.addEventListener('click', () => { const v = validateRules(); if (v.ok) f.rules.value = JSON.stringify(v.parsed, null, 2); });
    resetBtn.addEventListener('click', () => {
      if (!confirm('Reset all Sourcerer settings to defaults? (Nothing is saved until you press Save.)')) return;
      f.searchUrl.value = DEFAULTS.search.urlTemplate;
      f.buttonLabel.value = DEFAULTS.search.buttonLabel;
      f.newTab.checked = DEFAULTS.search.openInNewTab;
      f.bubbleOn.checked = DEFAULTS.search.selectionButton;
      f.jdHost.value = DEFAULTS.jd.host;
      f.rules.value = JSON.stringify(DEFAULTS.jd.rules, null, 2);
      validateRules();
    });
    testBtn.addEventListener('click', async () => {
      testResult.textContent = 'Testing…';
      testResult.className = 'sub';
      const res = await jdTest(f.jdHost.value.trim());
      if (res.ok && res.status === 0) { testResult.textContent = 'Request sent (no GM_xmlhttpRequest: result unknown)'; testResult.className = 'sub'; }
      else if (res.ok) { testResult.textContent = 'HTTP ' + res.status + ' — reachable'; testResult.className = 'sub ok'; }
      else { testResult.textContent = 'Unreachable: ' + (res.error || '?'); testResult.className = 'sub error'; }
    });
    saveBtn.addEventListener('click', () => {
      const v = validateRules();
      if (!v.ok) { saveStatus.textContent = 'Fix rules JSON first'; saveStatus.className = 'sub error'; return; }
      const host = f.jdHost.value.trim().replace(/\/+$/, '');
      if (host && !/^https?:\/\//.test(host)) { saveStatus.textContent = 'JD host must start with http(s)://'; saveStatus.className = 'sub error'; return; }
      const next = {
        search: {
          urlTemplate: f.searchUrl.value.trim(),
          buttonLabel: f.buttonLabel.value.trim() || DEFAULTS.search.buttonLabel,
          openInNewTab: f.newTab.checked,
          selectionButton: f.bubbleOn.checked,
        },
        jd: { host, rules: v.parsed },
      };
      writeStored(next);
      applyConfig(next);
      saveStatus.textContent = 'Saved';
      saveStatus.className = 'sub ok';
      setTimeout(() => { saveStatus.textContent = ''; }, 2500);
    });
    cancelBtn.addEventListener('click', closeSettings);

    const panel = el('div', { class: 'panel', role: 'dialog', 'aria-label': 'Sourcerer settings' }, [
      el('h1', { text: 'MRStash Sourcerer — settings' }),
      el('h2', { text: 'Library search' }),
      el('p', { class: 'hint', html: 'Select text on any page and press the bubble that appears. <code>{q}</code> is replaced with the URL-encoded selection; without <code>{q}</code> the selection is appended.' }),
      el('label', {}, ['Search URL template', f.searchUrl]),
      el('label', {}, ['Bubble label ', el('span', { class: 'sub', html: '(<code>%s</code> shows the selected text)' }), f.buttonLabel]),
      el('label', { class: 'check' }, [f.bubbleOn, 'Show the search bubble when text is selected']),
      el('label', { class: 'check' }, [f.newTab, 'Open results in a new tab']),
      el('h2', { text: 'JDownloader' }),
      el('label', {}, ["Click'n'Load host", f.jdHost]),
      el('div', { class: 'row' }, [testBtn, testResult]),
      el('h2', { text: 'Site rules' }),
      el('p', { class: 'hint', html: 'Each rule adds a Send-to-JD button to matching thumbnails. Required per rule: <code>match</code>, <code>thumbnailSelector</code>, <code>urlExtractor</code>.' }),
      f.rules,
      rulesStatus,
      el('details', {}, [el('summary', { text: 'Rule format & extractor reference' }), el('pre', { text: HELP })]),
      el('div', { class: 'row' }, [formatBtn, resetBtn, el('span', { class: 'spacer' }), saveStatus, cancelBtn, saveBtn]),
    ]);
    settingsEl = el('div', { class: 'backdrop' }, [panel]);
    settingsEl.addEventListener('click', (e) => { if (e.target === settingsEl) closeSettings(); });
    settingsEl.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSettings(); e.stopPropagation(); });
    ui().appendChild(settingsEl);
    validateRules();
    f.searchUrl.focus();
  }

  // ── Entry points ────────────────────────────────────────────────────
  if (gm.menu) {
    gm.menu('Search scenes for selection', () => {
      const s = window.getSelection && window.getSelection();
      searchFor(s ? s.toString() : '');
    });
    gm.menu('Sourcerer settings', openSettings);
  }
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'O' || e.key === 'o' || e.code === 'KeyO')) {
      e.preventDefault();
      settingsEl ? closeSettings() : openSettings();
    }
  }, true);

  // Live updates from other tabs (and from the settings panel in this one).
  if (gm.onChange) {
    gm.onChange(STORE_KEY, (name, oldValue, newValue) => applyConfig(newValue));
  } else {
    window.addEventListener('storage', (e) => {
      if (e.key !== STORE_KEY) return;
      try { applyConfig(JSON.parse(e.newValue || 'null')); } catch (err) {}
    });
  }

  // ── Init ────────────────────────────────────────────────────────────
  addPageStyle();
  rules = Array.isArray(config.jd.rules) ? config.jd.rules : [];
  scanAll();
  startObserver();
})();
