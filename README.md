# MRStash Sourcerer

A Stash plugin that fills your library in from where the files came from. It can also **download your Civitai collections into the library over time** (see [Civitai collection sync](#civitai-collection-sync)). It adds a **wand button** to Stash's navbar. The button opens a modal with three tabs:

1. **Civitai Info.** Sourcerer's own [collection sync](#civitai-collection-sync), or the separate [Civitai Collection Sync](../CivitaiCollectionSync) service, writes a `.json` sidecar next to every file it downloads (`48213380.mp4` → `48213380.json`). For every scene whose file has one, Sourcerer fills in:
   - **title**: the post title, or the uploaded filename if it says something (`ComfyUI_00042_` doesn't);
   - **details**: the post description as text, the prompt, the creator and the links;
   - **date** (published, else created) and **code** (the Civitai image id);
   - **URLs**: image page, post page, model page and creator profile;
   - **creator**: a studio named after the Civitai username, with its profile URL, avatar and the parent studio "Civitai". It can be a performer instead, both, or neither;
   - **tags**: the post's tags, then the image's Civitai tags.

   **Preview** lists every scene that would change and what would change: the new title, date, studio, URLs and each tag. New tags and studios are marked *(new)*. Nothing is written until you **apply**, either everything selected or one row at a time. By default only empty fields are filled, and URLs and tags are only ever added, so a second run changes nothing. **Options** holds the settings below. They're saved as the plugin's settings, so the scan hook uses them too.

2. **Folder Tags.** Pick a library folder in the tree, then add tags to (or remove them from) every scene, image and gallery in it and its sub-folders. With *save as a rule* on, new files that a scan finds under that folder get the same tags automatically. The rules list shows every saved rule. You can delete rules there, re-apply all of them to what's already in their folders, and **import** the rules the Filename Sanitizer (MRStashSanitize) has saved.

3. **Collections.** Sets up and watches the [Civitai collection sync](#civitai-collection-sync): your API key, which collections go into which library folder, how far each one has got, and the pacing. See [The Collections tab](#the-collections-tab).

A new scene found by a scan gets both automatically: first the tags from matching folder rules, then the Civitai info if its file has a sidecar. Images and galleries get folder rule tags only.

The modal stays open while a task runs (only **Esc**, the ✕ or a click on the backdrop closes it, and none of them work while something is running). Switching tabs keeps each tab's work.

Confirmations (adding or removing tags on a folder, deleting a rule, importing Sanitize's rules, and in Collections clearing the key, removing or re-checking a collection, changing its folder and pausing the sync) open in an in-page dialog rather than the browser's `confirm()` box, which embedded browsers such as the headset's web view don't show. **Enter** or the confirm button goes ahead; **Esc**, *Cancel* or a click outside cancels. **Tab** stays inside the dialog, and focus goes back where it was when it closes.

## Install

From the MRStash plugin index (once it's listed there; see *Status*), or by hand: copy this folder (`MRStashSourcerer.yml`, `.py`, `.js`, `.css`, `civitai_sync.py`, `assets/`) into Stash's `plugins/` directory, then **Settings → Plugins → Reload plugins**. Reload the page, and the wand appears in the navbar. The plugin runs `python3` with only the standard library, so the stock Stash container needs nothing extra.

The Civitai sidecars have to be readable by Stash at the same paths it sees the media. That's the case when Civitai Collection Sync writes into a folder that's in your Stash library.

## Settings

Edit these in the Civitai Info tab's **Options**, or under Settings → Plugins → MRStashSourcerer.

| Setting | Default | What it does |
|---|---|---|
| `civitai_creator_as` | `studio` | `studio`, `performer`, `both` or `none` |
| `civitai_parent_studio` | `Civitai` | parent of the creator studios; `-` for none |
| `civitai_tag_mode` | `all` | `all` (creates missing tags), `existing` (only tags Stash already has), `none` |
| `civitai_max_tags` | `0` | at most this many Civitai tags per scene; 0 = all |
| `civitai_extra_tags` | | comma-separated tags added to every matched scene, e.g. `Civitai` |
| `civitai_overwrite` | off | replace title, details, date, code and studio that are already set (URLs and tags are never removed) |
| `civitai_skip_prompt` | off | leave the prompt out of the details |
| `civitai_path_filter` | | comma-separated; Preview/Apply only look at scenes whose path contains one of these. The hook ignores it |
| `civitai_disable_hook` | off | don't fill new scenes on scan (folder rules still run) |
| `folder_tag_rules` | `[]` | JSON, managed by the Folder Tags tab: `[{"folder_path": "/data/Inbox", "tags": [{"id": "12", "name": "Inbox"}], "kinds": ["scenes", "images", "galleries"]}]` |

## Tasks

These are also under Settings → Tasks → Plugin Tasks, and the headset could run them. The modal uses them too.

| Task | `mode` | Does |
|---|---|---|
| Preview Civitai Info | `civitai_preview` | Dry run over the library. Writes `assets/civitai_report.json` |
| Apply Civitai Info | `civitai_apply` | Applies `scene_ids` (`all` = everything in the last preview, or comma-separated ids). Each scene is planned again from its current state before it's written |
| Apply Folder Tag Rules | `folder_rules_apply` | Adds every rule's tags to everything already in its folder |

While a task runs, it writes its progress to `assets/civitai_status.json`. The status includes the `run_id` the modal passed in, so the modal can't mistake an earlier run's "done" for its own. The hook (`Scene/Image/Gallery.Create.Post`) runs the folder rules and, for new scenes, the Civitai info.

### From a shell

The Civitai part also runs against any Stash server without the UI:

```
python3 MRStashSourcerer.py --stash http://stash:9999 --api-key-file key.txt \
    --map /data/civitai=/srv/civitai-collections --dry-run
```

`--map STASH_PATH=LOCAL_PATH` says where this machine sees the files Stash sees, and also limits the run to scenes under STASH_PATH. `--help` lists the rest (`--scene`, `--path-filter`, `--overwrite`, `--creator-as`, `--tags`, `--max-tags`, `--add-tag`, `--no-prompt`).

## Civitai collection sync

Sourcerer can do what the [Civitai Collection Sync](../CivitaiCollectionSync) Docker service does, inside Stash: copy your Civitai image and video collections into library folders, slowly, and keep them up to date as you add to them. Stash then scans each new file, so the scan hook adds folder rule tags and the Civitai info straight away.

It behaves like Civitai Collection Sync:

- **Sees your collections.** *List my Civitai collections* lists every collection on the account, private ones included. It uses Civitai's internal tRPC API (`collection.getAllUser`) and decodes its packed answers. You can also add a collection by pasting its link.
- **Works like rsync, but never deletes.** Each collection syncs into its own folder inside the Stash library. A run fetches only the files it doesn't have yet: it checks a per-collection download archive and whether the file exists. Files removed from the collection on Civitai stay on disk. A file you delete locally isn't downloaded again; *Re-check* brings it back.
- **Throttled and resumable.** It sleeps before every file (4–10 s) and between API calls (2–5 s), caps bandwidth (2 MB/s per download) and takes at most 300 new files per collection per round. Partial downloads stay as `<id>.<ext>.part` and continue (HTTP `Range`) on the next try or run.
- **Backs off on 429s.** Inside a run, a 429 waits 120 s (random up to 3×, or longer if Civitai says so) and retries 4 times. After a run that saw a 429, the collection rests for 30 min, then 1 h, 2 h and so on up to 24 h, and the round stops so the other collections aren't hit. A clean run resets the backoff.
- **Videos** come from `image.civitai.com` at full quality (`transcode=true,original=true,quality=100`) first. The `image-b2` media cache, which answers 404 for collection videos, is only the fallback (task #303).
- **Metadata next to every file.** Each file gets the same sidecar Civitai Collection Sync writes (`48213380.mp4` → `48213380.json`, schema `civitai-collection-sync/1`): title, tags, prompt, author, rating, dates and Civitai's raw answers. It costs up to three extra API calls per file (`tag.getVotableTags`, `image.getGenerationData`, `post.get`). The sidecar is written before the file is moved into place, so Stash's scan always finds both. Files already on disk without a sidecar get one, up to 200 per collection per round, and Sourcerer then fills in their scene, since the scan hook only sees new scenes. Images that carry a ComfyUI graph also get `<id>.workflow.json` (and `<id>.prompt.json`), the same as `collsync/comfy.py`.
- Files are named `<image id>.<ext>`. Collections of type **Image** (images and videos) and **Post** are synced. **Model** collections (pose packs, workflows) are listed but not synced; Civitai Collection Sync still does those.

### The Collections tab

![The Collections tab while the scheduled sync runs](docs/screenshots/collections-desktop.png)

From top to bottom:

- **Status.** Whether the scheduled sync is actually running, read from Stash's job queue and the sync's heartbeat. It says *running* (with what it's doing now and how far the round has got), *queued* (behind other Stash tasks), *stepping aside* (it let another task go first and queues itself again after it), *syncing one round*, *paused*, or *should be running but isn't* (Stash restarted or the task was cancelled; it says how to start it again). **Sync now** runs one round over every collection that's on. **Pause scheduled sync** runs *Stop Civitai sync* (after asking), and **Resume scheduled sync** starts the keeps-running task. **Refresh** recounts files on disk. A running sync steps aside for a moment to let that happen.
- **Civitai API key.** Paste the key and **Save key** (or press Enter). It goes into the `civitai_api_key` plugin setting, and the field empties. From then on the page only says **A key is saved** or **No key saved**. It never puts the saved key back into the page. Paste a new key to replace it, or **Clear** it (after asking).
- **Synced collections.** One card per collection:
  - its name (linked to Civitai) and type, and an **On/Off** switch that leaves it out of the rounds;
  - its folder, with **Change** to pick another one in the library tree;
  - a progress bar with *N of M on disk · K left* (the collection size comes from the last sync that listed it);
  - while it syncs, this run's *checked / new / already had*;
  - the last run (*done*, *stopped at the per-round cap*, *rate-limited* or *error*, its counts and when);
  - after a 429, **resting until** a time (*Sync now* overrides it);
  - the last error;
  - **Max new files / round**: this collection's own cap. Blank uses the global one, and 0 means no cap;
  - **Sync now** (just this collection, now), **Re-check all** and **Remove**. Remove leaves the files where they are.
- **Add collections.** **Load my collections from Civitai** lists the account's collections, private ones too. Ones already synced are marked, and Model collections say why they can't be added. **Add** opens the folder picker. Or **paste a collection link**, choose a folder (or leave it to the default folder) and press **Add**. A pasted link is looked up on Civitai first, through the *Add Civitai collection* task.
- **Pacing and settings.** Hours between rounds, max new files per collection per round, seconds before each file and between API calls (a number or a range like `4-10`), bandwidth cap (`2M`, `500k`, `0` = none), the 429 wait, the pause between collections, metadata backfills, PG only, workflows, scanning, and the **default folder** for new collections. Blank fields use the default shown in them, and invalid values are marked red and can't be saved. A running sync picks the new values up the next time it steps aside or hands over (within 40 minutes).

The **folder picker** is an in-page dialog showing the Stash library tree (the same one Folder Tags uses), so only folders inside the library can be picked. By default the collection goes into a new sub-folder named after it (*In a new sub-folder named …*), and with a default folder set, **Use the default folder** skips the tree. Esc or *Cancel* closes the picker but leaves the modal open.

<p><img src="docs/screenshots/collections-phone.png" width="260" alt="The Collections tab on a phone"> <img src="docs/screenshots/collections-folder-picker-phone.png" width="260" alt="The folder picker on a phone"></p>

![Adding collections](docs/screenshots/collections-add.png)

On a phone the modal fills the screen. Buttons and fields get bigger, and the fields use 16 px text so iOS doesn't zoom into them. While the tab is showing, it re-reads the status every 10 s, or every 4 s while something runs. It keeps everything, including the list from Civitai and unsaved pacing edits, when you switch tabs. Turning a collection on or off, changing its folder or limit, removing it, and adding one from the list are written straight into the `civitai_sync_collections` setting. They don't wait for the sync to step aside, and a running sync picks them up the next time it hands over. (The screenshots are from a mock-up harness with made-up data, not a live Stash.)

### The API key

Paste your Civitai API key (civitai.com → avatar → *Account settings* → *API Keys*) into the Collections tab's **Civitai API key** field, or into **Settings → Plugins → MRStashSourcerer → Civitai sync: API key** (`civitai_api_key`). It is sent only to the Civitai API, as a header that isn't forwarded on redirects. It never goes to the image CDN. Sourcerer never writes it to a log, a status file or anything under `assets/`. Every message is checked and the key is replaced with `***` if it ever turns up.

**Anyone who can use this Stash can read the key.** Stash keeps plugin settings in its `config.yml` and returns them to any logged-in browser (Settings → Plugins shows them, and so does the `configuration` GraphQL query). Only use it on a Stash you trust everyone with, and set a Stash password if it's reachable by others.

### Setting it up

In the Collections tab: paste the key, optionally choose a default folder under *Pacing and settings*, press **Load my collections from Civitai** and **Add** the ones you want, then press **Resume scheduled sync**. Without the UI:

1. Paste the API key as above. Optionally set **Civitai sync: default folder** (`civitai_sync_root`), a library folder such as `/data/civitai`.
2. Run **List my Civitai collections** (Settings → Tasks → Plugin Tasks). It writes `assets/civitai_collections.json`.
3. Add collections with the **Add Civitai collection** task (`mode: collections_add`). It takes `collection`, which is the id or a link like `https://civitai.com/collections/123456`, `folder`, which defaults to `<default folder>/<collection name>`, and optionally `max_files`. Through GraphQL:
   ```
   mutation { runPluginTask(plugin_id: "MRStashSourcerer", task_name: "Add Civitai collection",
     args: [{key: "collection", value: {str: "https://civitai.com/collections/123456"}},
            {key: "folder", value: {str: "/data/civitai/faves"}}]) }
   ```
   Or edit **Civitai sync: collections** (`civitai_sync_collections`) yourself: `[{"id": "123456", "name": "Faves", "type": "Image", "folder": "/data/civitai/faves", "enabled": true}]`. An optional `"max_files": 50` caps that collection's new files per round instead of `civitai_sync_max_files` (0 = no cap). The folder is the path as **Stash** sees it, and it must be inside one of Stash's library folders. Stash needs write access there (a library mounted `:ro` won't work). Changing a collection's folder starts it afresh there. The old folder keeps its files.
4. Run **Sync Civitai collections (keeps running)**.

Moving over from Civitai Collection Sync: point each collection at the folder it already fills. Files already there are skipped, not downloaded again, and their sidecars are kept. Stop the Docker service's sync for those collections, so the two don't both download into the same folder.

### Keeping it going: how "over time" works

Stash plugins have no background service, and **Stash runs one job at a time**. A plugin task that loops forever would hold up every scan, generate and auto-tag behind it. Re-triggering a short task on a timer needs something outside Stash, like cron or an open browser. So the sync is a long-running task that **steps aside**:

- **Sync Civitai collections (keeps running)** runs a round (every enabled collection in turn), waits until the next round is due (`civitai_sync_interval_hours`, 6 by default) and runs it, and so on.
- Before every file, and every 30 s while waiting, it looks at Stash's job queue. If another job is waiting (a scan you started, or the scan it just asked for itself), it first asks Stash to scan the new files, then queues itself again and ends. Those jobs run first, then the sync carries on where it stopped. The round's progress, including where it was in each collection's listing, is kept in the state file. A collection's listing is cached for the rest of the round, so carrying on doesn't list it again.
- It also hands over to a fresh copy of itself every 40 minutes. A plugin task's session cookie stops working after Stash's session max age when Stash has a password, and the fresh copy gets a new one.
- Stopping:
  - **Stop Civitai sync** ends it at its next step, along with the round in progress.
  - **Cancel** in Stash's task list kills it at once (the state is saved after every file, and a half-done download resumes). Stash restarts kill it too. While the sync is still meant to be running, the scan hook queues it again on the next scan that adds a file, once it has gone 15 minutes without a heartbeat. So to stop it for good, use *Stop Civitai sync*.
- **Sync Civitai collections once** runs one round now (or finishes the round in progress) and ends. With `collection` it syncs just that collection now, ignoring its backoff (collsync's *Sync now*).

This relies on Stash's job descriptions reading `Running plugin task: <task name>`, which is how it tells its own queued copies from other jobs. If a future Stash changes that, the worst case is that two copies keep handing over to each other. Run *Stop Civitai sync* and start it again.

### Tasks

| Task | `mode` | Does |
|---|---|---|
| Sync Civitai collections (keeps running) | `collections_sync` | the loop above |
| Sync Civitai collections once | `collections_sync_once` | one round; `collection` = just that one, now, ignoring backoff |
| Stop Civitai sync | `collections_stop` | ends the loop and the round in progress |
| List my Civitai collections | `collections_list` | writes `assets/civitai_collections.json` |
| Civitai sync status | `collections_status` | refreshes `assets/civitai_sync.json` (files on disk, files left) |
| Add Civitai collection | `collections_add` | `collection`, `folder`, `enabled`, `max_files`; adding one that's there changes its folder, on/off or limit |
| Remove Civitai collection | `collections_remove` | `collection`; stops syncing it, its files stay |
| Re-check Civitai collection | `collections_recheck` | `collection`; forgets what was downloaded, so the next run looks at every item again (deleted files come back) |

Every mode accepts `run_id`, which is echoed in the status file, so a UI can tell its run from an earlier one.

### Files the UI reads (all in `assets/`, no secrets)

| File | What |
|---|---|
| `civitai_sync_status.json` | the running task: `status` (`running`, `done`, `error`), `message`, `progress`, `run_id`, `current` (collection, checked / total, new, skipped) |
| `civitai_sync.json` | every configured collection: folder, on/off, its own `max_files`, `total` (collection size), `on_disk`, `left`, `backoff_level` / `backoff_until` / `backing_off`, `last_result` (`ok`, `capped`, `rate_limited`, `error`), `last_error`, last run's counts; plus the loop (`wanted`, `alive`, `state`), `next_round_at`, the round in progress and the pacing settings |
| `civitai_collections.json` | the account's collections from the last *List*: id, name, type, private or public, `syncable` (with a reason if not), whether it's set up and where, a suggested folder |

The state itself (`civitai_sync_state.json`: per-collection status, backoff, the round in progress, the loop's heartbeat; `civitai_sync_archives/<collection>-<folder hash>.txt`: downloaded image ids; `civitai_sync_listings/`: the current round's listings) is in `assets/` too, unless you set **Civitai sync: state folder** (`civitai_sync_state_dir`). Set it to a folder outside the plugin (e.g. `/root/.stash/sourcerer-state`) to keep the state when the plugin is reinstalled or updated from the index. Losing the state is harmless for files already on disk (they're skipped), but files you deleted locally would come back, and the backoff starts over.

### Sync settings

| Setting | Default | |
|---|---|---|
| `civitai_api_key` | | your Civitai API key |
| `civitai_sync_collections` | `[]` | JSON, managed by the Collections tab (or the Add/Remove tasks); each entry may have its own `max_files` |
| `civitai_sync_root` | | default parent folder for new collections |
| `civitai_sync_interval_hours` | 6 | a round starts this long after the previous one ended (at least 0.25) |
| `civitai_sync_max_files` | 300 | new files per collection per round; 0 = no cap. A collection's own `max_files` overrides it |
| `civitai_sync_file_sleep` | `4-10` | seconds before each file (random in the range) |
| `civitai_sync_api_sleep` | `2-5` | seconds between API calls |
| `civitai_sync_rate` | `2M` | bandwidth cap per download (`500k`, `1.5M`); `0` = none |
| `civitai_sync_sleep_429` | 120 | seconds to wait after a 429 inside a run (random up to 3×) |
| `civitai_sync_pause_between` | 30 | seconds between collections |
| `civitai_sync_max_backfill` | 200 | sidecars for files already on disk, per collection per round |
| `civitai_sync_pg_only` | off | off = every rating (browsing level 31) |
| `civitai_sync_no_workflows` | off | don't write `.workflow.json` / `.prompt.json` |
| `civitai_sync_no_scan` | off | don't ask Stash to scan new files |
| `civitai_sync_site` | `https://civitai.red` | API site (civitai.com hides adult content from the API) |
| `civitai_sync_state_dir` | `assets/` | where the state and archives live |

With the defaults, a 3,000-file collection fills in about 10 rounds (2–3 days), the same as Civitai Collection Sync.

### Why not gallery-dl

The stock Stash container has `python3` but no pip packages, and Sourcerer only uses the standard library. So the parts of gallery-dl that Civitai Collection Sync used are ported to `urllib` in `civitai_sync.py`: the tRPC calls (`collection.getAllUser` / `getById`, `image.getInfinite`, `post.getInfinite`, `post.get`, `tag.getVotableTags`, `image.getGenerationData`) with the same headers and cursor paging; the packed-answer decoding; the media URL rules; resumable `.part` downloads; the rate cap; and the 429 handling. Civitai's internal API is undocumented and can change. If listing or syncing starts failing with "answered in an unexpected shape", compare `civitai_sync.py` with gallery-dl's `extractor/civitai.py`.

## Tests

```
python3 -m unittest discover -s tests                         # the Python side (no network)
NODE_PATH=~/dev/cloudcli/node_modules node tests/ui_test.js   # the UI in jsdom (needs jsdom, react, react-dom)
```

The Python tests use a fake Stash. They cover the sidecar → scene values, dry runs that write nothing, a preview followed by applying a selection, idempotence, overwrite and tag modes, settings parsing, folder rule matching, and the hook doing both jobs. The UI test fakes GraphQL and the asset files. It covers the navbar button, opening the modal, Preview starting the task and ignoring a stale status, the report rows, the selection and *Apply N selected* sending only those ids, saving options without losing the rules, the folder tree, importing Sanitize's rules, the confirm dialog (focus, Tab, Esc cancels without closing the modal, Enter confirms, Cancel and confirm on rule delete, no native dialogs), a tab switch keeping state, and Esc. For the Collections tab it covers the cards (size, on disk, left, the bar, backoff, last run and error), the API key (saved trimmed and merged, then only "a key is saved"; never in the page or any field; Clear asks first and removes only the key; nothing runs without a key), loading the account's collections, adding one with the default folder or one picked in the library tree (with and without the name sub-folder), Esc closing only the picker, on/off, the per-collection limit (and blank going back to the global one), changing the folder, remove and re-check (each asking first), a pasted link running the Add task, Sync now for all or one collection, Resume and Pause, the running state and live progress from the job queue and status file, the stalled, stepping-aside, queued and one-round states, range and rate validation, saving the pacing settings, and the tab keeping its state across switches. `tests/test_civitai_sync.py` runs the collection sync against a fake Civitai (packed tRPC answers, paged listings, Range requests, scripted 429s and 404s) and a fake Stash (library folders, job queue, scans, plugin settings), with a fake clock. It covers listing private collections, downloading only what's new, files on disk kept and given a sidecar, never deleting (files removed on Civitai or deleted locally), re-check, the sleep before each file and between API calls, the per-round cap, the bandwidth cap, resuming a `.part` and a broken-off download, the video CDN-then-media-cache order, 429s (waiting inside the run, then 30 min / 1 h / 2 h rest, the round stopping, a clean run resetting it, a persistent 429 on a download), *sync now* ignoring the backoff, folders outside the library being refused, Post collections, stepping aside for queued jobs and carrying on mid-collection without listing again, waiting for and running the next round, the 40-minute handover, a second queued copy taking over, stop, the hook restarting a quiet loop, a collection's own `max_files` overriding the global cap, add/remove keeping the other settings, and that the API key goes only to the API and never into a file, log line, Stash call or error. `tests/` is `export-ignore`d, so it isn't shipped in the plugin zip.

## Where things came from

- **Civitai Info** is a port of `CivitaiCollectionSync/stash-plugin/CivitaiSceneInfo` (`civitai_scene_info.py`) with the same rules and output. Its settings are prefixed `civitai_` here, and its filename-index fallback (`--dir`) was left out. Don't run both plugins' hooks on the same library. They'd each fill the same scenes, which does no harm, but it's twice the work.
- **Civitai collection sync** is a port of `CivitaiCollectionSync/collsync` (`civitai.py`, `runner.py`, `scheduler.py`, `state.py`, `sidecar.py`, `comfy.py`) and of the parts of gallery-dl's Civitai extractor it relied on, with the same defaults and the same sidecar format. Not ported: Model collections (with unpacking .zip packs) and the filename pattern setting. The web UI became the Collections tab (task #444).
- **Folder Tags** is MRStashSanitize's Folder Tags tab and hook (task #305), with the same rule format. Sourcerer keeps its own `folder_tag_rules`. If both plugins have a rule for the same folder, both tag new files there, which does no harm because tags are only ever added.

## Status

- Not yet tested against a live Stash. Both test suites pass on fakes. The Collections tab hasn't been opened in a real Stash or on a real phone either. Check that the job queue's descriptions read `Running plugin task: …` (the running/paused state depends on it), and that the folder picker and the cards fit on a phone. The collection sync hasn't talked to the real Civitai yet either: before leaving it running, add one small collection, run *Sync Civitai collections once* and check the files, their `.json` and that Stash scanned them. Then check that a scan you start while the loop runs isn't held up for more than about 30 s. Before relying on it, run a Preview on a real library and apply a handful of rows.
- Not in MRStashRepository's `plugins.txt` yet. Add `MRStashSourcerer https://github.com/mrtoadx/MRStashSourcerer.git` there once this is pushed.

## History

- **2026-12-19 (task #444):** the Collections tab (2.2.0). It covers the API key (save, *a key is saved*, clear; the key is never shown), loading your collections or pasting a link, a folder picker limited to the library, on/off, folder and a per-collection limit (new in the engine: `max_files` per collection), progress per collection, whether the scheduled sync is really running, Sync now, Pause/Resume, and the pacing settings. It uses the in-page dialogs only.

- **2026-12-19 (task #443):** the Civitai collection download moved into Sourcerer (2.1.0): `civitai_sync.py`, a standard-library port of Civitai Collection Sync's listing, downloading, pacing, backoff, archives, sidecars and ComfyUI workflows. It runs as plugin tasks that step aside for other Stash jobs, and asks Stash to scan the new files. A later task adds its UI.
- **2026-12-19 (task #436):** the three `window.confirm()` prompts in Folder Tags became an in-page dialog (2.0.1), since embedded browsers don't show native dialogs.
- **2026-12-19 (task #384):** became this Stash plugin (2.0.0). The Tampermonkey userscript that used to be here (select text → search Stash, send links to JDownloader) moved to MRStashDocs as `userscripts/mrstash-sourcerer/`, with its tests and docs (install, iOS, rule format). Its history in this repo goes up to `f95af6c`.
- **2026-12-18 (task #290):** the Firefox extension "Scenes Toolkit" was rewritten as that userscript. The extension is in the history up to `924008e`.
- **`4498e61` (2026-09-07):** initial import of the Firefox extension.
