"""Tests for "Look up Civitai metadata" (civitai_lookup, task #567): scenes whose file is named after a
Civitai image id but has no sidecar get one from Civitai and are filled. Fake Civitai and Stash, no network.
Run from the repo root: python3 -m unittest discover -s tests"""
import json
import os
import sys
import tempfile
import unittest
import urllib.parse

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))
import civitai_sync as CS  # noqa: E402
import MRStashSourcerer as S  # noqa: E402
from test_civitai_sync import FakeCivitai, FakeClock, Resp, KEY, image  # noqa: E402
from test_sourcerer import FakeStash, Quiet  # noqa: E402


class LookupCivitai(FakeCivitai):
    """FakeCivitai plus image.get for the ids in `images`."""

    def __init__(self, images):
        super().__init__({})
        self.images = images

    def trpc(self, proc, inp):
        if proc == "image.get":
            img = self.images.get(inp["id"])
            if img is None:
                raise LookupError(404)
            return {"result": {"data": {"json": img}}}
        return super().trpc(proc, inp)

    def __call__(self, req, timeout):
        u = urllib.parse.urlsplit(req.full_url)
        if u.path.endswith("/image.get") and not self.rate_limit.get("image.get"):
            try:
                return super().__call__(req, timeout)
            except LookupError:
                return Resp(404, b'{"error": "NOT_FOUND"}')
        return super().__call__(req, timeout)


class LookupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.assets = os.path.join(self.dir, "assets")
        self._old = (S.ASSETS_DIR, S.RUN_ID)
        S.ASSETS_DIR, S.RUN_ID = self.assets, "run-7"
        self.clock = FakeClock()

    def tearDown(self):
        S.ASSETS_DIR, S.RUN_ID = self._old
        self.tmp.cleanup()

    def media(self, name):
        path = os.path.join(self.dir, name)
        with open(path, "wb") as fh:
            fh.write(b"x")
        return path

    def scene(self, sid, path, **kw):
        d = {"id": sid, "title": None, "details": None, "date": None, "code": None, "urls": [],
             "studio": None, "tags": [], "performers": [], "files": [{"path": path}]}
        d.update(kw)
        return d

    def api(self, fake):
        return CS.Civitai(KEY, "https://civitai.red", opener=fake, clock=self.clock, api_sleep=(2.0, 5.0))

    def settings(self, **kw):
        s = {"civitai_api_key": KEY, "civitai_tag_mode": "none", "civitai_creator_as": "none"}
        s.update(kw)
        return s

    def run_lookup(self, stash, fake, **args):
        args.setdefault("scene_ids", "all")
        return S.civitai_lookup(stash, stash.settings, args, Quiet(), api=self.api(fake))

    def test_image_id_of(self):
        self.assertEqual(CS.image_id_of("/x/48213380.mp4"), "48213380")
        self.assertEqual(CS.image_id_of("/x/48213380_old name.png"), "48213380")
        for name in ("/x/ComfyUI_0001.png", "/x/48213380.json", "/x/48213380.mp4.part", "/x/.12.png", "/x/12abc.png"):
            self.assertIsNone(CS.image_id_of(name), name)

    def test_writes_sidecar_and_fills_scene(self):
        a = self.media("111.png")
        b = self.media("ComfyUI_0001.png")                  # no id: not a candidate
        c = self.media("222.mp4")
        with open(os.path.join(self.dir, "222.json"), "w") as fh:   # already has a sidecar
            json.dump({"schema": "civitai-collection-sync/1", "id": 222, "file": "222.mp4"}, fh)
        stash = FakeStash(scenes={"1": self.scene("1", a), "2": self.scene("2", b), "3": self.scene("3", c)},
                          settings=self.settings())
        stash.libs = [self.dir]
        fake = LookupCivitai({111: image(111, postId=900)})
        msg = self.run_lookup(stash, fake)
        self.assertIn("Wrote 1 sidecar", msg)
        # task #692: the recipe export for LewdGen is refreshed with the new sidecar
        recipes = json.load(open(os.path.join(self.assets, CS.RECIPES_FILE)))["recipes"]
        self.assertEqual([r["id"] for r in recipes], [111])
        side = json.load(open(os.path.join(self.dir, "111.json")))
        self.assertEqual(side["schema"], CS.SCHEMA)
        self.assertEqual(side["id"], 111)
        self.assertEqual(side["file"], "111.png")
        self.assertEqual(side["tags"], ["woman", "outdoors"])
        self.assertEqual(side["prompt"], "a prompt")
        self.assertEqual(side["title"], "Post 900")
        self.assertEqual([u["id"] for u in stash.updates], ["1"])
        self.assertEqual(stash.updates[0]["code"], "111")
        procs = [urllib.parse.urlsplit(u).path.rsplit("/", 1)[1] for u in fake.calls("/api/trpc/")]
        self.assertEqual(procs, ["image.get", "tag.getVotableTags", "image.getGenerationData", "post.get"])
        # paced: a gap before every call after the first
        self.assertEqual(len(self.clock.sleeps), 3)
        report = json.load(open(os.path.join(self.assets, CS.LOOKUP_FILE)))
        self.assertEqual(report["counts"]["written"], 1)
        self.assertEqual(report["items"][0]["result"], "filled")
        status = json.load(open(os.path.join(self.assets, S.STATUS_FILE)))
        self.assertEqual((status["status"], status["run_id"]), ("done", "run-7"))
        # a second run finds nothing to do
        self.assertIn("0 scenes", self.run_lookup(stash, fake))

    def test_dry_run_counts_only(self):
        stash = FakeStash(scenes={"1": self.scene("1", self.media("111.png")),
                                  "2": self.scene("2", self.media("112.png"))}, settings=self.settings())
        fake = LookupCivitai({})
        msg = self.run_lookup(stash, fake, dry_run="true", max="1")
        self.assertIn("2 scenes", msg)
        self.assertIn("a run looks up 1", msg)
        self.assertEqual(fake.requests, [])
        self.assertFalse(os.path.exists(os.path.join(self.dir, "111.json")))

    def test_not_found_and_cap(self):
        scenes = {str(i): self.scene(str(i), self.media(f"{i}.png")) for i in (11, 12, 13)}
        stash = FakeStash(scenes=scenes, settings=self.settings())
        fake = LookupCivitai({12: image(12)})
        msg = self.run_lookup(stash, fake, max="2")
        self.assertIn("1 not on Civitai", msg)
        self.assertIn("1 left for the next run", msg)
        self.assertTrue(os.path.exists(os.path.join(self.dir, "12.json")))
        self.assertFalse(os.path.exists(os.path.join(self.dir, "11.json")))

    def test_selected_scene_ids(self):
        stash = FakeStash(scenes={"1": self.scene("1", self.media("111.png")),
                                  "2": self.scene("2", self.media("112.png"))}, settings=self.settings())
        fake = LookupCivitai({111: image(111), 112: image(112)})
        self.run_lookup(stash, fake, scene_ids="2")
        self.assertTrue(os.path.exists(os.path.join(self.dir, "112.json")))
        self.assertFalse(os.path.exists(os.path.join(self.dir, "111.json")))

    def test_rate_limit_stops_and_key_never_leaks(self):
        stash = FakeStash(scenes={"1": self.scene("1", self.media("111.png")),
                                  "2": self.scene("2", self.media("112.png"))}, settings=self.settings())
        fake = LookupCivitai({111: image(111), 112: image(112)})
        fake.rate_limit["image.get"] = 99
        msg = self.run_lookup(stash, fake)
        self.assertIn("rate-limited", msg)
        self.assertIn("2 left", msg)
        self.assertEqual(len(fake.calls("image.get")), CS.RETRIES + 1)     # stopped after the first item
        for name in os.listdir(self.assets):
            self.assertNotIn(KEY, open(os.path.join(self.assets, name)).read())
        self.assertNotIn(KEY, msg)

    def test_bad_key_stops(self):
        stash = FakeStash(scenes={"1": self.scene("1", self.media("111.png")),
                                  "2": self.scene("2", self.media("112.png"))},
                          settings=self.settings(civitai_api_key="wrong"))
        fake = LookupCivitai({111: image(111), 112: image(112)})
        api = CS.Civitai("wrong", "https://civitai.red", opener=fake, clock=self.clock)
        msg = S.civitai_lookup(stash, stash.settings, {"scene_ids": "all"}, Quiet(), api=api)
        self.assertIn("refused the API key", msg)
        self.assertEqual(len(fake.calls("image.get")), 1)
        status = json.load(open(os.path.join(self.assets, S.STATUS_FILE)))
        self.assertEqual(status["status"], "error")

    def test_plugin_task(self):
        stash = FakeStash(scenes={}, settings=self.settings())
        orig = S.stash_from_connection
        S.stash_from_connection = lambda conn: stash
        try:
            out = S.plugin_main({"args": {"mode": "civitai_lookup", "dry_run": "true", "run_id": "r1"}})
        finally:
            S.stash_from_connection = orig
        self.assertIn("0 scenes", out["output"])


if __name__ == "__main__":
    unittest.main()
