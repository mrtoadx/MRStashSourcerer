// Tests for mrstash-sourcerer.user.js in jsdom, with Tampermonkey's GM_* functions stubbed.
// Run: node tests/userscript_test.js   (needs jsdom; set JSDOM_PATH to a jsdom dir if it isn't installed)
// Covers: buttons kept in place across settings changes (the task #227 behavior), the JD send
// request, error handling, clicks not reaching the card underneath, the selection search bubble
// and the settings panel.
const { JSDOM } = require(process.env.JSDOM_PATH || 'jsdom');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'mrstash-sourcerer.user.js'), 'utf8');

const KEY = 'sourcerer:config:v1';
const rule = (o) => Object.assign({ name: 'r', enabled: true, match: '.', thumbnailSelector: '.card',
  urlExtractor: { type: 'querySelector_attr', selector: 'a', attribute: 'href' }, position: 'tr' }, o);
const cfg = (rules, host) => ({ search: { urlTemplate: 'http://stash:9999/scenes?q={q}', openInNewTab: true },
  jd: { host: host || 'http://jd:9666', rules } });

const dom = new JSDOM(`<body><div class=card><a href="u1">one</a><p id=t>hello text</p></div>
  <div class=card><a href="u2">two</a></div><input id=inp></body>`,
  { url: 'https://x.test/', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
// A card that is itself inside a link, with its own link inside (the parser won't nest <a>s).
{
  const d = w.document;
  const outer = d.createElement('a'); outer.id = 'link'; outer.href = 'https://elsewhere.test/page';
  const card = d.createElement('div'); card.className = 'card'; card.id = 'linked';
  const inner = d.createElement('a'); inner.href = 'u4'; inner.textContent = 'four';
  card.appendChild(inner); outer.appendChild(card); d.body.appendChild(outer);
}

let store = { [KEY]: cfg([rule()]) };
let listener = null;
const requests = [];
const opened = [];
w.GM_getValue = (k, d) => (k in store ? JSON.parse(JSON.stringify(store[k])) : d);
w.GM_setValue = (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); };
w.GM_addValueChangeListener = (k, f) => { listener = f; };
w.GM_registerMenuCommand = () => {};
w.GM_xmlhttpRequest = (o) => requests.push(o);
w.open = (url) => { opened.push(url); };

const change = (value) => listener(KEY, null, value, true);
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 20));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

