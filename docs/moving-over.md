# Moving over from Civitai Collection Sync

[← README](../README.md)

If the [Civitai Collection Sync](../../CivitaiCollectionSync) Docker service already fills your library, Sourcerer can take its collections over without downloading anything again. The import reads the service's own files and changes nothing there:

- **its collections** from `state.json`: id, name, type, on/off and target folder. Each folder (`/media/<target>` inside the container) is turned into the path Stash sees through a **path mapping** you give, such as `/media=/data/civitai`. It is then checked: it must be inside a Stash library folder, and a folder that doesn't exist although the service downloaded files for it is reported as a likely wrong mapping, and that collection isn't imported.
- **its download archives** (`archives/<collection>-<hash>.sqlite3`, gallery-dl's SQLite archive). gallery-dl keys them by the file's uuid on Civitai's CDN, not the image id. Sourcerer copies the uuids to `civitai_sync_archives/<collection>-<hash>.uuids.txt` and checks every listed item against them, as well as against its own id archive. So a file the Docker service downloaded and you **deleted** afterwards stays deleted, the same as before. *Re-check all* forgets these too.
- **the files on disk.** Every file in the folder whose name starts with a Civitai image id goes into the id archive. That covers files the archive doesn't know about (a restored backup, a reset archive) and files saved with another extension than Sourcerer would pick.
- **the collection size**, so the card's bar shows straight away, and the service's download count.

Not imported: the API key (paste it into the Collections tab), the pacing settings (the defaults are the same; set yours under *Pacing and settings* if you changed them there), the filename pattern (new files are `<id>.<ext>`), and Model collections (they stay with the Docker service).

**Steps.**

1. Give Stash the Docker service's files. The media folder (`MEDIA_DIR`, e.g. `/srv/civitai-collections`) must be inside a Stash library and writable by Stash. Mount the state folder (`STATE_DIR`, e.g. `/srv/civitai-collection-sync/state`) into the Stash container too. Read-only is fine. In Stash's compose file:
   ```yaml
       volumes:
         - /srv/civitai-collections:/data/civitai                                   # a library folder in Stash
         - /srv/civitai-collection-sync/state:/civitai-collection-sync/state:ro    # only for the import and the overlap check
   ```
   Add `/data/civitai` as a library in Stash (*Settings → Library*) if it isn't one yet. The Docker service writes its files as `PUID:PGID` (1000 by default) and Stash usually runs as root. Root can write into those folders, but new files will be owned by root.
2. Collections tab → **Move over from Civitai Collection Sync (Docker)** → **Browse…**. The file browser shows every folder and file Stash can see. Open folders until you reach the one holding `state.json` (shown in green) and `archives/`. It then says how many collections and download archives that folder holds, and **Use this folder** turns on. Sourcerer guesses the path mapping by looking for the collections' folders in and under your library folders, fills it in and runs **Preview** straight away. If the guess is wrong, **Choose library folder** picks the folder that holds the collection folders (where Stash sees the Docker service's `/media`), or you can edit the mapping by hand (`/media=/data/civitai`). Each collection shows `/media/<target> → <Stash folder>`, how many downloads its archive holds and how many files were recognised on disk, and what will happen: *will be added*, *will merge* (already set up for the same folder), *stays in Docker* (Model collections), *left as is* (already synced by Sourcerer into another folder), or *problem* (with the reason). Fix the mapping until every row looks right. Several mappings go on one line, separated by `;`. Leave it empty if the Docker service and Stash see the files at the same paths.
3. Stop the Docker service syncing what Sourcerer takes over. In its web UI, switch off (or *Remove*) each Image and Post collection, or stop the container if you have no Model collections. If a sync is running there, press *Stop* or wait for it to end.
4. Press **Import** and confirm. The collections appear as cards with their on/off state from the Docker service. The state folder and mapping are saved as `civitai_sync_import_state` and `civitai_sync_import_map`.
5. Press **Sync now** (or *Resume scheduled sync*). The first round lists each collection and should report mostly *already had*, with only items added since the Docker service's last run as *new*. Files without a `.json` sidecar get one, up to 200 per collection per round.

Without the UI, run the **Import from Civitai Collection Sync** task (`mode: collections_import`) with `source` (the state folder), `map` and `dry_run` (`true` for the preview). It writes the report to `assets/civitai_import.json`. Running the import again is harmless: archives are merged, and collections that are already set up aren't added twice.

## The overlap warning

While `civitai_sync_import_state` is set, Sourcerer reads the Docker service's `state.json` whenever it refreshes its view and before it syncs a collection. If a collection that is switched on there writes into the same folder as a Sourcerer collection that is switched on (or into a folder above or below it), Sourcerer warns:

- **red**, on the card, in the sync's log and in the import report, when the Docker collection is running or ran within two of its sync intervals (13 h with the default 6 h). Both would download into the folder. They'd mostly skip each other's files, but they'd double the requests to Civitai, and two downloads of the same file could collide on its `.part`.
- **orange** when it is still switched on there but hasn't run lately (say the container is stopped). Turn it off or remove it in the Docker UI if the container could start again.

The warning goes away once the collection is switched off or removed in the Docker service. Clear the state folder setting to stop the check altogether. Sourcerer can only see the Docker service through that state folder, so without it there is no warning.

## When to keep the Docker service

- **Model collections**: pose packs and ComfyUI workflows, with their `.zip` packs unpacked next to themselves, preview images and the model `.json` (task #329), and the *Model types to sync* setting. Sourcerer doesn't sync these. Keep the Docker service for them alone: switch its Image and Post collections off and leave the Model collections on. They live in their own folders, so the two don't overlap.
- Folders that aren't in a Stash library, or that Stash shouldn't scan. Sourcerer only syncs into library folders and asks Stash to scan every new file.
- A filename pattern other than `<id>.<ext>`.
- When Stash isn't always running, or when a long-running task in Stash's queue is unwelcome. Sourcerer's sync steps aside for other jobs, but it only runs while Stash does.
- When Civitai changes its internal API. The Docker service rides on gallery-dl, which is usually fixed quickly upstream, and Sourcerer's port has to be fixed by hand.

Moving back is as easy: switch the collections off in Sourcerer and on again in the Docker service. The Docker service checks whether each file exists, so files Sourcerer downloaded aren't fetched again (as long as their names match its filename pattern). Files you deleted while Sourcerer synced may come back, since its archive doesn't know about them.
