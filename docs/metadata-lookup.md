# Looking up metadata on Civitai

[← README](../README.md)

The collection sync writes a sidecar for everything it downloads, and for files already in a synced folder. **Look up on Civitai** (Civitai Info tab, or the *Look up Civitai metadata* task) covers the rest of the library: every scene whose file name starts with a Civitai image id (`48213380.mp4`, `48213380_old name.png`, the same rule the sync uses to recognise files) and has no sidecar next to it. For each one it

1. asks Civitai for the image (`image.get`), its tags, its generation data and its post (up to four API calls), paced like the sync (`civitai_sync_api_sleep`, 2–5 s between calls; a 429 waits and retries);
2. writes the same sidecar the sync writes (schema `civitai-collection-sync/1`), plus the ComfyUI workflow files when the image has one;
3. fills the scene from it with the Civitai Info options (only empty fields unless *overwrite* is on).

It looks up at most `civitai_lookup_max` (100) files per run; the rest are left for the next run, which skips everything that has a sidecar now. It stops at once on a persistent 429 or a refused key, and after three errors in a row. An id Civitai doesn't know (or that the key can't see) is counted as *not on Civitai* and asked again next run. `dry_run=true` only counts the candidates and calls nothing. It uses the Civitai API key from the Collections tab; without one, only public safe-for-work images can be found. The file's folder must be writable by Stash. `civitai_path_filter` limits it like Preview. The result is in `assets/civitai_lookup.json` (per file: scene, path, id, `filled`/`written`/`not_found`/`rate_limited`/`error`).