(async () => {
  w.eval(src);
  await tick();
  const d = w.document;
  const btns = () => [...d.querySelectorAll('.sourcerer-btn')];
  const shadow = () => d.getElementById('sourcerer-ui').shadowRoot;

  // ── Buttons survive settings changes (task #227) ──
  ok(btns().length === 3, 'a button on each card');
  const [b1, b2] = btns();
  ok(b1.title === 'Send to JDownloader: https://x.test/u1', 'relative link sent as an absolute URL');
  b1.focus();
  const sel = w.getSelection(); const r = d.createRange(); r.selectNodeContents(d.getElementById('t'));
  sel.removeAllRanges(); sel.addRange(r);
  change(cfg([rule()], 'http://other:9666'));
  await tick();
  ok(btns()[0] === b1 && btns()[1] === b2, 'host-only change keeps the same button nodes');
  ok(d.activeElement === b1, 'focus kept after host-only change');
  ok(w.getSelection().toString() === 'hello text', 'selection kept');
  sel.removeAllRanges();

  // ── Send ──
  b2.click();
  ok(b2.dataset.state === 'sending', 'send in flight');
  ok(requests.length === 1, 'one request sent');
  const req = requests[0];
  const body = new URLSearchParams(req.data);
  ok(req.method === 'POST' && req.url === 'http://other:9666/flash/add', 'POST to <host>/flash/add, using the new host');
  ok(body.get('urls') === 'https://x.test/u2' && body.get('source') === 'https://x.test/', 'urls and source in the form body');

  change(cfg([rule({ position: 'bl', name: 'renamed' })]));
  await tick();
  ok(btns()[0] === b1 && btns()[1] === b2, 'rule edit patches buttons in place');
  ok(b1.classList.contains('sourcerer-pos-bl') && b1.classList.contains('sourcerer-state-idle'), 'position updated, state class kept');
  ok(b2.dataset.state === 'sending' && b2.classList.contains('sourcerer-state-sending'), 'in-flight state preserved');
  ok(d.activeElement === b1, 'focus kept after rule edit');
  req.onload({ status: 200 }); await tick();
  ok(b2.dataset.state === 'sent', 'send completes on the same node');

  // ── Error path ──
  b1.click();
  requests[1].onerror(); await tick();
  ok(b1.dataset.state === 'error', 'failed send shows the error state');
  const toast = shadow().querySelector('.toast');
  ok(toast && toast.classList.contains('show') && /unreachable/.test(toast.textContent), 'failed send shows a toast');

  // ── Extractor change ──
  change(cfg([rule({ position: 'bl', urlExtractor: { type: 'self_attr', attribute: 'class' } })]));
  await tick();
  ok(btns()[1] === b2 && b2.title.includes('card') && b2.dataset.state === 'idle', 'extractor change updates the title in place (new URLs: not sent yet)');
  ok(btns()[0] === b1 && b1.dataset.state === 'error', 'a button showing an error is left alone until it resets');

  // ── Typed input survives ──
  const inp = d.getElementById('inp'); inp.value = 'typing'; inp.focus();
  change(cfg([rule({ position: 'tl' })]));
  await tick();
  ok(d.activeElement === inp && inp.value === 'typing', 'page input keeps focus and value');

  // ── Rules removed / re-added, observer ──
  change(cfg([])); await tick();
  ok(btns().length === 0 && !d.querySelector('[data-sourcerer-attached]'), 'removed rules detach buttons');
  change(cfg([rule()])); await tick();
  ok(btns().length === 3, 're-added rule attaches');
  const c = d.createElement('div'); c.className = 'card'; c.innerHTML = '<a href="u3">3</a>'; d.body.appendChild(c);
  await tick(50);
  ok(btns().length === 4, 'observer attaches to new cards');

  // ── Clicks don't reach the card or link underneath ──
  const linked = d.getElementById('linked');
  const lb = linked.querySelector('.sourcerer-btn');
  const seen = [];
  d.addEventListener('click', () => seen.push('document-capture-click'), true);
  d.addEventListener('mousedown', () => seen.push('document-capture-mousedown'), true);
  linked.addEventListener('mousedown', () => seen.push('card-mousedown'));
  d.getElementById('link').addEventListener('click', (e) => { e.preventDefault(); seen.push('link-click'); });
  const n = requests.length;
  const svg = lb.querySelector('svg');
  svg.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  const clickEv = new w.MouseEvent('click', { bubbles: true, cancelable: true });
  svg.dispatchEvent(clickEv);
  ok(seen.length === 0, 'page/card/link listeners never see presses on the button (saw: ' + seen.join(',') + ')');
  ok(clickEv.defaultPrevented, 'click default prevented (no link navigation)');
  ok(requests.length === n + 1 && lb.dataset.state === 'sending', 'clicking the icon inside the button still sends');
  linked.click();
  ok(seen.includes('link-click'), 'clicking the card itself still works');

  // ── Selection search bubble ──
  d.activeElement && d.activeElement.blur && d.activeElement.blur();
  const r2 = d.createRange(); r2.selectNodeContents(d.getElementById('t'));
  w.getSelection().removeAllRanges(); w.getSelection().addRange(r2);
  d.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
  await tick(200);
  const bubble = shadow().querySelector('.bubble');
  ok(bubble && bubble.classList.contains('show') && bubble.textContent.includes('hello text'), 'bubble appears for the selection');
  bubble.click();
  ok(opened[0] === 'http://stash:9999/scenes?q=hello%20text', 'bubble opens the search URL with the encoded selection');
  ok(!bubble.classList.contains('show'), 'bubble hides after use');
  w.getSelection().removeAllRanges();
  d.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true }));
  await tick(200);
  ok(!bubble.classList.contains('show'), 'no bubble without a selection');

  // ── Settings panel ──
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'O', code: 'KeyO', altKey: true, shiftKey: true, bubbles: true }));
  const panel = shadow().querySelector('.panel');
  ok(!!panel, 'Alt+Shift+O opens settings');
  const ta = panel.querySelector('textarea');
  const before = btns()[0];
  ta.value = JSON.stringify([rule({ position: 'br' })]);
  ta.dispatchEvent(new w.Event('input'));
  const saveBtn = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Save');
  saveBtn.click();
  ok(store[KEY].jd.rules[0].position === 'br', 'Save stores the rules with GM_setValue');
  ok(btns()[0] === before && before.classList.contains('sourcerer-pos-br'), 'Save applies rules to this tab in place');
  ta.value = '{nope';
  ta.dispatchEvent(new w.Event('input'));
  saveBtn.click();
  ok(store[KEY].jd.rules[0].position === 'br', 'invalid JSON is not saved');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'O', code: 'KeyO', altKey: true, shiftKey: true, bubbles: true }));
  ok(!shadow().querySelector('.panel'), 'Alt+Shift+O again closes settings');
})();
