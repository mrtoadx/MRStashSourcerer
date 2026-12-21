"""Tests for MRStashSourcerer.py. Run from the repo root: python3 -m unittest discover -s tests"""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import MRStashSourcerer as S  # noqa: E402


def sidecar(**kw):
    d = {"schema": "civitai-collection-sync/1", "id": 48213380, "file": "48213380.mp4",
         "title": "Sunset", "published_at": "2026-03-04T10:00:00Z",
         "page_url": "https://civitai.com/images/48213380", "description": "<p>Hello &amp; bye</p>",
         "prompt": "a sunset", "author": {"username": "alice"}, "tags": ["sky", "Sunset"],
         "post_tags": ["golden hour"], "collection": {"name": "Faves"}}
    d.update(kw)
    return d


class FakeStash:
    """Just enough of Stash for the Applier, the hooks and plugin_main."""

    def __init__(self, scenes=None, tags=None, settings=None):
        self.scenes = scenes or {}
        self.tags = dict(tags or {})
        self.settings = settings or {}
        self.updates, self.created_tags, self.created_named, self.bulk = [], [], [], []
        self.items = {}

    def scene_ids(self, path_filters=()):
        for sid, s in self.scenes.items():
            paths = [f["path"] for f in s["files"]]
            if not path_filters or any(f in p for f in path_filters for p in paths):
                yield sid, paths

    def scene(self, sid):
        return json.loads(json.dumps(self.scenes.get(sid))) if sid in self.scenes else None

    def update_scene(self, inp):
        self.updates.append(inp)

    def all_tags(self):
        return dict(self.tags)

    def create_tag(self, name):
        tid = str(100 + len(self.created_tags))
        self.created_tags.append(name)
        return tid

    def find_named(self, kind, name):
        return None

    def create_named(self, kind, inp):
        self.created_named.append((kind, inp))
        return f"{kind}-{len(self.created_named)}"

    def plugin_settings(self, plugin_id=S.PLUGIN_ID):
        return self.settings

    def gql(self, query, variables=None):
        if "configuration { general { stashes" in query:     # the library folders (recipe export)
            return {"configuration": {"general": {"stashes": [{"path": p} for p in getattr(self, "libs", [])]}}}
        if query.startswith("query Item"):
            find = query.split("{")[1].split("(")[0].strip()
            return {find: self.items.get(variables["id"])}
        if query.startswith("mutation Tag"):
            self.bulk.append(variables["input"])
            return {}
        raise AssertionError(query)


class Quiet(S.Log):
    def __init__(self):
        super().__init__(plugin=False)
        self.lines = []

    def _out(self, level, msg):
        self.lines.append((level, msg))


class SceneValuesTest(unittest.TestCase):
    def test_values(self):
        v = S.scene_values(sidecar(), S.Options())
        self.assertEqual(v["title"], "Sunset")
        self.assertEqual(v["date"], "2026-03-04")
        self.assertEqual(v["code"], "48213380")
        self.assertIn("Hello & bye", v["details"])
        self.assertIn("Prompt: a sunset", v["details"])
        self.assertIn("Collection: Faves", v["details"])
        self.assertEqual(v["tags"], ["golden hour", "sky", "Sunset"])
        self.assertIn("https://civitai.com/user/alice", v["urls"])

    def test_generic_upload_name_is_not_a_title(self):
        v = S.scene_values(sidecar(title=None, name="ComfyUI_00042_.mp4"), S.Options())
        self.assertIsNone(v["title"])
        v = S.scene_values(sidecar(title=None, name="Beach walk.mp4"), S.Options())
        self.assertEqual(v["title"], "Beach walk")

    def test_tag_options(self):
        o = S.Options(max_tags=1, extra_tags=["Civitai"], include_prompt=False)
        v = S.scene_values(sidecar(), o)
        self.assertEqual(v["tags"], ["golden hour", "Civitai"])
        self.assertNotIn("Prompt:", v["details"])
        self.assertEqual(S.scene_values(sidecar(), S.Options(tag_mode="none"))["tags"], [])

    def test_sidecar_files(self):
        with tempfile.TemporaryDirectory() as d:
            media = os.path.join(d, "48213380.mp4")
            open(media, "w").close()
            with open(os.path.join(d, "48213380.json"), "w") as fh:
                json.dump(sidecar(), fh)
            self.assertEqual(S.sidecar_for(media)["id"], 48213380)
            # a sidecar naming another file doesn't count
            other = os.path.join(d, "48213380.webm")
            self.assertIsNone(S.sidecar_for(other))
            self.assertEqual(S.sidecar_path("/x/a.json"), "/x/a.civitai.json")


