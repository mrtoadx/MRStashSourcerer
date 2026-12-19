// jsdom smoke test for MRStashSourcerer.js: navbar button, modal, Civitai preview/apply flow,
// Folder Tags tab and the Sanitize rule import. GraphQL and the plugin's asset files are faked.
// Run: NODE_PATH=~/dev/cloudcli/node_modules node tests/ui_test.js
//      (needs jsdom, react and react-dom 17/18; every line should print PASS)
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const reactDir = path.dirname(require.resolve('react/package.json'));
const reactDomDir = path.dirname(require.resolve('react-dom/package.json'));

const dom = new JSDOM('<body><nav class="navbar"><div class="navbar-buttons"><a>Settings</a></div></nav></body>',
  { url: 'http://stash.test/scenes', runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
const d = w.document;
w.console.error = () => {};   // ReactDOM.render deprecation noise

let failures = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { failures++; process.exitCode = 1; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return true; await sleep(25); }
  return false;
}

// ---- fake server state
const settings = {
  MRStashSourcerer: { civitai_tag_mode: 'existing', folder_tag_rules: JSON.stringify([
    { folder_path: '/data/Inbox', tags: [{ id: '12', name: 'Inbox' }], kinds: ['scenes'] }]) },
  MRStashSanitize: { folder_tag_rules: JSON.stringify([
    { folder_path: '/data/Inbox', tags: [{ id: '13', name: 'New' }], kinds: ['images'] },
    { folder_path: '/data/VR', tags: [{ id: '14', name: 'VR' }] }]) },
};
const assets = {};
const tasks = [];
const configured = [];
const report = (ids) => ({ generated_at: Math.floor(Date.now() / 1000), counts: { unchanged: 4, no_sidecar: 9, failed: 0 },
  pending: ids.map(id => ({ scene_id: id, path: `/data/civitai/${id}.mp4`, title: '', civitai_url: `https://civitai.com/images/${id}`,
    changes: ['title'], diff: { title: { from: null, to: `Post ${id}` }, studio: { from: null, to: 'alice', new: true },
      tags: [{ name: 'sky', new: false }, { name: 'brand new', new: true }], urls: ['https://civitai.com/images/' + id] } })) });

function gql(query, v) {
  if (query.includes('configuration { plugins }')) return { configuration: { plugins: JSON.parse(JSON.stringify(settings)) } };
  if (query.includes('runPluginTask')) { tasks.push(v); return { runPluginTask: '1' }; }
  if (query.includes('configurePlugin')) { configured.push(v); settings[v.id] = v.input; return { configurePlugin: v.input }; }
  if (query.includes('allTags')) return { allTags: [{ id: '12', name: 'Inbox', aliases: [] }, { id: '13', name: 'New', aliases: [] }, { id: '14', name: 'VR', aliases: [] }] };
  if (query.includes('stashes')) return { configuration: { general: { stashes: [{ path: '/data' }] } } };
  if (query.includes('findFolder')) return { findFolder: { id: 'f1', path: '/data', basename: 'data', sub_folders: [{ id: 'f2', path: '/data/Inbox', basename: 'Inbox' }] } };
  if (query.includes('count')) return { findScenes: { count: 3 }, findImages: { count: 2 }, findGalleries: { count: 0 } };
  throw new Error('unexpected query ' + query.slice(0, 60));
}
w.fetch = async (url, opts) => {
  const u = new URL(url, 'http://stash.test');
  if (u.pathname === '/graphql') {
    const b = JSON.parse(opts.body);
    let data, errors;
    try { data = gql(b.query, b.variables); } catch (e) { errors = [{ message: e.message }]; }
    return { ok: true, json: async () => ({ data, errors }) };
  }
  const m = u.pathname.match(/^\/plugin\/MRStashSourcerer\/assets\/(.+)$/);
  if (m && assets[m[1]]) return { ok: true, json: async () => JSON.parse(JSON.stringify(assets[m[1]])) };
  return { ok: false, json: async () => null };
};
// Native dialogs must not be used (embedded browsers don't show them); the in-page dialog is clicked instead.
let nativeDialogs = 0;
w.confirm = w.alert = w.prompt = () => { nativeDialogs++; return true; };

for (const f of [path.join(reactDir, 'umd/react.development.js'), path.join(reactDomDir, 'umd/react-dom.development.js')]) {
  w.eval(fs.readFileSync(f, 'utf8'));
}
const events = {};
w.PluginApi = { React: w.React, ReactDOM: w.ReactDOM, Event: { addEventListener: (n, f) => { events[n] = f; } } };
w.eval(fs.readFileSync(path.join(__dirname, '..', 'MRStashSourcerer.js'), 'utf8'));

const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
const byText = (sel, re) => [...d.querySelectorAll(sel)].find(e => re.test(e.textContent));

(async () => {
  await until(() => d.getElementById('src-nav-btn'));
  const btn = d.getElementById('src-nav-btn');
  ok(btn && btn.parentElement.className === 'navbar-buttons', 'wand button injected into the navbar');
  w.MRStashSourcerer.injectNavButton();
  ok(d.querySelectorAll('#src-nav-btn').length === 1, 'button injected only once');
  ok(typeof events['stash:location'] === 'function', 're-injects on navigation');

  // Old report from an earlier preview is shown on open.
  assets['civitai_report.json'] = report(['1']);
  click(btn);
  ok(await until(() => d.querySelector('.src-modal')), 'modal opens');
  ok(await until(() => d.querySelectorAll('.src-row').length === 1), 'existing report is listed on open');

  // Preview: starts the task with a run id, ignores a stale status, then loads the new report.
  assets['civitai_status.json'] = { status: 'done', run_id: 'old', progress: 100 };
  click(byText('.src-btn', /Preview/));
  ok(await until(() => tasks.length === 1), 'Preview starts a plugin task');
  const runArg = tasks[0].args.find(a => a.key === 'run_id');
  ok(tasks[0].task_name === 'Preview Civitai Info' && runArg && runArg.value.str, 'task name and run_id passed');
  await sleep(900);
  ok(d.querySelectorAll('.src-row').length === 0 && d.querySelector('.src-progress'), 'stale status from another run is ignored');
  assets['civitai_report.json'] = report(['1', '2', '3']);
  assets['civitai_status.json'] = { status: 'done', run_id: runArg.value.str, progress: 100, message: '3 scenes to update.' };
  ok(await until(() => d.querySelectorAll('.src-row').length === 3), 'new report rows appear after the run finishes');
  ok(/3 scenes to update/.test(d.querySelector('.src-success-bar').textContent), 'run message shown');
  ok(d.querySelector('.src-chip-new') && /brand new \(new\)/.test(d.querySelector('.src-list').textContent), 'new tags flagged in the diff');
  ok(/Studio: alice \(new\)/.test(d.querySelector('.src-list').textContent), 'new creator studio flagged');

  // Deselect one, apply the rest.
  const checks = d.querySelectorAll('.src-row-check');
  click(checks[1]);
  ok(await until(() => /Apply 2 selected/.test(d.querySelector('.src-footer').textContent)), 'selection count follows the checkboxes');
  click(byText('.src-footer .src-btn', /Apply 2 selected/));
  ok(await until(() => tasks.length === 2), 'Apply starts a plugin task');
  const ids = tasks[1].args.find(a => a.key === 'scene_ids').value.str;
  ok(tasks[1].task_name === 'Apply Civitai Info' && ids === '1,3', 'only the selected scene ids are sent');
  const run2 = tasks[1].args.find(a => a.key === 'run_id').value.str;
  assets['civitai_status.json'] = { status: 'done', run_id: run2, progress: 100, message: 'Updated 2 scenes.', failed: [] };
  ok(await until(() => d.querySelectorAll('.src-row-applied').length === 2), 'applied rows are marked');

  // Options: changing one marks them dirty; Save writes merged settings.
  click(byText('.src-btn', /Options/));
  ok(await until(() => d.querySelector('.src-options')), 'options panel opens');
  const sel = d.querySelector('.src-options select');
  const setter = Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set;
  setter.call(sel, 'performer');
  sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  ok(await until(() => /Options •/.test(byText('.src-btn', /Options/).textContent)), 'unsaved options are flagged');
  click(byText('.src-btn', /Save options/));
  ok(await until(() => configured.length === 1), 'Save options calls configurePlugin');
  ok(configured[0].input.civitai_creator_as === 'performer' && configured[0].input.folder_tag_rules, 'settings merged, rules kept');

  // Folder Tags tab
  click(byText('.src-tab-btn', /Folder Tags/));
  ok(await until(() => d.querySelector('.src-node')), 'folder tree loads');
  ok(await until(() => d.querySelectorAll('.src-rule').length === 1), 'saved rule listed');
  const imp = await until(() => byText('.src-btn', /Import 2 rules from Sanitize/));
  ok(imp, 'Sanitize import offered');
  const key = (k, opts) => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));
  click(byText('.src-btn', /Import 2 rules from Sanitize/));
  ok(await until(() => d.querySelector('.src-confirm')), 'import asks in an in-page dialog');
  ok(/Copy 2 rules/.test(d.querySelector('.src-confirm').textContent), 'dialog shows the confirm message');
  ok(d.activeElement === d.querySelector('.src-confirm-ok'), 'dialog focuses its OK button');
  key('Tab');
  ok(d.activeElement === d.querySelector('.src-confirm-cancel'), 'Tab moves focus to Cancel');
  key('Tab');
  ok(d.activeElement === d.querySelector('.src-confirm-ok'), 'Tab wraps inside the dialog');
  key('Escape');
  ok(await until(() => !d.querySelector('.src-confirm')), 'Esc cancels the dialog');
  ok(d.querySelector('.src-modal') && configured.length === 1, 'Esc in the dialog leaves the modal open and saves nothing');
  click(byText('.src-btn', /Import 2 rules from Sanitize/));
  ok(await until(() => d.querySelector('.src-confirm')), 'dialog reopens');
  key('Enter');
  ok(await until(() => configured.length === 2), 'import saves rules (Enter confirms)');
  ok(!d.querySelector('.src-confirm'), 'dialog closes after confirming');
  const rules = JSON.parse(configured[1].input.folder_tag_rules);
  ok(rules.length === 2 && rules[0].tags.map(t => t.id).join() === '12,13' && rules[0].kinds.join() === 'scenes,images',
    'imported rules merged per folder (tags and kinds unioned)');
  ok(configured[1].input.civitai_creator_as === 'performer', 'rule save keeps the Civitai settings');
  click(d.querySelectorAll('.src-node')[1] || d.querySelector('.src-node'));
  ok(await until(() => /\(3\)/.test((d.querySelector('.src-kinds') || {}).textContent || '')), 'folder counts shown');

  // Delete rule: Cancel keeps it, the dialog's confirm button deletes it.
  click(d.querySelector('.src-rule .src-icon-btn'));
  ok(await until(() => d.querySelector('.src-confirm')) && /Delete the rule for \/data\/Inbox/.test(d.querySelector('.src-confirm').textContent),
    'delete asks in an in-page dialog');
  click(d.querySelector('.src-confirm-cancel'));
  ok(await until(() => !d.querySelector('.src-confirm')) && configured.length === 2 && d.querySelectorAll('.src-rule').length === 2,
    'Cancel keeps the rule');
  click(d.querySelector('.src-rule .src-icon-btn'));
  await until(() => d.querySelector('.src-confirm'));
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => configured.length === 3) && JSON.parse(configured[2].input.folder_tag_rules).length === 1, 'confirm deletes the rule');
  ok(await until(() => d.querySelectorAll('.src-rule').length === 1), 'deleted rule disappears');
  ok(nativeDialogs === 0, 'no native confirm/alert/prompt used');

  // Switching back keeps the Civitai tab's state; Esc closes.
  click(byText('.src-tab-btn', /Civitai Info/));
  ok(d.querySelectorAll('.src-row-applied').length === 2, 'Civitai tab state survives a tab switch');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  ok(await until(() => !d.querySelector('.src-modal')), 'Esc closes the modal');

  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.log('FAIL exception ' + e.stack); process.exit(1); });
