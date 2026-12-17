// Regression test (task #227): rule/host changes must not replace the injected
// buttons, so focus, selection and an in-flight send survive.
// Run: node tests/content_refresh_test.js   (needs jsdom; set JSDOM_PATH to a jsdom dir if not installed)
const { JSDOM } = require(process.env.JSDOM_PATH || 'jsdom');
const fs = require('fs');
const src = fs.readFileSync(process.argv[2] || require('path').join(__dirname, '..', 'content.js'), 'utf8');
const rule = (o) => Object.assign({ name: 'r', enabled: true, match: '.', thumbnailSelector: '.card',
  urlExtractor: { type: 'querySelector_attr', selector: 'a', attribute: 'href' }, position: 'tr' }, o);
const dom = new JSDOM(`<body><div class=card><a href="u1">one</a><p id=t>hello text</p></div>
  <div class=card><a href="u2">two</a></div><input id=inp></body>`, { url: 'https://x.test/', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
let listener; let pendingSend;
w.browser = {
  storage: { onChanged: { addListener: (f) => (listener = f) } },
  runtime: { sendMessage: (m) => {
    if (m.type === 'get-config') return Promise.resolve({ jd: { rules: [rule()] } });
    if (m.type === 'jd-send') return new Promise((r) => (pendingSend = r));
    return Promise.resolve();
  } },
};
const tick = () => new Promise((r) => setTimeout(r, 20));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  w.eval(src);
  await tick();
  const d = w.document;
  const btns = () => [...d.querySelectorAll('.scenes-btn')];
  ok(btns().length === 2, 'two buttons attached');
  const [b1, b2] = btns();
  b1.focus();
  const sel = w.getSelection(); const r = d.createRange(); r.selectNodeContents(d.getElementById('t')); sel.removeAllRanges(); sel.addRange(r);
  // Host-only write (Test JD / Save without rule change)
  listener({ jd: { newValue: { host: 'http://h:1', rules: [rule()] } } }, 'local');
  await tick();
  ok(btns()[0] === b1 && btns()[1] === b2, 'host-only write keeps same button nodes');
  ok(d.activeElement === b1, 'focus kept after host-only write');
  ok(w.getSelection().toString() === 'hello text', 'selection kept');
  // Start a send, then change a rule's position
  b2.click();
  ok(b2.dataset.state === 'sending', 'send in flight');
  listener({ jd: { newValue: { rules: [rule({ position: 'bl', name: 'renamed' })] } } }, 'local');
  await tick();
  ok(btns()[0] === b1 && btns()[1] === b2, 'rule edit patches buttons in place');
  ok(b1.classList.contains('scenes-pos-bl') && b1.classList.contains('scenes-state-idle'), 'position updated, state class kept');
  ok(b2.dataset.state === 'sending' && b2.classList.contains('scenes-state-sending'), 'in-flight state preserved');
  ok(d.activeElement === b1, 'focus kept after rule edit');
  pendingSend({ ok: true }); await tick();
  ok(b2.dataset.state === 'sent', 'send completes on same node');
  // URL extractor change -> new urls used, same node
  listener({ jd: { newValue: { rules: [rule({ position: 'bl', urlExtractor: { type: 'self_attr', attribute: 'class' } })] } } }, 'local');
  await tick();
  ok(btns()[0] === b1 && b1.title.includes('card'), 'extractor change updates title in place');
  // Typed input survives
  const inp = d.getElementById('inp'); inp.value = 'typing'; inp.focus();
  listener({ jd: { newValue: { rules: [rule({ position: 'tl' })] } } }, 'local');
  await tick();
  ok(d.activeElement === inp && inp.value === 'typing', 'page input keeps focus/value');
  // Rule removed -> buttons go; added back -> attach
  listener({ jd: { newValue: { rules: [] } } }, 'local'); await tick();
  ok(btns().length === 0 && !d.querySelector('[data-scenes-attached]'), 'removed rules detach buttons');
  listener({ jd: { newValue: { rules: [rule()] } } }, 'local'); await tick();
  ok(btns().length === 2, 're-added rule attaches');
  // New page content still picked up by observer
  const c = d.createElement('div'); c.className = 'card'; c.innerHTML = '<a href="u3">3</a>'; d.body.appendChild(c);
  await tick();
  ok(btns().length === 3, 'observer attaches to new cards');
})();