class ApplierTest(unittest.TestCase):
    def scene(self, **kw):
        s = {"id": "7", "title": None, "details": None, "date": None, "code": None, "urls": [],
             "studio": None, "tags": [{"id": "1", "name": "sky"}], "performers": [],
             "files": [{"path": "/data/civitai/Faves/48213380.mp4"}]}
        s.update(kw)
        return s

    def test_dry_run_plans_without_writing(self):
        st = FakeStash(tags={"sky": "1"})
        a = S.Applier(st, S.Options(dry_run=True), Quiet())
        entry = a.apply(self.scene(), sidecar())
        self.assertEqual(st.updates, [])
        self.assertEqual(st.created_tags, [])
        self.assertEqual(entry["diff"]["title"]["to"], "Sunset")
        self.assertEqual(entry["diff"]["studio"], {"from": None, "to": "alice", "new": True})
        self.assertEqual([t["name"] for t in entry["diff"]["tags"]], ["golden hour", "Sunset"])
        self.assertTrue(all(t["new"] for t in entry["diff"]["tags"]))

    def test_apply_writes_and_is_idempotent_for_set_fields(self):
        st = FakeStash(tags={"sky": "1", "sunset": "2"})
        a = S.Applier(st, S.Options(parent_studio=""), Quiet())
        a.apply(self.scene(title="Mine"), sidecar())
        upd = st.updates[0]
        self.assertNotIn("title", upd)          # set already, no overwrite
        self.assertEqual(upd["date"], "2026-03-04")
        self.assertEqual(upd["tag_ids"], ["1", "100", "2"])   # kept + created (post tag first) + existing
        self.assertEqual(st.created_tags, ["golden hour"])
        self.assertEqual(upd["studio_id"], "studio-1")
        # a scene already holding everything is left alone
        done = self.scene(title="Sunset", details=S.scene_values(sidecar(), S.Options())["details"],
                          date="2026-03-04", code="48213380", studio={"id": "9", "name": "alice"},
                          urls=S.scene_values(sidecar(), S.Options())["urls"],
                          tags=[{"id": "1", "name": "sky"}, {"id": "2", "name": "Sunset"},
                                {"id": "3", "name": "golden hour"}])
        self.assertIsNone(a.apply(done, sidecar()))

    def test_links_for_new_tabs(self):
        # Task #591: the creator and every sidecar tag, with Stash ids where they exist already.
        st = FakeStash(tags={"sky": "1"})
        a = S.Applier(st, S.Options(dry_run=True), Quiet())
        links = a.apply(self.scene(), sidecar())["links"]
        self.assertEqual(links["creator"], {"username": "alice", "url": "https://civitai.com/user/alice",
                                            "studio_id": None, "performer_id": None})   # studio is only planned
        self.assertEqual(links["tags"], [{"name": "golden hour", "id": None}, {"name": "sky", "id": "1"},
                                         {"name": "Sunset", "id": None}])

    def test_links_use_existing_studio_and_performer_and_cap_tags(self):
        st = FakeStash(tags={"sunset": "2"})
        asked = []
        st.find_named = lambda kind, name: asked.append((kind, name)) or ("55" if kind == "studio" else None)
        a = S.Applier(st, S.Options(dry_run=True, creator_as="both"), Quiet())
        many = [f"t{i}" for i in range(S.LINK_TAGS + 10)]
        scene = self.scene(performers=[{"id": "8", "name": "Alice"}])
        links = a.apply(scene, sidecar(tags=many))["links"]
        self.assertEqual((links["creator"]["studio_id"], links["creator"]["performer_id"]), ("55", "8"))
        self.assertEqual(len(links["tags"]), S.LINK_TAGS)
        # a second scene by the same creator doesn't ask Stash again
        a.apply(self.scene(id="9"), sidecar(id=2))
        self.assertEqual(asked.count(("studio", "alice")), 1)
        # tag mode "none" still links the tags: they're for browsing, not for writing
        b = S.Applier(FakeStash(tags={"sunset": "2"}), S.Options(dry_run=True, tag_mode="none", creator_as="none"), Quiet())
        links = b.apply(self.scene(), sidecar())["links"]
        self.assertEqual(links["creator"]["studio_id"], None)
        self.assertIn({"name": "Sunset", "id": "2"}, links["tags"])

    def test_overwrite(self):
        st = FakeStash(tags={})
        a = S.Applier(st, S.Options(overwrite=True, tag_mode="existing", creator_as="none"), Quiet())
        a.apply(self.scene(title="Mine"), sidecar())
        self.assertEqual(st.updates[0]["title"], "Sunset")
        self.assertNotIn("tag_ids", st.updates[0])     # existing-only and none exist
        self.assertNotIn("studio_id", st.updates[0])


