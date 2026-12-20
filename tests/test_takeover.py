"""Taking over from the Civitai Collection Sync Docker service (task #445): importing its
collections, folders (through a path mapping) and gallery-dl download archives, recognising files
already on disk by the Civitai id in their name, and warning when both sync the same folder.
Run from the repo root: python3 -m unittest discover -s tests"""
import hashlib
import io
import json
import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import civitai_sync as CS  # noqa: E402
import MRStashSourcerer as S  # noqa: E402
from test_civitai_sync import Base, FakeCivitai, FakeClock, FakeStash, KEY, image, load  # noqa: E402


def gdl_archive(path, entries):
    """A download archive exactly as gallery-dl writes it (archive.py DownloadArchive)."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID")
    con.executemany("INSERT OR IGNORE INTO archive (entry) VALUES (?)", [(e,) for e in entries])
    con.commit()
    con.close()


class TakeoverBase(Base):
    def setUp(self):
        super().setUp()
        self.docker_state = os.path.join(self.root, "collsync-state")     # its /state volume, as Stash sees it
        self.media = os.path.join(self.lib, "civitai")                    # its /media volume, as Stash sees it
        os.makedirs(self.media)
        self.map = f"/media={self.media}"
        self.docker = {"settings": {"interval_hours": 6}, "collections": {}, "next_round_at": 0}

    def docker_collection(self, cid, name, target, ctype="Image", enabled=True, archive=(), files=(), **status):
        self.docker["collections"][cid] = {"id": cid, "name": name, "type": ctype, "target": target,
                                           "enabled": enabled, "added": int(cid), "status": status}
        h = hashlib.sha1(target.encode()).hexdigest()[:10]
        if archive is not None:
            gdl_archive(os.path.join(self.docker_state, "archives", f"{cid}-{h}.sqlite3"), archive)
        folder = os.path.join(self.media, target)
        if files:
            os.makedirs(folder, exist_ok=True)
        for name_ in files:
            with open(os.path.join(folder, name_), "wb") as fh:
                fh.write(b"from docker " + name_.encode())
        return folder

    def write_docker_state(self):
        os.makedirs(self.docker_state, exist_ok=True)
        with open(os.path.join(self.docker_state, "state.json"), "w") as fh:
            json.dump(self.docker, fh)

    def do_import(self, stash, **args):
        self.write_docker_state()
        a = {"source": self.docker_state, "map": self.map}
        a.update(args)
        return CS.task_import(stash, stash.settings, S.PLUGIN_ID, self.assets, a, self.assets, clock=self.clock)

    def report(self):
        return {r["id"]: r for r in load(os.path.join(self.assets, CS.IMPORT_FILE))["collections"]}

    def media_requests(self, civ):
        return [u for u, _ in civ.requests if "image.civitai.com" in u or "image-b2" in u]


class TestPathMapping(unittest.TestCase):
    def test_parse_and_map(self):
        pairs = CS.parse_path_map("/media=/data/civitai; /media/videos=/mnt/big/videos/\n")
        self.assertEqual(pairs[0], ("/media/videos", "/mnt/big/videos"))          # longest prefix first
        self.assertEqual(CS.map_path("/media/faves", pairs), "/data/civitai/faves")
        self.assertEqual(CS.map_path("/media/videos/clips", pairs), "/mnt/big/videos/clips")
        self.assertEqual(CS.map_path("/media", pairs), "/data/civitai")
        self.assertIsNone(CS.map_path("/mediax/faves", pairs))                      # not a path prefix
        self.assertEqual(CS.map_path("/media/faves", []), "/media/faves")          # no mapping: same paths

    def test_bad_mapping(self):
        for bad in ("/media", "media=/data", "/media=data"):
            with self.assertRaises(CS.SyncError):
                CS.parse_path_map(bad)

    def test_ids_in_file_names(self):
        d = os.path.join(os.path.dirname(__file__), "..", "__no_such_dir__")
        self.assertEqual(CS.folder_ids(d), {})


class TestArchive(TakeoverBase):
    def test_reads_gallery_dl_archive(self):
        path = os.path.join(self.root, "a.sqlite3")
        gdl_archive(path, ["civitaiuuid-1", "civitai0a1b-c2d3", "civitaimodel-5-6-7"])
        uuids, models = CS.read_gdl_archive(path)
        self.assertEqual((uuids, models), ({"uuid-1", "0a1b-c2d3"}, {"model-5-6-7"}))
        self.assertEqual(CS.read_gdl_archive(os.path.join(self.root, "missing.sqlite3")), (set(), set()))

    def test_unreadable_archive(self):
        path = os.path.join(self.root, "bad.sqlite3")
        with open(path, "wb") as fh:
            fh.write(b"not a database at all" * 10)
        with self.assertRaises(CS.SyncError):
            CS.read_gdl_archive(path)

    def test_file_names_with_ids(self):
        folder = os.path.join(self.root, "f")
        os.makedirs(folder)
        for n in ("48213377.png", "48213380.mp4", "555_some name.jpeg", "777.json", "888.png.part",
                  ".999.png", "notes.txt", "ComfyUI_0001.png", "123.workflow.json"):
            open(os.path.join(folder, n), "w").close()
        self.assertEqual(CS.folder_ids(folder), {"48213377": "48213377.png", "48213380": "48213380.mp4",
                                                 "555": "555_some name.jpeg"})


class TestImport(TakeoverBase):
    def setup_docker(self):
        # Faves: the Docker service got 1, 2 and 3 (its archive has their uuids); 2 was deleted locally
        # since, 3 sits on disk with another extension than Sourcerer would pick, and 6 is on disk but
        # not in the archive (a restored backup, or the archive was reset).
        self.docker_collection("100", "Faves", "faves", archive=["civitaiuuid-1", "civitaiuuid-2", "civitaiuuid-3"],
                               files=["1.png", "1.json", "3.jpeg", "6.png"], remote_total=6, total_downloaded=3)
        self.docker_collection("200", "Poses", "poses", ctype="Model", archive=["civitaimodel-9-8-7"],
                               files=["9_8_dance_poses.zip"])
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(i) for i in range(1, 7)]}})
        stash = FakeStash([self.lib], self.settings([], civitai_creator_as="performer"))
        return civ, stash

    def test_import_then_sync_downloads_only_what_the_docker_service_never_got(self):
        civ, stash = self.setup_docker()
        msg = self.do_import(stash)
        self.assertIn("Took over 1 collection", msg)
        self.assertIn("1 left to the Docker service", msg)
        cols = json.loads(stash.settings[CS.COLLECTIONS_SETTING])
        folder = os.path.join(self.media, "faves")
        self.assertEqual([(c["id"], c["name"], c["type"], c["folder"], c["enabled"]) for c in cols],
                         [("100", "Faves", "Image", folder, True)])
        # the other plugin settings are kept, the import's source and mapping are remembered
        self.assertEqual((stash.settings[CS.KEY_SETTING], stash.settings["civitai_creator_as"]), (KEY, "performer"))
        self.assertEqual((stash.settings[CS.IMPORT_STATE_SETTING], stash.settings[CS.IMPORT_MAP_SETTING]),
                         (self.docker_state, self.map))
        rep = self.report()
        self.assertEqual((rep["100"]["action"], rep["100"]["archive"], rep["100"]["on_disk"]), ("added", 3, 3))
        self.assertEqual(rep["200"]["action"], "kept")
        self.assertIn("Model", rep["200"]["note"])
        # its size carries over, so the card's bar shows straight away
        self.assertEqual(self.state()["collections"]["100"]["remote_total"], 6)

        self.once(stash, civ)
        got = self.media_requests(civ)
        self.assertEqual(sorted(u.split("uuid-")[1].split("/")[0] for u in got), ["4", "5"])
        self.assertFalse(os.path.exists(os.path.join(folder, "2.png")), "deleted locally stays deleted")
        self.assertFalse(os.path.exists(os.path.join(folder, "3.png")), "3.jpeg isn't fetched again as 3.png")
        with open(os.path.join(folder, "6.png"), "rb") as fh:
            self.assertEqual(fh.read(), b"from docker 6.png")
        self.assertTrue(os.path.exists(os.path.join(folder, "3.json")), "files on disk get their sidecar")
        self.assertEqual(stash.scans, [[os.path.join(folder, "4.png"), os.path.join(folder, "5.png")]])
        st = self.state()["collections"]["100"]
        self.assertEqual((st["last_downloaded"], st["last_skipped"]), (2, 4))
        # the next round downloads nothing at all
        civ.requests.clear()
        self.once(stash, civ)
        self.assertEqual(self.media_requests(civ), [])

    def test_dry_run_changes_nothing(self):
        civ, stash = self.setup_docker()
        before = dict(stash.settings)
        msg = self.do_import(stash, dry_run="true")
        self.assertIn("Would take over 1 collection", msg)
        self.assertEqual(stash.settings, before)
        self.assertEqual(stash.configured, [])
        self.assertFalse(os.path.exists(os.path.join(self.assets, "civitai_sync_archives")))
        self.assertEqual(self.report()["100"]["action"], "added")

    def test_import_twice_adds_nothing_twice(self):
        civ, stash = self.setup_docker()
        self.do_import(stash)
        store = CS.Store(self.assets)
        folder = os.path.join(self.media, "faves")
        with open(store.uuids_path("100", folder)) as fh:
            first = fh.read()
        self.do_import(stash)
        with open(store.uuids_path("100", folder)) as fh:
            self.assertEqual(fh.read(), first)
        self.assertEqual(len(json.loads(stash.settings[CS.COLLECTIONS_SETTING])), 1)
        self.assertEqual(self.report()["100"]["action"], "merged")
        with open(store.archive_path("100", folder)) as fh:
            lines = [ln for ln in fh.read().split() if ln]
        self.assertEqual(sorted(lines), ["1", "3", "6"])

    def test_wrong_mapping_is_caught_before_anything_is_set_up(self):
        civ, stash = self.setup_docker()
        self.map = f"/media={self.lib}/elsewhere"                 # in the library, but not where the files are
        msg = self.do_import(stash)
        self.assertIn("check the path mapping", msg)
        self.assertEqual(self.report()["100"]["action"], "error")
        self.assertEqual(json.loads(stash.settings.get(CS.COLLECTIONS_SETTING) or "[]"), [])

    def test_folder_outside_the_library_or_unmapped(self):
        civ, stash = self.setup_docker()
        self.map = "/media=/somewhere/else"
        self.do_import(stash)
        self.assertIn("isn't inside a Stash library", self.report()["100"]["note"])
        self.map = "/other=/data"
        self.do_import(stash)
        self.assertIn("no path mapping covers /media/faves", self.report()["100"]["note"])

    def test_collection_already_synced_elsewhere_is_left_alone(self):
        civ, stash = self.setup_docker()
        stash.settings = self.settings([self.col("100", folder="mine")])
        self.do_import(stash)
        self.assertEqual(self.report()["100"]["action"], "skipped")
        cols = json.loads(stash.settings[CS.COLLECTIONS_SETTING])
        self.assertEqual(cols[0]["folder"], os.path.join(self.lib, "mine"))
        self.assertEqual(CS.Store(self.assets).uuids_load("100", os.path.join(self.lib, "mine")), set())

    def test_off_in_docker_stays_off(self):
        self.docker_collection("300", "Old", "old", enabled=False, archive=[], files=["7.png"])
        stash = FakeStash([self.lib], self.settings([]))
        self.do_import(stash)
        self.assertFalse(json.loads(stash.settings[CS.COLLECTIONS_SETTING])[0]["enabled"])

    def test_missing_state(self):
        stash = FakeStash([self.lib], self.settings([]))
        with self.assertRaises(CS.SyncError):
            CS.task_import(stash, stash.settings, S.PLUGIN_ID, self.assets,
                           {"source": os.path.join(self.root, "nope"), "map": self.map}, self.assets)
        with self.assertRaises(CS.SyncError):
            CS.task_import(stash, stash.settings, S.PLUGIN_ID, self.assets, {}, self.assets)

    def test_recheck_forgets_the_imported_archive_too(self):
        civ, stash = self.setup_docker()
        self.do_import(stash)
        CS.task_recheck(stash.settings, self.assets, {"collection": "100"})
        self.once(stash, civ)
        got = sorted(u.split("uuid-")[1].split("/")[0] for u in self.media_requests(civ))
        self.assertEqual(got, ["2", "4", "5"], "re-check brings back the deleted file, files on disk stay skipped")

    def test_files_on_disk_without_any_import(self):
        """No Docker state at all: files named by their Civitai id are still recognised."""
        folder = os.path.join(self.lib, "faves")
        os.makedirs(folder)
        for n in ("1.jpeg", "2_old name.png"):
            with open(os.path.join(folder, n), "wb") as fh:
                fh.write(b"mine")
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(i) for i in (1, 2, 3)]}})
        stash = FakeStash([self.lib], self.settings([self.col()]))
        self.once(stash, civ)
        self.assertEqual([u.split("uuid-")[1].split("/")[0] for u in self.media_requests(civ)], ["3"])

    def test_plugin_task(self):
        civ, stash = self.setup_docker()
        self.write_docker_state()
        saved = (S.stash_from_connection, S.ASSETS_DIR)
        S.stash_from_connection = lambda conn: stash
        stash.settings["civitai_sync_state_dir"] = self.assets
        try:
            from contextlib import redirect_stderr
            with redirect_stderr(io.StringIO()):
                out = S.plugin_main({"server_connection": {"PluginDir": self.root},
                                     "args": {"mode": "collections_import", "source": self.docker_state,
                                              "map": self.map, "run_id": "r1"}})
        finally:
            S.stash_from_connection, S.ASSETS_DIR = saved
        self.assertIn("Took over 1 collection", out["output"])
        view = load(os.path.join(self.root, "assets", CS.VIEW_FILE))
        self.assertEqual(view["collections"][0]["id"], "100")


class TestOverlapWarning(TakeoverBase):
    def setup_both(self, **status):
        self.docker_collection("100", "Faves", "faves", archive=[], files=["1.png"], **status)
        self.write_docker_state()
        folder = os.path.join(self.media, "faves")
        stash = FakeStash([self.lib], self.settings(
            [{"id": "100", "name": "Faves", "type": "Image", "folder": folder, "enabled": True}],
            **{CS.IMPORT_STATE_SETTING: self.docker_state, CS.IMPORT_MAP_SETTING: self.map}))
        return stash

    def view(self, stash):
        return CS.write_view(CS.Store(self.assets), CS.SyncSettings(stash.settings), self.assets, self.clock.now())

    def test_warns_when_both_sync_the_same_folder(self):
        stash = self.setup_both(last_end=self.clock.now() - 3600)
        ov = self.view(stash)["collections"][0]["docker_overlap"]
        self.assertTrue(ov["active"])
        self.assertIn("also syncing this folder", ov["message"])
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(1)]}})
        self.once(stash, civ)
        self.assertTrue(any(lvl == "w" and "also syncing this folder" in m for lvl, m in self.log.lines))

    def test_a_parent_folder_counts_too(self):
        stash = self.setup_both(running=True)
        self.docker["collections"]["100"]["target"] = ""          # the Docker collection writes into /media itself
        self.write_docker_state()
        self.assertTrue(self.view(stash)["collections"][0]["docker_overlap"]["active"])

    def test_quiet_docker_collection_is_a_softer_warning(self):
        stash = self.setup_both(last_end=self.clock.now() - 5 * 86400)
        ov = self.view(stash)["collections"][0]["docker_overlap"]
        self.assertFalse(ov["active"])
        self.assertIn("hasn't run lately", ov["message"])

    def test_no_warning_once_turned_off_in_docker(self):
        stash = self.setup_both(last_end=self.clock.now())
        self.docker["collections"]["100"]["enabled"] = False
        self.write_docker_state()
        view = self.view(stash)
        self.assertIsNone(view["collections"][0]["docker_overlap"])
        self.assertEqual(view["docker"]["overlaps"], 0)

    def test_no_warning_for_other_folders_or_without_a_state_folder(self):
        stash = self.setup_both(last_end=self.clock.now())
        self.docker["collections"]["100"]["target"] = "other"
        self.write_docker_state()
        self.assertIsNone(self.view(stash)["collections"][0]["docker_overlap"])
        stash.settings.pop(CS.IMPORT_STATE_SETTING)
        self.assertEqual(self.view(stash)["docker"], {"source": None, "error": None, "overlaps": 0})

    def test_unreadable_state_is_reported_not_fatal(self):
        stash = self.setup_both()
        os.unlink(os.path.join(self.docker_state, "state.json"))
        view = self.view(stash)
        self.assertIn("can't read", view["docker"]["error"])
        self.assertIsNone(view["collections"][0]["docker_overlap"])

    def test_import_report_names_the_still_active_ones(self):
        self.docker_collection("100", "Faves", "faves", archive=[], files=["1.png"], last_end=self.clock.now())
        stash = FakeStash([self.lib], self.settings([]))
        msg = self.do_import(stash)
        self.assertIn("still syncing Faves", msg)
        self.assertEqual(load(os.path.join(self.assets, CS.IMPORT_FILE))["docker_still_active"], ["100"])


if __name__ == "__main__":
    unittest.main()


class TestBrowse(TakeoverBase):
    """mode browse: the Move over panel's file browser (no typing the state folder's path)."""

    def test_lists_folders_and_files(self):
        os.makedirs(os.path.join(self.root, "b", "sub"))
        with open(os.path.join(self.root, "b", "notes.txt"), "w") as fh:
            fh.write("hi")
        d = CS.browse_dir(os.path.join(self.root, "b") + "/")
        self.assertEqual(d["path"], os.path.join(self.root, "b"))
        self.assertEqual(d["parent"], self.root)
        self.assertEqual(d["dirs"], ["sub"])
        self.assertEqual(d["files"], [{"name": "notes.txt", "size": 2}])
        self.assertIsNone(d["state"])
        self.assertIsNone(CS.browse_dir("/")["parent"])

    def test_recognises_the_state_folder_and_guesses_the_mapping(self):
        self.docker_collection(1, "Faves", "civitai/faves", files=["10.mp4"])
        self.docker_collection(2, "Poses", "poses", ctype="Model", archive=None)
        self.write_docker_state()
        # the media folder sits two levels below the library: /library/civitai, holding civitai/faves
        d = CS.browse_dir(self.docker_state, [self.lib])
        self.assertEqual([c["name"] for c in d["state"]["collections"]], ["Faves", "Poses"])
        self.assertEqual(d["state"]["archives"], 1)
        self.assertEqual(d["state"]["map"], f"/media={self.media}")

    def test_no_guess_when_nothing_matches(self):
        self.docker_collection(1, "Faves", "elsewhere")
        self.write_docker_state()
        self.assertIsNone(CS.browse_dir(self.docker_state, [self.lib])["state"]["map"])

    def test_bad_state_json_is_reported_not_raised(self):
        os.makedirs(self.docker_state)
        with open(os.path.join(self.docker_state, "state.json"), "w") as fh:
            fh.write("{nope")
        self.assertIn("isn't valid JSON", CS.browse_dir(self.docker_state)["state"]["error"])

    def test_missing_folder(self):
        with self.assertRaises(CS.SyncError):
            CS.browse_dir(os.path.join(self.root, "gone"))

    def test_plugin_operation(self):
        os.makedirs(os.path.join(self.lib, "x"))
        stash = FakeStash([self.lib], {})
        orig = S.stash_from_connection
        S.stash_from_connection = lambda conn: stash
        try:
            out = S.plugin_main({"args": {"mode": "browse"}})          # no path: the first library folder
            bad = S.plugin_main({"args": {"mode": "browse", "path": os.path.join(self.root, "gone")}})
        finally:
            S.stash_from_connection = orig
        self.assertEqual(out["output"]["path"], self.lib)
        self.assertIn("x", out["output"]["dirs"])
        self.assertIn("isn't a folder", bad["error"])
