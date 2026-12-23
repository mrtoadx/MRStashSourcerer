// jsdom smoke test for MRStashSourcerer.js: navbar button, modal, Civitai preview/apply flow,
// Folder Tags tab, the Sanitize rule import and the Collections tab (Civitai sync).
// GraphQL, Stash's job queue, the plugin tasks and the plugin's asset files are faked.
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
const jobs = [];          // Stash's job queue as jobQueue returns it
let jobSeq = 0;
const KEY = 'abcdef0123456789SECRETKEY42';
// What each sync task does when it "runs": writes its asset files and the status with its run_id.
const taskEffects = {
  'Civitai sync status': () => { assets['civitai_sync.json'] = { ...assets['civitai_sync.json'], updated_at: Math.floor(Date.now() / 1000) }; return '2 collections set up'; },
  'List my Civitai collections': () => {
    assets['civitai_collections.json'] = { fetched_at: Math.floor(Date.now() / 1000), collections: [
      { id: '100', name: 'Faves', type: 'Image', read: 'Private', syncable: true },
      { id: '300', name: 'Sky & Sea!', type: 'Image', read: 'Public', syncable: true },
      { id: '400', name: 'Robots', type: 'Post', read: 'Public', syncable: true },
      { id: '200', name: 'Poses', type: 'Model', syncable: false, reason: 'Model collections are left to Civitai Collection Sync' }] };
    return '4 collections on the account, 3 that can be synced';
  },
  'Add Civitai collection': (args) => {
    const cols = JSON.parse(settings.MRStashSourcerer.civitai_sync_collections || '[]');
    cols.push({ id: '555', name: 'Linked', type: 'Image', folder: args.folder || '/data/civitai/Linked', enabled: true, added: 1 });
    settings.MRStashSourcerer = { ...settings.MRStashSourcerer, civitai_sync_collections: JSON.stringify(cols) };
    return "'Linked' syncs into /data/civitai/Linked";
  },
  'Stop Civitai sync': () => { assets['civitai_sync.json'].loop = { wanted: false, state: 'stopped', heartbeat: Math.floor(Date.now() / 1000) }; return 'Civitai sync stopped'; },
  'Re-check Civitai collection': (args) => `collection ${args.collection}: forgot 1 download archive`,
  'Import from Civitai Collection Sync': (args) => {
    const dry = args.dry_run === 'true';
    assets['civitai_import.json'] = { at: Math.floor(Date.now() / 1000), dry_run: dry, source: args.source, map: args.map, collections: [
      { id: '700', name: 'Docker faves', type: 'Image', enabled: true, active: true, docker_folder: '/media/faves', folder: '/data/civitai/faves',
        archive: 1200, on_disk: 1180, action: 'added', note: '' },
      { id: '200', name: 'Poses', type: 'Model', enabled: true, active: true, docker_folder: '/media/poses', folder: '/data/civitai/poses',
        archive: 0, on_disk: 0, action: 'kept', note: 'Model collection (poses, workflows): stays with the Docker service' }] };
    if (!dry) {
      const cols = JSON.parse(settings.MRStashSourcerer.civitai_sync_collections || '[]');
      cols.push({ id: '700', name: 'Docker faves', type: 'Image', folder: '/data/civitai/faves', enabled: true, added: 3 });
      settings.MRStashSourcerer = { ...settings.MRStashSourcerer, civitai_sync_collections: JSON.stringify(cols),
        civitai_sync_import_state: args.source, civitai_sync_import_map: args.map };
    }
    return `${dry ? 'Would take over' : 'Took over'} 1 collection (1200 downloads from the archives, 1180 files recognised on disk); 1 left to the Docker service`;
  },
};
const report = (ids) => ({ generated_at: Math.floor(Date.now() / 1000), counts: { unchanged: 4, no_sidecar: 9, failed: 0 },
  pending: ids.map(id => ({ scene_id: id, path: `/data/civitai/${id}.mp4`, title: '', civitai_url: `https://civitai.com/images/${id}`,
    changes: ['title'], diff: { title: { from: null, to: `Post ${id}` }, studio: { from: null, to: 'alice', new: true },
      tags: [{ name: 'sky', new: false }, { name: 'brand new', new: true }], urls: ['https://civitai.com/images/' + id] },
    links: { creator: { username: 'alice', url: 'https://civitai.com/user/alice', studio_id: '5', performer_id: null },
      tags: [{ name: 'sky', id: '21' }, { name: 'brand new', id: null }, ...Array.from({ length: 13 }, (_, i) => ({ name: `t${i}`, id: String(30 + i) }))] } })) });