class SettingsTest(unittest.TestCase):
    def test_options_from_settings(self):
        o = S.options_from_settings({"civitai_creator_as": "Performer", "civitai_parent_studio": "-",
                                     "civitai_tag_mode": "bogus", "civitai_max_tags": "3",
                                     "civitai_extra_tags": "A, B ,", "civitai_overwrite": True,
                                     "civitai_skip_prompt": "true"})
        self.assertEqual((o.creator_as, o.parent_studio, o.tag_mode, o.max_tags), ("performer", "", "all", 3))
        self.assertEqual(o.extra_tags, ["A", "B"])
        self.assertTrue(o.overwrite)
        self.assertFalse(o.include_prompt)
        d = S.options_from_settings({})
        self.assertEqual((d.creator_as, d.parent_studio, d.tag_mode), ("studio", "Civitai", "all"))


class FolderRulesTest(unittest.TestCase):
    RULES = [{"folder_path": "/data/Inbox", "tags": [{"id": "12", "name": "Inbox"}], "kinds": ["scenes"]},
             {"folder_path": "/data/Inbox/VR/", "tags": [{"id": "13"}, {"id": "12"}]}]

    def test_path_is_under(self):
        self.assertTrue(S.path_is_under("/data/Inbox/a.mp4", "/data/Inbox/"))
        self.assertTrue(S.path_is_under("/data/Inbox", "/data/Inbox"))
        self.assertFalse(S.path_is_under("/data/Inbox2/a.mp4", "/data/Inbox"))
        self.assertTrue(S.path_is_under("D:\\x\\a.mp4", "D:\\x"))

    def test_matching(self):
        self.assertEqual(S.matching_tag_ids(self.RULES, "scenes", ["/data/Inbox/VR/a.mp4"]), ["12", "13"])
        self.assertEqual(S.matching_tag_ids(self.RULES, "images", ["/data/Inbox/a.jpg"]), [])
        self.assertEqual(S.matching_tag_ids(self.RULES, "images", ["/data/Inbox/VR/a.jpg"]), ["13", "12"])

    def test_parse_rules(self):
        self.assertEqual(S.parse_rules({"folder_tag_rules": "nope"}), [])
        self.assertEqual(len(S.parse_rules({"folder_tag_rules": json.dumps(self.RULES + [{"x": 1}])})), 2)

    def test_hook_tags_gallery_by_folder(self):
        st = FakeStash()
        st.items["5"] = {"files": [], "folder": {"path": "/data/Inbox/VR/set1"}}
        added = S.hook_folder_tags(st, self.RULES, "Gallery.Create.Post", "5", Quiet())
        self.assertEqual(added, ["13", "12"])
        self.assertEqual(st.bulk, [{"ids": ["5"], "tag_ids": {"ids": ["13", "12"], "mode": "ADD"}}])


