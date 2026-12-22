# Settings and tasks

[← README](../README.md)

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
| `civitai_lookup_max` | `100` | *Look up Civitai metadata*: at most this many files per run; 0 = no cap |
| `civitai_recipes_max` | `2000` | *Export recipes for LewdGen*: the newest this many sidecars with a prompt go into `assets/civitai_recipes.json`; 0 = no export (the file is removed). See [Recipes for LewdGen](recipes.md) |
| `folder_tag_rules` | `[]` | JSON, managed by the Folder Tags tab: `[{"folder_path": "/data/Inbox", "tags": [{"id": "12", "name": "Inbox"}], "kinds": ["scenes", "images", "galleries"]}]` |

## Tasks

These are also under Settings → Tasks → Plugin Tasks, and the headset could run them. The modal uses them too.

| Task | `mode` | Does |
|---|---|---|
| Preview Civitai Info | `civitai_preview` | Dry run over the library. Writes `assets/civitai_report.json` |
| Apply Civitai Info | `civitai_apply` | Applies `scene_ids` (`all` = everything in the last preview, or comma-separated ids). Each scene is planned again from its current state before it's written |
| Apply Folder Tag Rules | `folder_rules_apply` | Adds every rule's tags to everything already in its folder |
| Look up Civitai metadata | `civitai_lookup` | `scene_ids` (`all`, or comma-separated ids), `max`, `dry_run`. For scenes whose file is named after a Civitai id but has no sidecar: asks Civitai, writes the sidecar, fills the scene. Writes `assets/civitai_lookup.json` |
| Export recipes for LewdGen | `civitai_recipes` | Writes `assets/civitai_recipes.json` from the library's sidecars (see [Recipes for LewdGen](recipes.md)). Also runs after each sync round and after a look-up that wrote sidecars |

While a task runs, it writes its progress to `assets/civitai_status.json`. The status includes the `run_id` the modal passed in, so the modal can't mistake an earlier run's "done" for its own. The hook (`Scene/Image/Gallery.Create.Post`) runs the folder rules and, for new scenes, the Civitai info.

### From a shell

The Civitai part also runs against any Stash server without the UI:

```
python3 MRStashSourcerer.py --stash http://stash:9999 --api-key-file key.txt \
    --map /data/civitai=/srv/civitai-collections --dry-run
```

`--map STASH_PATH=LOCAL_PATH` says where this machine sees the files Stash sees, and also limits the run to scenes under STASH_PATH. `--help` lists the rest (`--scene`, `--path-filter`, `--overwrite`, `--creator-as`, `--tags`, `--max-tags`, `--add-tag`, `--no-prompt`).
