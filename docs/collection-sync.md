# Civitai collection sync

[← README](../README.md)

Sourcerer can do what the [Civitai Collection Sync](../../CivitaiCollectionSync) Docker service does, inside Stash: copy your Civitai image and video collections into library folders, slowly, and keep them up to date as you add to them. Stash then scans each new file, so the scan hook adds folder rule tags and the Civitai info straight away.

It behaves like Civitai Collection Sync:

- **Sees your collections.** *List my Civitai collections* lists every collection on the account, private ones included. It uses Civitai's internal tRPC API (`collection.getAllUser`) and decodes its packed answers. You can also add a collection by pasting its link.
- **Works like rsync, but never deletes.** Each collection syncs into its own folder inside the Stash library. A run fetches only the files it doesn't have yet: it checks a per-collection download archive and whether the file exists. Files removed from the collection on Civitai stay on disk. A file you delete locally isn't downloaded again; *Re-check* brings it back.
- **Throttled and resumable.** It sleeps before every file (4–10 s) and between API calls (2–5 s), caps bandwidth (2 MB/s per download) and takes at most 300 new files per collection per round. Partial downloads stay as `<id>.<ext>.part` and continue (HTTP `Range`) on the next try or run.
- **Backs off on 429s.** Inside a run, a 429 waits 120 s (random up to 3×, or longer if Civitai says so) and retries 4 times. After a run that saw a 429, the collection rests for 30 min, then 1 h, 2 h and so on up to 24 h, and the round stops so the other collections aren't hit. A clean run resets the backoff.
- **Videos** come from `image.civitai.com` at full quality (`transcode=true,original=true,quality=100`) first. The `image-b2` media cache, which answers 404 for collection videos, is only the fallback (task #303).
- **Metadata next to every file.** Each file gets the same sidecar Civitai Collection Sync writes (`48213380.mp4` → `48213380.json`, schema `civitai-collection-sync/1`): title, tags, prompt, author, rating, dates and Civitai's raw answers. Since 2.7.0 it also has the generation recipe at the top level: `negative_prompt`, `generation` (steps, sampler, CFG, seed, size, clip skip, model name and hash, scheduler), `resources` (checkpoint and LoRAs with version ids and strengths), `hashes` (`model`, `lora:<name>`) and `civitai_resources` (version ids and weights), so [LewdGen](recipes.md) can start from it. It costs up to three extra API calls per file (`tag.getVotableTags`, `image.getGenerationData`, `post.get`). The sidecar is written before the file is moved into place, so Stash's scan always finds both. Files already on disk without a sidecar get one, up to 200 per collection per round, and Sourcerer then fills in their scene, since the scan hook only sees new scenes. Images that carry a ComfyUI graph also get `<id>.workflow.json` (and `<id>.prompt.json`), the same as `collsync/comfy.py`.
- Files are named `<image id>.<ext>`. A file already in the folder whose name starts with the image id (`48213377.jpeg`, `48213377_old name.png`) counts as had too, whatever its extension, so files from another tool or another filename pattern aren't downloaded again.
- Collections of type **Image** (images and videos) and **Post** are synced. **Model collections (pose packs and ComfyUI workflows, with their `.zip` files unpacked next to themselves, task #329) are not**: they're listed but can't be added, and the Docker service keeps doing them. See [When to keep the Docker service](moving-over.md#when-to-keep-the-docker-service).

## The Collections tab

![The Collections tab while the scheduled sync runs](screenshots/collections-desktop.png)

From top to bottom:

- **Status.** Whether the scheduled sync is actually running, read from Stash's job queue and the sync's heartbeat. It says *running* (with what it's doing now and how far the round has got), *queued* (behind other Stash tasks), *stepping aside* (it let another task go first and queues itself again after it), *syncing one round*, *paused*, or *should be running but isn't* (Stash restarted or the task was cancelled; it says how to start it again). **Sync now** runs one round over every collection that's on. **Pause scheduled sync** runs *Stop Civitai sync* (after asking), and **Resume scheduled sync** starts the keeps-running task. **Refresh** recounts files and space on disk. A running sync steps aside for a moment to let that happen.
- **Civitai API key.** Paste the key and **Save key** (or press Enter). It goes into the `civitai_api_key` plugin setting, and the field empties. From then on the page only says **A key is saved** or **No key saved**. It never puts the saved key back into the page. Paste a new key to replace it, or **Clear** it (after asking).
- **Synced collections.** The heading shows how many there are and how much space they take together (*Synced collections (4) · 12.6 GB on disk*). One card per collection:
  - its name (linked to Civitai) and type, and an **On/Off** switch that leaves it out of the rounds;
  - its folder, with **Change** to pick another one in the library tree;
  - a progress bar with *N of M on disk · K left · 3.4 GB* (the collection size comes from the last sync that listed it; the space is what the folder's files take, see [Space on disk](#space-on-disk));
  - while it syncs, this run's *checked / new / already had*;
  - the last run (*done*, *stopped at the per-round cap*, *rate-limited* or *error*, its counts and when);
  - after a 429, **resting until** a time (*Sync now* overrides it);
  - the last error;
  - a red warning when the Docker service is still syncing the same folder (or an orange one when it still has the collection switched on but hasn't run lately; see [the overlap warning](moving-over.md#the-overlap-warning));
  - **Max new files / round**: this collection's own cap. Blank uses the global one, and 0 means no cap;
  - **Sync now** (just this collection, now), **Re-check all** and **Remove**. Remove leaves the files where they are.
- **Move over from Civitai Collection Sync (Docker).** Takes over the Docker service's collections, folders and download archives. See [Moving over from Civitai Collection Sync](moving-over.md).
- **Add collections.** **Load my collections from Civitai** lists the account's collections, private ones too. Ones already synced are marked, and Model collections say why they can't be added. **Add** opens the folder picker. Or **paste a collection link**, choose a folder (or leave it to the default folder) and press **Add**. A pasted link is looked up on Civitai first, through the *Add Civitai collection* task.
- **Pacing and settings.** Hours between rounds, max new files per collection per round, seconds before each file and between API calls (a number or a range like `4-10`), bandwidth cap (`2M`, `500k`, `0` = none), the 429 wait, the pause between collections, metadata backfills, PG only, workflows, scanning, and the **default folder** for new collections. Blank fields use the default shown in them, and invalid values are marked red and can't be saved. A running sync picks the new values up the next time it steps aside or hands over (within 40 minutes).

The **folder picker** is an in-page dialog showing the Stash library tree (the same one Folder Tags uses), so only folders inside the library can be picked. By default the collection goes into a new sub-folder named after it (*In a new sub-folder named …*), and with a default folder set, **Use the default folder** skips the tree. Esc or *Cancel* closes the picker but leaves the modal open.

<p><img src="screenshots/collections-phone.png" width="260" alt="The Collections tab on a phone"> <img src="screenshots/collections-folder-picker-phone.png" width="260" alt="The folder picker on a phone"></p>

![Adding collections](screenshots/collections-add.png)

On a phone the modal fills the screen. Buttons and fields get bigger, and the fields use 16 px text so iOS doesn't zoom into them. While the tab is showing, it re-reads the status every 10 s, or every 4 s while something runs. It keeps everything, including the list from Civitai and unsaved pacing edits, when you switch tabs. Turning a collection on or off, changing its folder or limit, removing it, and adding one from the list are written straight into the `civitai_sync_collections` setting. They don't wait for the sync to step aside, and a running sync picks them up the next time it hands over. (The screenshots are from a mock-up harness with made-up data, not a live Stash.)

## Space on disk

Each card shows how much space its collection's folder takes, and the *Synced collections* heading shows the total. It's the size of every file the folder holds directly: the media, the `.json` sidecars and the `.workflow.json` / `.prompt.json` files. Downloads still in progress (`.part`), temporary files, hidden files and sub-folders aren't counted. A folder two collections share counts once in the total. The numbers are in `assets/civitai_sync.json` (`bytes` per collection and overall), so the phone apps can show them too.

It's kept cheap: the page only reads `civitai_sync.json`, and the counts and sizes are worked out when the sync writes that file (after each collection, at the end of a round, while waiting, and on **Refresh**). Even then a folder is only read again if it has changed. Every file the sync adds is written under a temporary name and moved into place, which changes the folder's modification time, so `civitai_sync_usage.json` in the state folder keeps each folder's counts and bytes with that time and reuses them while it's the same (a folder that changed in the last 2 s is always read, since its time may change again within the same tick). A file changed in place by another tool doesn't touch the folder's time, so its new size shows after the next file is added or after **Refresh**, which recounts every folder.

## The API key

Paste your Civitai API key (civitai.com → avatar → *Account settings* → *API Keys*) into the Collections tab's **Civitai API key** field, or into **Settings → Plugins → MRStashSourcerer → Civitai sync: API key** (`civitai_api_key`). It is sent only to the Civitai API, as a header that isn't forwarded on redirects. It never goes to the image CDN. Sourcerer never writes it to a log, a status file or anything under `assets/`. Every message is checked and the key is replaced with `***` if it ever turns up.

**Anyone who can use this Stash can read the key.** Stash keeps plugin settings in its `config.yml` and returns them to any logged-in browser (Settings → Plugins shows them, and so does the `configuration` GraphQL query). Only use it on a Stash you trust everyone with, and set a Stash password if it's reachable by others.

**From the phone apps.** MR Stash for iPhone (MR Stash tools → *Sourcerer: Civitai sync*) and for Android (Home ⚙ → *Civitai sync (Sourcerer)*) have the same key field. They save it through the MRStashDeviceAuth sidecar (0.12.0+, `POST /plugins/MRStashSourcerer/civitai-key`), which merges it into `civitai_api_key`. The phone sends it once and doesn't store it. The sidecar only ever answers whether a key is saved, and it masks the key in every GraphQL answer it passes to a paired device, so a phone can't read it back through `configuration { plugins }` either. The same screens list your collections, add them with a folder, switch them on and off, change their folder or limit, re-check or remove them, run *Sync now* and start or pause the scheduled sync. They use the tasks below through the sidecar's plugin tools, which must be on (Stash → Device Auth → Settings → *Plugin tools for headsets*). The import from the Docker service and the pacing settings stay in this tab.

## Setting it up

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

## Keeping it going: how "over time" works

Stash plugins have no background service, and **Stash runs one job at a time**. A plugin task that loops forever would hold up every scan, generate and auto-tag behind it. Re-triggering a short task on a timer needs something outside Stash, like cron or an open browser. So the sync is a long-running task that **steps aside**:

- **Sync Civitai collections (keeps running)** runs a round (every enabled collection in turn), waits until the next round is due (`civitai_sync_interval_hours`, 6 by default) and runs it, and so on.
- Before every file, and every 30 s while waiting, it looks at Stash's job queue. If another job is waiting (a scan you started, or the scan it just asked for itself), it first asks Stash to scan the new files, then queues itself again and ends. Those jobs run first, then the sync carries on where it stopped. The round's progress, including where it was in each collection's listing, is kept in the state file. A collection's listing is cached for the rest of the round, so carrying on doesn't list it again.
- It also hands over to a fresh copy of itself every 40 minutes. A plugin task's session cookie stops working after Stash's session max age when Stash has a password, and the fresh copy gets a new one.
- Stopping:
  - **Stop Civitai sync** ends it at its next step, along with the round in progress.
  - **Cancel** in Stash's task list kills it at once (the state is saved after every file, and a half-done download resumes). Stash restarts kill it too. While the sync is still meant to be running, the scan hook queues it again on the next scan that adds a file, once it has gone 15 minutes without a heartbeat. So to stop it for good, use *Stop Civitai sync*.
- **Sync Civitai collections once** runs one round now (or finishes the round in progress) and ends. With `collection` it syncs just that collection now, ignoring its backoff (collsync's *Sync now*).

This relies on Stash's job descriptions reading `Running plugin task: <task name>`, which is how it tells its own queued copies from other jobs. If a future Stash changes that, the worst case is that two copies keep handing over to each other. Run *Stop Civitai sync* and start it again.

## Tasks

| Task | `mode` | Does |
|---|---|---|
| Sync Civitai collections (keeps running) | `collections_sync` | the loop above |
| Sync Civitai collections once | `collections_sync_once` | one round; `collection` = just that one, now, ignoring backoff |
| Stop Civitai sync | `collections_stop` | ends the loop and the round in progress |
| List my Civitai collections | `collections_list` | writes `assets/civitai_collections.json` |
| Civitai sync status | `collections_status` | refreshes `assets/civitai_sync.json` (files on disk, files left, files with metadata, space on disk), recounting every folder |
| Add Civitai collection | `collections_add` | `collection`, `folder`, `enabled`, `max_files`; adding one that's there changes its folder, on/off or limit |
| Remove Civitai collection | `collections_remove` | `collection`; stops syncing it, its files stay |
| Re-check Civitai collection | `collections_recheck` | `collection`; forgets what was downloaded, so the next run looks at every item again (deleted files come back) |
| Import from Civitai Collection Sync | `collections_import` | `source` (the Docker service's state folder), `map` (`/media=/data/civitai`), `dry_run`; see [Moving over](moving-over.md). Writes `assets/civitai_import.json` |

Every mode accepts `run_id`, which is echoed in the status file, so a UI can tell its run from an earlier one.

## Files the UI reads (all in `assets/`, no secrets)

| File | What |
|---|---|
| `civitai_sync_status.json` | the running task: `status` (`running`, `done`, `error`), `message`, `progress`, `run_id`, `current` (collection, checked / total, new, skipped) |
| `civitai_sync.json` | every configured collection: folder, on/off, its own `max_files`, `total` (collection size), `on_disk`, `left`, `with_metadata` (files on disk with a Civitai `.json` sidecar), `bytes` (space the folder's files take), `backoff_level` / `backoff_until` / `backing_off`, `last_result` (`ok`, `capped`, `rate_limited`, `error`), `last_error`, last run's counts; plus `bytes` for all of them together (a folder shared by two collections counted once), the loop (`wanted`, `alive`, `state`), `next_round_at`, the round in progress and the pacing settings |
| `civitai_import.json` | the last import or preview from Civitai Collection Sync: per collection its Docker and Stash folders, archive entries, files recognised on disk, `action` (`added`, `merged`, `kept`, `skipped`, `error`) and a note |
| `civitai_lookup.json` | the last *Look up Civitai metadata*: candidates, counts (`written`, `filled`, `not_found`, `failed`, `left`), why it stopped, and per file the scene, path, Civitai id and result |
| `civitai_recipes.json` | the generation recipes for LewdGen (see [Recipes for LewdGen](recipes.md)) |
| `civitai_collections.json` | the account's collections from the last *List*: id, name, type, private or public, `syncable` (with a reason if not), whether it's set up and where, a suggested folder |

The state itself (`civitai_sync_state.json`: per-collection status, backoff, the round in progress, the loop's heartbeat; `civitai_sync_usage.json`: the cached counts and space per folder; `civitai_sync_archives/<collection>-<folder hash>.txt`: downloaded image ids, and `….uuids.txt`: the file uuids imported from the Docker service's archive; `civitai_sync_listings/`: the current round's listings) is in `assets/` too, unless you set **Civitai sync: state folder** (`civitai_sync_state_dir`). Set it to a folder outside the plugin (e.g. `/root/.stash/sourcerer-state`) to keep the state when the plugin is reinstalled or updated from the index. Losing the state is harmless for files already on disk (they're skipped), but files you deleted locally would come back, and the backoff starts over.

## Sync settings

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
| `civitai_sync_import_state` | | the Docker service's state folder as Stash sees it; used by the import and the [overlap warning](moving-over.md#the-overlap-warning) |
| `civitai_sync_import_map` | | Docker path `=` Stash path, e.g. `/media=/data/civitai`; several separated by `;`; empty = same paths |

With the defaults, a 3,000-file collection fills in about 10 rounds (2–3 days), the same as Civitai Collection Sync.

## Why not gallery-dl

The stock Stash container has `python3` but no pip packages, and Sourcerer only uses the standard library. So the parts of gallery-dl that Civitai Collection Sync used are ported to `urllib` in `civitai_sync.py`: the tRPC calls (`collection.getAllUser` / `getById`, `image.getInfinite`, `post.getInfinite`, `post.get`, `tag.getVotableTags`, `image.getGenerationData`) with the same headers and cursor paging; the packed-answer decoding; the media URL rules; resumable `.part` downloads; the rate cap; and the 429 handling. Civitai's internal API is undocumented and can change. If listing or syncing starts failing with "answered in an unexpected shape", compare `civitai_sync.py` with gallery-dl's `extractor/civitai.py`.