class PluginMainTest(unittest.TestCase):
    def run_plugin(self, st, args, tmp):
        orig = S.stash_from_connection
        S.stash_from_connection = lambda conn: st
        try:
            with redirect_stderr(io.StringIO()):
                return S.plugin_main({"server_connection": {"PluginDir": tmp}, "args": args})
        finally:
            S.stash_from_connection = orig

    def test_preview_then_apply_selection(self):
        with tempfile.TemporaryDirectory() as d:
            for n in ("1", "2"):
                with open(os.path.join(d, f"{n}.json"), "w") as fh:
                    json.dump(sidecar(id=int(n), file=f"{n}.mp4", title=f"T{n}"), fh)
            scenes = {n: {"id": n, "title": None, "urls": [], "tags": [], "performers": [], "studio": None,
                          "files": [{"path": os.path.join(d, f"{n}.mp4")}]} for n in ("1", "2", "3")}
            st = FakeStash(scenes=scenes, settings={"civitai_tag_mode": "none", "civitai_creator_as": "none"})
            out = self.run_plugin(st, {"mode": "civitai_preview"}, d)
            self.assertIn("2 scenes to update", out["output"])
            report = json.load(open(os.path.join(d, "assets", S.REPORT_FILE)))
            self.assertEqual([p["scene_id"] for p in report["pending"]], ["1", "2"])
            self.assertEqual(report["counts"]["no_sidecar"], 1)
            self.assertEqual(st.updates, [])
            self.assertEqual(json.load(open(os.path.join(d, "assets", S.STATUS_FILE)))["status"], "done")

            self.run_plugin(st, {"mode": "civitai_apply", "scene_ids": "2"}, d)
            self.assertEqual([u["id"] for u in st.updates], ["2"])
            report = json.load(open(os.path.join(d, "assets", S.REPORT_FILE)))
            self.assertEqual([p["scene_id"] for p in report["pending"]], ["1"])

    def test_hook_runs_folder_rules_and_civitai(self):
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "1.json"), "w") as fh:
                json.dump(sidecar(id=1, file="1.mp4"), fh)
            path = os.path.join(d, "1.mp4")
            scenes = {"1": {"id": "1", "urls": [], "tags": [], "performers": [], "studio": None,
                            "files": [{"path": path}]}}
            rules = [{"folder_path": d, "tags": [{"id": "12", "name": "Inbox"}]}]
            st = FakeStash(scenes=scenes, settings={"folder_tag_rules": json.dumps(rules),
                                                    "civitai_tag_mode": "none", "civitai_creator_as": "none"})
            st.items["1"] = {"files": [{"path": path}]}
            out = self.run_plugin(st, {"hookContext": {"type": "Scene.Create.Post", "id": "1"}}, d)
            self.assertEqual(out["output"], "folder tags ['12'], civitai info")
            self.assertEqual(len(st.bulk), 1)
            self.assertEqual(st.updates[0]["title"], "Sunset")
            st.settings["civitai_disable_hook"] = True
            st.updates.clear()
            out = self.run_plugin(st, {"hookContext": {"type": "Scene.Create.Post", "id": "1"}}, d)
            self.assertEqual(st.updates, [])

    def test_unknown_mode_is_an_error(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIn("error", self.run_plugin(FakeStash(), {"mode": "nope"}, d))


if __name__ == "__main__":
    unittest.main()