const browsed = [];
function gql(query, v) {
  if (query.includes('configuration { plugins }')) return { configuration: { plugins: JSON.parse(JSON.stringify(settings)) } };
  if (query.includes('jobQueue')) return { jobQueue: JSON.parse(JSON.stringify(jobs)) };
  if (query.includes('runPluginOperation')) {          // mode browse: the Move over file browser
    browsed.push(v.args.path);
    const dirs = { '': ['/', ['collsync', 'data'], []], '/collsync': ['/', ['state'], []],
      '/collsync/state': ['/collsync', ['archives'], [{ name: 'state.json', size: 2048 }]] };
    const at = v.args.path || '';
    const [parent, ds, fs_] = dirs[at] || [];
    if (!ds) return { runPluginOperation: { error: `${at} isn't a folder Stash can see` } };
    return { runPluginOperation: { path: at || '/', parent: at ? parent : null, dirs: ds, files: fs_, truncated: false,
      state: at === '/collsync/state' ? { collections: [{ id: '700', name: 'Docker faves', type: 'Image', enabled: true, target: 'faves' }],
        archives: 1, map: '/media=/data/civitai' } : null } };
  }
  if (query.includes('runPluginTask')) {
    tasks.push(v);
    const id = String(++jobSeq);
    const eff = taskEffects[v.task_name];
    if (eff) {
      const args = Object.fromEntries(v.args.map(a => [a.key, a.value.str]));
      setTimeout(() => {
        const message = eff(args);
        assets['civitai_sync_status.json'] = { status: 'done', message, progress: 100, run_id: args.run_id };
      }, 60);
    }
    return { runPluginTask: id };
  }
  if (query.includes('configurePlugin')) { configured.push(v); settings[v.id] = v.input; return { configurePlugin: v.input }; }
  if (query.includes('allTags')) return { allTags: [{ id: '12', name: 'Inbox', aliases: [] }, { id: '13', name: 'New', aliases: [] }, { id: '14', name: 'VR', aliases: [] }] };
  if (query.includes('stashes')) return { configuration: { general: { stashes: [{ path: '/data' }] } } };
  if (query.includes('findFolder')) return { findFolder: { id: 'f1', path: '/data', basename: 'data', sub_folders: [{ id: 'f2', path: '/data/Inbox', basename: 'Inbox' }] } };
  if (query.includes('count')) return { findScenes: { count: 3 }, findImages: { count: 2 }, findGalleries: { count: 0 } };
  throw new Error('unexpected query ' + query.slice(0, 60));
}
// Task #589: what the asset polls look like (address, cache mode, overlap).
const assetFetches = [];
let statusDelay = 0, statusInFlight = 0, maxStatusInFlight = 0;
w.fetch = async (url, opts) => {
  const u = new URL(url, 'http://stash.test');
  if (u.pathname === '/graphql') {
    const b = JSON.parse(opts.body);
    let data, errors;
    try { data = gql(b.query, b.variables); } catch (e) { errors = [{ message: e.message }]; }
    return { ok: true, json: async () => ({ data, errors }) };
  }
  const m = u.pathname.match(/^\/plugin\/MRStashSourcerer\/assets\/(.+)$/);
  if (m) assetFetches.push({ url: String(url), cache: opts && opts.cache, file: m[1] });
  if (m && m[1] === 'civitai_status.json') {
    statusInFlight++; maxStatusInFlight = Math.max(maxStatusInFlight, statusInFlight);
    try { await sleep(statusDelay); } finally { statusInFlight--; }
  }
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
// Counts how often a Civitai Info row is drawn (task #589: polls must not redraw every row).
let rowRenders = 0;
const origCe = w.React.createElement;
w.React.createElement = function (type, props) {
  if (type === 'div' && props && typeof props.className === 'string' && /^src-row /.test(props.className)) rowRenders++;
  return origCe.apply(this, arguments);
};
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

  // Task #591: the creator and the tags open Stash's own pages in new tabs, one named tab per studio/tag.
  const row0 = d.querySelector('.src-row');
  const studioA = row0.querySelector('.src-open-studio');
  ok(studioA && studioA.getAttribute('href') === '/studios/5/scenes' && studioA.target === 'mrstash-studio-5', 'creator links to their studio\'s scenes, in a named tab');
  const civA = row0.querySelector('.src-open-civitai');
  ok(civA && civA.href === 'https://civitai.com/user/alice/videos' && civA.target === '_blank' && /noreferrer/.test(civA.rel), 'creator\'s Civitai videos open in a new tab');
  const tagA = row0.querySelector('.src-open-tag');
  ok(tagA && tagA.getAttribute('href') === '/tags/21/scenes' && tagA.target === 'mrstash-tag-21' && tagA.textContent === 'sky', 'a tag opens its scene list in a named tab');
  ok(d.querySelectorAll('.src-row')[1].querySelector('.src-open-tag').target === tagA.target, 'the same tag in another row reuses that tab');
  ok(row0.querySelector('.src-open-none') && !row0.querySelector('.src-open-none').getAttribute('href'), 'a tag Stash doesn\'t have yet is not a link');
  ok(row0.querySelector('.src-row-title').target === 'mrstash-scene-1', 'the scene title opens one tab per scene');
  ok(row0.querySelectorAll('.src-open-tags .src-open-link').length === 12 && /\+3 more/.test(row0.querySelector('.src-open-more').textContent), 'tags are capped per row with +N more');
  click(row0.querySelector('.src-open-more'));
  ok(await until(() => row0.querySelectorAll('.src-open-tags .src-open-link').length === 15 && !row0.querySelector('.src-open-more')), '+N more shows the rest');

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

  // ── Collections tab
  const now = Math.floor(Date.now() / 1000);
  settings.MRStashSourcerer = { ...settings.MRStashSourcerer, civitai_sync_root: '/data/civitai',
    civitai_sync_collections: JSON.stringify([
      { id: '100', name: 'Faves', type: 'Image', folder: '/data/civitai/Faves', enabled: true, added: 1 },
      { id: '101', name: 'Old', type: 'Image', folder: '/data/civitai/Old', enabled: true, added: 2, max_files: 5 }]) };
  assets['civitai_sync.json'] = { updated_at: 0, has_api_key: false, root: '/data/civitai', next_round_at: 0,
    loop: { wanted: false, state: 'stopped', heartbeat: now - 5000 }, bytes: 3651534546,
    collections: [
      { id: '100', folder: '/data/civitai/Faves', total: 50, on_disk: 20, left: 30, bytes: 3650722201, backoff_until: now + 3600, backing_off: true,
        backoff_level: 1, last_end: now - 600, last_result: 'rate_limited', last_downloaded: 3, last_skipped: 17, last_error: 'Civitai rate-limited this run; backing off' },
      { id: '101', folder: '/data/civitai/Old', total: null, on_disk: 7, bytes: 812345, last_end: now - 90000, last_result: 'error', last_downloaded: 0, last_skipped: 7,
        last_error: 'something broke' }] };
  const nTasks = tasks.length;
  click(byText('.src-tab-btn', /Collections/));
  ok(await until(() => d.querySelectorAll('.src-ccard').length === 2), 'Collections tab lists the configured collections');
  ok(await until(() => tasks.slice(nTasks).some(t => t.task_name === 'Civitai sync status')), 'an old view is refreshed on open');
  const card = id => d.querySelector(`.src-ccard[data-id="${id}"]`);
  ok(/20 of 50 on disk · 30 left/.test(card('100').textContent), 'collection size, files on disk and files left shown');
  ok(/· 3\.4 GB/.test(card('100').textContent) && /7 on disk · collection size not known yet.*· 793 KB/.test(card('101').textContent),
    'space on disk shown per collection');
  ok(/3\.4 GB on disk/.test(d.querySelector('.src-cs-total').textContent), 'total space on disk shown with the list');
  ok(parseFloat(card('100').querySelector('.src-cbar i').style.width) === 40, 'progress bar filled to on-disk / size');
  ok(/resting until/.test(card('100').textContent) && /Sync now overrides/.test(card('100').textContent), 'backoff shows when it rests until');
  ok(/Last run: rate-limited · 3 new · 17 already had/.test(card('100').textContent), 'last run shown');
  ok(/collection size not known yet/.test(card('101').textContent) && /something broke/.test(card('101').textContent),
    'unknown size and last error shown');
  ok(card('101').querySelector('.src-limit-input').value === '5', 'a collection\'s own limit is shown');
  ok(/Scheduled sync is paused/.test(d.querySelector('.src-cs-status').textContent) && byText('.src-cs-status .src-btn', /Resume scheduled sync/),
    'a stopped sync says so and offers Resume');
  ok(/No key saved/.test(d.querySelector('.src-key-state').textContent), 'no key: says so');

  // API key: save (merged into the settings), only "a key is saved" shown, never the key.
  const setInput = (el, v) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  };
  const nConf = configured.length;
  setInput(d.querySelector('.src-key-input'), '  ' + KEY + ' ');
  click(d.querySelector('.src-key-save'));
  ok(await until(() => configured.length === nConf + 1), 'Save key writes the plugin settings');
  ok(settings.MRStashSourcerer.civitai_api_key === KEY && settings.MRStashSourcerer.folder_tag_rules && settings.MRStashSourcerer.civitai_creator_as === 'performer',
    'key saved trimmed, other settings kept');
  ok(await until(() => /A key is saved/.test(d.querySelector('.src-key-state').textContent)), 'shows that a key is saved');
  const leaks = () => d.body.innerHTML.includes(KEY) || [...d.querySelectorAll('input')].some(i => i.value.includes(KEY));
  ok(d.querySelector('.src-key-input').value === '' && !leaks(), 'the key is cleared from the field and not on the page');
  click(byText('.src-tab-btn', /Folder Tags/)); click(byText('.src-tab-btn', /Collections/));
  ok(!leaks() && /A key is saved/.test(d.querySelector('.src-key-state').textContent), 'still only "a key is saved" after a tab switch');
  click(d.querySelector('.src-key-clear'));
  ok(await until(() => d.querySelector('.src-confirm')) && /Remove the saved Civitai API key/.test(d.querySelector('.src-confirm').textContent),
    'Clear asks in an in-page dialog');
  click(d.querySelector('.src-confirm-cancel'));
  ok(await until(() => !d.querySelector('.src-confirm')) && settings.MRStashSourcerer.civitai_api_key === KEY, 'Cancel keeps the key');
  click(d.querySelector('.src-key-clear'));
  await until(() => d.querySelector('.src-confirm'));
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => !('civitai_api_key' in settings.MRStashSourcerer)) && settings.MRStashSourcerer.folder_tag_rules, 'Clear removes only the key');
  ok(await until(() => /No key saved/.test(d.querySelector('.src-key-state').textContent)), 'shows no key after clearing');
  let n = tasks.length;
  click(d.querySelector('.src-load-mine'));
  ok(await until(() => /Paste your Civitai API key first/.test((d.querySelector('.src-cs .src-error-bar') || {}).textContent || '')) && tasks.length === n,
    'without a key, loading collections asks for one instead of running the task');
  setInput(d.querySelector('.src-key-input'), KEY);
  d.querySelector('.src-key-input').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  ok(await until(() => settings.MRStashSourcerer.civitai_api_key === KEY), 'Enter in the key field saves it');

  // Load my collections, then add one with the default folder and one picked in the library tree.
  n = tasks.length;
  click(d.querySelector('.src-load-mine'));
  ok(await until(() => tasks.length > n && tasks[tasks.length - 1].task_name === 'List my Civitai collections'), 'Load my collections runs the List task');
  ok(await until(() => d.querySelectorAll('.src-found-row').length === 4), 'the account\'s collections are listed');
  const found = name => byText('.src-found-row', new RegExp(name));
  ok(/syncing/.test(found('Faves').textContent) && !found('Faves').querySelector('.src-found-add'), 'one already synced is marked, no Add');
  ok(/left to Civitai Collection Sync/.test(found('Poses').textContent) && !found('Poses').querySelector('.src-found-add'), 'a Model collection says why it can\'t be added');
  ok(/4 collections on the account/.test(d.querySelector('.src-cs .src-success-bar').textContent), 'List result shown');
  click(found('Sky').querySelector('.src-found-add'));
  ok(await until(() => d.querySelector('.src-picker')), 'Add opens the folder picker');
  ok(await until(() => d.querySelectorAll('.src-picker .src-node').length >= 2), 'picker shows the library tree');
  ok(/\/data\/civitai\/Sky Sea/.test(d.querySelector('.src-picker-suggest').textContent), 'picker offers the default folder with the name as a sub-folder');
  let nC = configured.length;
  click(d.querySelector('.src-picker-default'));
  ok(await until(() => configured.length === nC + 1), 'adding writes the collections setting');
  let cols = JSON.parse(settings.MRStashSourcerer.civitai_sync_collections);
  ok(cols.length === 3 && cols[2].id === '300' && cols[2].folder === '/data/civitai/Sky Sea' && cols[2].enabled === true && cols[2].type === 'Image',
    'added with the default folder');
  ok(settings.MRStashSourcerer.civitai_api_key === KEY && cols[1].max_files === 5, 'adding keeps the key and the other collections as they were');
  ok(await until(() => d.querySelectorAll('.src-ccard').length === 3), 'the new collection gets a card');
  click(found('Robots').querySelector('.src-found-add'));
  await until(() => d.querySelectorAll('.src-picker .src-node').length >= 2);
  ok(d.querySelector('.src-picker-ok').disabled, 'picker\'s OK waits for a folder');
  d.querySelector('.src-picker-cancel').focus();
  d.querySelector('.src-picker-cancel').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  ok(await until(() => !d.querySelector('.src-picker')) && d.querySelector('.src-modal'), 'Esc closes the picker, not the modal');
  click(found('Robots').querySelector('.src-found-add'));
  await until(() => d.querySelectorAll('.src-picker .src-node').length >= 2);
  click(byText('.src-picker .src-node', /Inbox/));
  ok(await until(() => /Syncs into \/data\/Inbox\/Robots/.test(d.querySelector('.src-picker-result').textContent)), 'picked folder + name sub-folder shown');
  click(d.querySelector('.src-picker input[type=checkbox]'));
  ok(await until(() => /Syncs into \/data\/Inbox$/.test(d.querySelector('.src-picker-result').textContent)), 'sub-folder can be turned off');
  nC = configured.length;
  click(d.querySelector('.src-picker-ok'));
  ok(await until(() => configured.length === nC + 1) && JSON.parse(settings.MRStashSourcerer.civitai_sync_collections)[3].folder === '/data/Inbox',
    'added into the picked folder');

  // Per-collection on/off, limit, folder, remove (straight into the setting).
  click(card('100').querySelector('.src-ccard-toggle'));
  ok(await until(() => JSON.parse(settings.MRStashSourcerer.civitai_sync_collections)[0].enabled === false), 'toggle turns a collection off');
  ok(await until(() => /off/.test(card('100').querySelector('.src-ccard-title').textContent)), 'card shows it is off');
  const lim = card('100').querySelector('.src-limit-input');
  setInput(lim, '25');
  lim.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  ok(await until(() => JSON.parse(settings.MRStashSourcerer.civitai_sync_collections)[0].max_files === 25), 'limit saved per collection');
  const lim2 = card('101').querySelector('.src-limit-input');
  setInput(lim2, '');
  lim2.dispatchEvent(new w.Event('focusout', { bubbles: true }));
  ok(await until(() => !('max_files' in JSON.parse(settings.MRStashSourcerer.civitai_sync_collections)[1])), 'blank limit falls back to the global one');
  click(byText('.src-ccard[data-id="101"] .src-btn', /Change/));
  await until(() => d.querySelectorAll('.src-picker .src-node').length >= 2);
  ok(/Now: \/data\/civitai\/Old/.test(d.querySelector('.src-picker').textContent), 'folder picker shows the current folder');
  click(byText('.src-picker .src-node', /Inbox/));
  await until(() => !d.querySelector('.src-picker-ok').disabled);
  click(d.querySelector('.src-picker-ok'));
  ok(await until(() => d.querySelector('.src-confirm') && /Change folder\?/.test(d.querySelector('.src-confirm').textContent)), 'a folder change is confirmed first');
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => JSON.parse(settings.MRStashSourcerer.civitai_sync_collections)[1].folder === '/data/Inbox/Old'), 'folder changed');
  click(byText('.src-ccard[data-id="101"] .src-btn', /Remove/));
  await until(() => d.querySelector('.src-confirm'));
  ok(/files in \/data\/Inbox\/Old stay/.test(d.querySelector('.src-confirm').textContent), 'remove says the files stay');
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => !JSON.parse(settings.MRStashSourcerer.civitai_sync_collections).some(c => c.id === '101')), 'remove drops it from the setting');
  ok(await until(() => !card('101')), 'its card goes');
  click(byText('.src-ccard[data-id="100"] .src-btn', /Re-check/));
  await until(() => d.querySelector('.src-confirm'));
  n = tasks.length;
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => tasks.length > n) && tasks[n].task_name === 'Re-check Civitai collection' &&
    tasks[n].args.find(a => a.key === 'collection').value.str === '100', 'Re-check runs its task for that collection');
  ok(await until(() => /forgot 1 download archive/.test((d.querySelector('.src-cs .src-success-bar') || {}).textContent || '')), 'Re-check result shown');

  // Paste a link: runs the Add task, which looks it up on Civitai.
  setInput(d.querySelector('.src-link-input'), 'not a link');
  click(d.querySelector('.src-link-add'));
  ok(await until(() => /Paste a collection link/.test((d.querySelector('.src-cs .src-error-bar') || {}).textContent || '')), 'a bad link is caught');
  setInput(d.querySelector('.src-link-input'), 'https://civitai.com/collections/555?sort=new');
  n = tasks.length;
  click(d.querySelector('.src-link-add'));
  ok(await until(() => tasks.length > n) && tasks[n].task_name === 'Add Civitai collection' &&
    tasks[n].args.find(a => a.key === 'collection').value.str === 'https://civitai.com/collections/555?sort=new' &&
    !tasks[n].args.some(a => a.key === 'folder'), 'pasted link runs the Add task (default folder)');
  ok(await until(() => card('555')), 'the linked collection appears once added');

  // Sync now / per collection / resume / pause, and the live state from the job queue.
  n = tasks.length;
  click(byText('.src-cs-actions .src-btn', /Sync now/));
  ok(await until(() => tasks.length > n) && tasks[n].task_name === 'Sync Civitai collections once' && !tasks[n].args.some(a => a.key === 'collection'),
    'Sync now runs one round');
  n = tasks.length;
  click(byText('.src-ccard[data-id="300"] .src-btn', /Sync now/));
  ok(await until(() => tasks.length > n) && tasks[n].args.find(a => a.key === 'collection').value.str === '300', 'a card\'s Sync now syncs just it');
  n = tasks.length;
  click(byText('.src-cs-status .src-btn', /Resume scheduled sync/));
  ok(await until(() => tasks.length > n) && tasks[n].task_name === 'Sync Civitai collections (keeps running)', 'Resume starts the keeps-running task');
  jobs.push({ id: '90', status: 'RUNNING', description: 'Running plugin task: Sync Civitai collections (keeps running)', progress: 0.2 });
  assets['civitai_sync.json'].loop = { wanted: true, state: 'syncing', heartbeat: now };
  n = tasks.length;
  click(byText('.src-cs-status .src-btn', /Refresh/));
  ok(await until(() => /Scheduled sync is running/.test(d.querySelector('.src-cs-status').textContent), 6000), 'running sync shown as running (job queue)');
  // the loop writes its status again once the Refresh task (which it stepped aside for) is done
  await until(() => tasks.length > n && (assets['civitai_sync_status.json'] || {}).run_id === tasks[n].args.find(a => a.key === 'run_id').value.str);
  assets['civitai_sync_status.json'] = { status: 'running', message: 'Faves: downloading 12.mp4', progress: 30, run_id: 'loop',
    updated_at: now, current: { collection: '100', name: 'Faves', checked: 12, total: 50, new: 2, skipped: 10 } };
  ok(await until(() => /Faves: downloading 12.mp4/.test(d.querySelector('.src-cs-status').textContent), 6000), 'what it is doing now is shown');
  ok(/Faves: downloading 12.mp4/.test(d.querySelector('.src-cs-status').textContent), 'what it is doing now is shown');
  ok(await until(() => /This run: 12 of 50 checked · 2 new · 10 already had/.test(card('100').textContent)) && /syncing/.test(card('100').textContent),
    'the running collection shows its live progress');
  click(byText('.src-cs-status .src-btn', /Pause scheduled sync/));
  ok(await until(() => d.querySelector('.src-confirm')) && /Pause the sync\?/.test(d.querySelector('.src-confirm').textContent), 'Pause asks first');
  n = tasks.length;
  jobs.length = 0;
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => tasks.length > n) && tasks[n].task_name === 'Stop Civitai sync', 'Pause runs Stop Civitai sync');
  ok(await until(() => /Scheduled sync is paused/.test(d.querySelector('.src-cs-status').textContent), 6000), 'paused afterwards');

  // syncState covers the cases the page can't easily show here
  const S = w.MRStashSourcerer.syncState;
  const v = (loop) => ({ loop, collections: [] });
  ok(S(v({ wanted: true, heartbeat: now - 3000 }), []).kind === 'stalled', 'wanted but quiet for 50 min = stalled');
  ok(/restarts by itself on the next scan/.test(S(v({ wanted: true, heartbeat: now - 3000 }), []).detail), 'stalled says how it gets started');
  ok(S(v({ wanted: true, heartbeat: now - 60 }), []).kind === 'handover', 'wanted, fresh heartbeat, no job = stepping aside');
  ok(S(v({ wanted: true, heartbeat: now - 60 }), [{ id: 1, status: 'READY', description: 'Running plugin task: Sync Civitai collections (keeps running)' }]).kind === 'queued', 'queued job');
  ok(S(v({ wanted: false }), [{ id: 1, status: 'RUNNING', description: 'Running plugin task: Sync Civitai collections once' }]).kind === 'once', 'one round running');
  ok(S(v({ wanted: true, heartbeat: now - 60 }), null).kind === 'running' && S(v({ wanted: true, heartbeat: now - 3000 }), null).kind === 'stalled',
    'without the job queue, the heartbeat decides');
  ok(S(null, []).kind === 'unknown', 'no view yet');
  const VR = w.MRStashSourcerer.validRange, VT = w.MRStashSourcerer.validRate;
  ok(VR('4-10') && VR('3') && VR('2.5 - 5') && !VR('10-4') && !VR('abc'), 'range validation matches the engine');
  ok(VT('2M') && VT('500k') && VT('1.5M') && VT('0') && VT('none') && !VT('fast'), 'rate validation matches the engine');
  ok(w.MRStashSourcerer.folderSlug('Sky & Sea!') === 'Sky Sea' && w.MRStashSourcerer.folderSlug('***') === 'collection', 'folder names like the engine\'s slug');

  // Pacing settings: validated, saved merged (numbers as numbers, blank = default).
  click(d.querySelector('.src-pacing-toggle'));
  ok(await until(() => d.querySelector('.src-pacing')), 'pacing settings open');
  const pf = k => d.querySelector(`.src-pacing input[data-key="${k}"]`);
  setInput(pf('civitai_sync_file_sleep'), '10-4');
  ok(await until(() => pf('civitai_sync_file_sleep').classList.contains('src-input-bad')) && d.querySelector('.src-pacing-save').disabled,
    'a bad range is marked and blocks Save');
  setInput(pf('civitai_sync_file_sleep'), '3-6');
  setInput(pf('civitai_sync_rate'), '1M');
  setInput(pf('civitai_sync_max_files'), '100');
  click(byText('.src-pacing .src-check', /PG only/).querySelector('input'));
  nC = configured.length;
  await until(() => !d.querySelector('.src-pacing-save').disabled);
  click(d.querySelector('.src-pacing-save'));
  ok(await until(() => configured.length === nC + 1), 'Save settings writes the plugin settings');
  const ps = settings.MRStashSourcerer;
  ok(ps.civitai_sync_file_sleep === '3-6' && ps.civitai_sync_rate === '1M' && ps.civitai_sync_max_files === 100 && ps.civitai_sync_pg_only === true &&
    !('civitai_sync_interval_hours' in ps) && ps.civitai_api_key === KEY && ps.civitai_sync_collections, 'pacing saved, blanks left to defaults, the rest kept');
  ok(card('300').querySelector('.src-limit-input').placeholder === '100', 'card limit placeholder follows the global cap');
  ok(!leaks(), 'the API key never appears on the page');

  // Moving over from the Docker service: preview (dry run), then import; overlap warning on the card.
  click(d.querySelector('.src-import-toggle'));
  ok(await until(() => d.querySelector('.src-import-source')), 'import panel opens');
  // The state folder is picked in a file browser (files shown), not typed; picking it previews at once.
  let nI = tasks.length;
  click(d.querySelector('.src-import-browse'));
  ok(await until(() => d.querySelector('.src-fb .src-fb-dir')), 'file browser opens on the filesystem Stash sees');
  ok(d.querySelector('.src-fb .src-picker-ok').disabled, 'a folder without state.json can\'t be chosen');
  click(byText('.src-fb .src-fb-dir', /collsync/));
  ok(await until(() => byText('.src-fb .src-fb-dir', /state/)), 'opens a folder');
  click(byText('.src-fb .src-fb-dir', /state/));
  ok(await until(() => d.querySelector('.src-fb .src-fb-hit')) && /state\.json/.test(d.querySelector('.src-fb .src-fb-hit').textContent)
    && /2\.0 KB/.test(d.querySelector('.src-fb .src-fb-hit').textContent), 'files are listed, state.json highlighted');
  ok(/1 collection, 1 download archive/.test(d.querySelector('.src-fb-verdict').textContent) && /Docker faves/.test(d.querySelector('.src-fb-verdict').textContent),
    'says what the state folder holds');
  ok(byText('.src-fb .src-fb-crumb', /collsync/), 'breadcrumbs');
  ok(!d.querySelector('.src-fb .src-picker-ok').disabled, 'the state folder can be chosen');
  click(d.querySelector('.src-fb .src-picker-ok'));
  ok(await until(() => !d.querySelector('.src-fb')) && /\/collsync\/state/.test(d.querySelector('.src-import-source').textContent), 'chosen folder shown');
  ok(d.querySelector('.src-import-map').value === '/media=/data/civitai', 'the guessed mapping is filled in');
  ok(await until(() => tasks.length > nI) && tasks[nI].task_name === 'Import from Civitai Collection Sync', 'choosing it runs the preview');
  const iargs = Object.fromEntries(tasks[nI].args.map(a => [a.key, a.value.str]));
  ok(iargs.dry_run === 'true' && iargs.source === '/collsync/state' && iargs.map === '/media=/data/civitai', 'preview is a dry run with the source and mapping');
  ok(await until(() => d.querySelectorAll('.src-import-row').length === 2), 'preview lists what would happen per collection');
  ok(/will be added/.test(d.querySelector('.src-import-added').textContent) && /1,180 files recognised on disk/.test(d.querySelector('.src-import-added').textContent)
    && /Still syncing in the Docker service/.test(d.querySelector('.src-import-added').textContent), 'preview row: counts and the still-active warning');
  ok(/stays in Docker/.test(d.querySelector('.src-import-kept').textContent), 'Model collections stay with the Docker service');
  ok(!d.querySelector('.src-ccard[data-id="700"]'), 'a preview adds nothing');
  ok(/Preview only: nothing is set up yet\. Import to take over 1 collection/.test(d.querySelector('.src-import-pending').textContent)
    && /Import 1/.test(d.querySelector('.src-import-run-inline').textContent), 'a preview says nothing is set up yet, with Import next to it');
  nI = tasks.length;
  click(d.querySelector('.src-import-run'));
  ok(await until(() => d.querySelector('.src-confirm')), 'Import asks first');
  click(d.querySelector('.src-confirm-ok'));
  ok(await until(() => tasks.length > nI) && tasks[nI].args.some(a => a.key === 'dry_run' && a.value.str === 'false'), 'Import runs for real');
  ok(await until(() => card('700')), 'the imported collection shows up as a card');
  assets['civitai_sync.json'] = { ...assets['civitai_sync.json'], collections: [...assets['civitai_sync.json'].collections,
    { id: '700', folder: '/data/civitai/faves', total: 1300, on_disk: 1180, docker_overlap: { active: true, collections: [],
      message: 'Civitai Collection Sync (Docker) is also syncing this folder (\'Docker faves\'). Turn the collection off in its web UI or stop the container, or both will download into it.' } }] };
  click(byText('.src-cs-status .src-btn', /Refresh/));
  ok(await until(() => card('700').querySelector('.src-coverlap')) && /also syncing this folder/.test(card('700').textContent), 'overlap warning on the card');
  click(d.querySelector('.src-import-toggle'));

  // Switching back keeps the Civitai tab's state; Esc closes.
  click(byText('.src-tab-btn', /Civitai Info/));
  ok(d.querySelectorAll('.src-row-applied').length === 2, 'Civitai tab state survives a tab switch');
  // Task #567: Look up on Civitai runs the look-up task over the library and reports its message.
  const nLook = tasks.length;
  click(byText('.src-btn', /Look up on Civitai/));
  ok(await until(() => tasks.length === nLook + 1), 'Look up on Civitai starts a plugin task');
  const lt = tasks[nLook];
  const lookRun = lt.args.find(a => a.key === 'run_id').value.str;
  ok(lt.task_name === 'Look up Civitai metadata' && lt.args.find(a => a.key === 'scene_ids').value.str === 'all' && lookRun,
     'look-up task gets scene_ids=all and a run id');
  assets['civitai_status.json'] = { status: 'done', run_id: lookRun, progress: 100, message: 'Wrote 2 sidecars and filled 2 scenes.' };
  ok(await until(() => /Wrote 2 sidecars.*Preview again/.test((d.querySelector('.src-success-bar') || {}).textContent || '')),
     'look-up message shown');
  click(byText('.src-tab-btn', /Collections/));
  ok(d.querySelector('.src-pacing') && d.querySelectorAll('.src-found-row').length === 4, 'Collections tab state survives a tab switch');
  ok(nativeDialogs === 0, 'still no native dialogs');
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  ok(await until(() => !d.querySelector('.src-modal')), 'Esc closes the modal');

  // ---- Task #589: the Civitai Info list stays light however long it is open.
  ok(assetFetches.length > 0 && assetFetches.every(f => !/[?&]t=/.test(f.url) && f.cache === 'no-store'),
     'asset polls use one address with cache: no-store (no new cached response per poll)');
  const many = Array.from({ length: 450 }, (_, i) => String(1000 + i));
  assets['civitai_report.json'] = report(many);
  click(d.getElementById('src-nav-btn'));
  ok(await until(() => d.querySelectorAll('.src-row').length === 200), 'a long report draws its first 200 rows');
  ok(/Showing 200 of 450/.test(d.querySelector('.src-more').textContent) && /Apply 450 selected/.test(d.querySelector('.src-footer').textContent),
     'the rest are counted, and still selected');
  click(d.querySelector('.src-more-btn'));
  ok(await until(() => d.querySelectorAll('.src-row').length === 400), 'Show more draws the next 200');
  click(d.querySelector('.src-more-btn'));
  ok(await until(() => d.querySelectorAll('.src-row').length === 450) && !d.querySelector('.src-more'), 'all rows drawn, no Show more left');
  const search = d.querySelector('.src-search');
  const inSetter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
  inSetter.call(search, '/data/civitai/1'); search.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok(await until(() => d.querySelectorAll('.src-row').length === 200), 'a new filter starts again at 200 rows');
  inSetter.call(search, ''); search.dispatchEvent(new w.Event('input', { bubbles: true }));
  ok(await until(() => d.querySelectorAll('.src-row').length === 200), 'clearing the filter: 200 rows again');

  // Toggling one row's checkbox redraws that row only.
  let r0 = rowRenders;
  click(d.querySelectorAll('.src-row-check')[5]);
  ok(await until(() => /Apply 449 selected/.test(d.querySelector('.src-footer').textContent)), 'one row deselected');
  ok(rowRenders - r0 === 1, `toggling a row redraws just that row (${rowRenders - r0})`);

  // A running task: polls never overlap, and an unchanged status redraws no rows.
  statusDelay = 1500; maxStatusInFlight = 0;
  let nA = tasks.length;
  click(d.querySelectorAll('.src-row .src-btn')[0]);
  ok(await until(() => tasks.length === nA + 1) && tasks[nA].task_name === 'Apply Civitai Info', 'Apply one starts the task');
  const runA = tasks[nA].args.find(a => a.key === 'run_id').value.str;
  assets['civitai_status.json'] = { status: 'running', run_id: runA, progress: 40, message: 'Applying 1 scene…' };
  ok(await until(() => /Applying 1 scene/.test((d.querySelector('.src-progress-msg') || {}).textContent || ''), 4000), 'progress shown');
  r0 = rowRenders;
  await sleep(3500);
  ok(maxStatusInFlight === 1, `status polls never overlap on a slow server (max in flight ${maxStatusInFlight})`);
  ok(rowRenders === r0, `an unchanged status redraws no rows (${rowRenders - r0} row renders)`);
  statusDelay = 0;
  assets['civitai_status.json'] = { status: 'done', run_id: runA, progress: 100, message: 'Updated 1 scene.', failed: [] };
  ok(await until(() => d.querySelectorAll('.src-row-applied').length === 1, 4000), 'the run finishes and its row is marked');

  // Task #591: a background (hidden) tab doesn't poll, and catches up once it's visible again.
  let hidden = false;
  Object.defineProperty(d, 'hidden', { configurable: true, get: () => hidden });
  const statusPolls = () => assetFetches.filter(f => f.file === 'civitai_status.json').length;
  nA = tasks.length;
  click(d.querySelectorAll('.src-row .src-btn')[1]);
  ok(await until(() => tasks.length === nA + 1), 'an Apply starts (hidden tab check)');
  hidden = true;
  await sleep(800);
  const hp = statusPolls();
  await sleep(2500);
  ok(statusPolls() === hp, `no status polls while the tab is hidden (${statusPolls() - hp})`);
  hidden = false;
  ok(await until(() => statusPolls() > hp, 3000), 'polling resumes when the tab is visible again');
  const runH = tasks[nA].args.find(a => a.key === 'run_id').value.str;
  assets['civitai_status.json'] = { status: 'done', run_id: runH, progress: 100, message: 'Updated 1 scene.', failed: [] };
  ok(await until(() => d.querySelectorAll('.src-row-applied').length === 2, 4000), 'that run finishes too');

  // Closing the modal mid-run stops the status poll.
  nA = tasks.length;
  click(d.querySelectorAll('.src-row .src-btn')[1]);
  ok(await until(() => tasks.length === nA + 1), 'another Apply starts');
  await sleep(800);
  w.MRStashSourcerer.close();
  ok(!d.querySelector('.src-modal'), 'modal closed mid-run');
  await sleep(100);
  const polls = assetFetches.length;
  await sleep(2000);
  ok(assetFetches.length === polls, `no polling after the modal closed (${assetFetches.length - polls} more fetches)`);

  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.log('FAIL exception ' + e.stack); process.exit(1); });

// Task #597: Stash's filter sidebar marks red (excluded) items as "not ..." so they don't read as
// "switched off". Stash's own class names; a rename upstream would silently drop the hint.
{
  const css = fs.readFileSync(path.join(__dirname, '..', 'MRStashSourcerer.css'), 'utf8');
  const rule = sel => { const m = css.match(new RegExp(sel.replace(/[.:]/g, '\\$&') + '\\s*\\{([^}]*)\\}')); return m ? m[1] : ''; };
  ok(/content:\s*"not "/.test(rule('.excluded-object-label::before')), 'red filter items are labelled "not"');
  ok(/content:\s*"Hides anything with:"/.test(rule('.excluded-list::before')), 'the red list says it hides matches');
}
