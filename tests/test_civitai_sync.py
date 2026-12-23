"""Tests for civitai_sync.py (the Civitai collection download engine) against a fake Civitai and
a fake Stash. Nothing here touches the network. Run from the repo root:
python3 -m unittest discover -s tests"""
import io
import json
import os
import struct
import sys
import tempfile
import time
import unittest
import urllib.parse
import zlib

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import civitai_sync as CS  # noqa: E402
import MRStashSourcerer as S  # noqa: E402

KEY = "SeCrEtKeY-0123456789abcdef"


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


# ---------------------------------------------------------------- fakes

class FakeClock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t
        self.sleeps = []

    def now(self):
        return self.t

    def sleep(self, s):
        if s > 0:
            self.sleeps.append(s)
            self.t += s

    def uniform(self, lo, hi):
        return (lo + hi) / 2


class Resp:
    def __init__(self, code, body=b"", headers=None):
        self.code, self.body, self.headers = code, body, dict(headers or {})
        self.pos = 0
        self.closed = False

    def getcode(self):
        return self.code

    def read(self, n=-1):
        if n is None or n < 0:
            n = len(self.body) - self.pos
        chunk = self.body[self.pos:self.pos + n]
        self.pos += len(chunk)
        return chunk

    def close(self):
        self.closed = True


def png_with_workflow(graph):
    def chunk(ctype, data):
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", zlib.crc32(ctype + data))
    return (CS.PNG_SIG + chunk(b"IHDR", b"\0" * 13)
            + chunk(b"tEXt", b"workflow\0" + json.dumps(graph).encode()) + chunk(b"IEND", b""))


def image(iid, kind="image", **kw):
    d = {"id": iid, "url": f"uuid-{iid}", "type": kind, "name": f"file{iid}.{'mp4' if kind == 'video' else 'png'}",
         "mimeType": "video/mp4" if kind == "video" else "image/png", "nsfwLevel": 1, "postId": 900 + iid,
         "createdAt": "2026-01-02T03:04:05.000Z", "hasMeta": True,
         "user": {"id": 5, "username": "artist", "image": "avatar-key"}}
    d.update(kw)
    return d


class FakeCivitai:
    """Answers the tRPC calls and the media URLs the engine makes. collections: {cid: {"name", "type",
    "items": [...]}}. Lists come back in pages of page_size, packed (like Civitai) for getAllUser.
    rate_limit: {what: n} answers the next n requests whose URL contains `what` with 429."""

    def __init__(self, collections, page_size=2, media=None):
        self.collections = collections
        self.page_size = page_size
        self.media = media or {}         # iid -> bytes (default: generated)
        self.requests = []               # (url, headers)
        self.clock = None                # set to record when each request was made
        self.times = []
        self.rate_limit = {}
        self.missing = set()             # URL substrings that answer 404
        self.cut_after = {}              # url substring -> bytes to send before "breaking off" (once)
        self.posts = {}

    def bytes_for(self, iid):
        return self.media.get(iid) or (f"media-{iid}-".encode() * 200)

    def __call__(self, req, timeout):
        url = req.full_url
        headers = {k.lower(): v for k, v in list(req.headers.items()) + list(req.unredirected_hdrs.items())}
        self.requests.append((url, headers))
        if self.clock:
            self.times.append((url, self.clock.now()))
        for what, n in list(self.rate_limit.items()):
            if what in url and n > 0:
                self.rate_limit[what] = n - 1
                return Resp(429, b"slow down", {"Retry-After": "1"})
        for what in self.missing:
            if what in url:
                return Resp(404)
        u = urllib.parse.urlsplit(url)
        if "/api/trpc/" in u.path:
            if headers.get("authorization") != "Bearer " + KEY:
                return Resp(401, b"no")
            proc = u.path.rsplit("/", 1)[1]
            inp = json.loads(urllib.parse.parse_qs(u.query)["input"][0])["json"]
            return Resp(200, json.dumps(self.trpc(proc, inp)).encode())
        if "/api/v1/me" in u.path:
            return Resp(200, b'{"id": 5}')
        if u.netloc in ("image.civitai.com", "image-b2.civitai.com"):
            iid = int(u.path.split("uuid-")[1].split("/")[0])
            body = self.bytes_for(iid)
            rng = headers.get("range")
            start = int(rng.split("=")[1].rstrip("-")) if rng else 0
            if start >= len(body):
                return Resp(416)
            part = body[start:]
            for what, n in list(self.cut_after.items()):
                if what in url:
                    del self.cut_after[what]
                    return Resp(206 if start else 200, part[:n],
                                {"Content-Length": str(len(part)), "Content-Range": f"bytes {start}-{len(body) - 1}/{len(body)}"})
            if start:
                return Resp(206, part, {"Content-Length": str(len(part)),
                                        "Content-Range": f"bytes {start}-{len(body) - 1}/{len(body)}"})
            return Resp(200, part, {"Content-Length": str(len(part))})
        raise AssertionError(f"unexpected request {url}")

    def _page(self, items, inp):
        start = int(inp.get("cursor") or 0)
        nxt = start + self.page_size
        return {"items": items[start:nxt], "nextCursor": str(nxt) if nxt < len(items) else None}

    def trpc(self, proc, inp):
        if proc == "collection.getAllUser":
            # the packed form: pack[0] is the root, every value an index into the array
            cols = [{"id": int(cid), "name": c["name"], "type": c["type"], "read": c.get("read", "Private")}
                    for cid, c in self.collections.items()]
            pack = [None]
            root_items = []
            for c in cols:
                idx = {}
                for k, v in c.items():
                    pack.append(v)
                    idx[k] = len(pack) - 1
                pack.append(idx)
                root_items.append(len(pack) - 1)
            pack.append(root_items)
            pack[0] = {"items": len(pack) - 1}
            return {"result": {"data": json.dumps(pack)}}
        if proc == "collection.getById":
            c = self.collections.get(str(inp["id"]))
            col = {"id": inp["id"], "name": c["name"], "type": c["type"], "user": {"username": "me"}} if c else None
            return {"result": {"data": {"json": {"collection": col}}}}
        if proc == "image.getInfinite":
            if "collectionId" in inp:
                items = self.collections[str(inp["collectionId"])]["items"]
            else:
                items = self.posts[inp["postId"]]["images"]
            return {"result": {"data": {"json": self._page(json.loads(json.dumps(items)), inp)}}}
        if proc == "post.getInfinite":
            items = [{"id": p} for p in self.collections[str(inp["collectionId"])]["items"]]
            return {"result": {"data": {"json": self._page(items, inp)}}}
        if proc == "post.get":
            p = self.posts.get(inp["id"]) or {}
            return {"result": {"data": {"json": {"id": inp["id"], "title": p.get("title", f"Post {inp['id']}"),
                                                 "detail": "<p>hi</p>", "tags": [{"name": "posttag"}],
                                                 "publishedAt": "2026-01-03T00:00:00.000Z",
                                                 "user": {"id": 7, "username": "poster"}}}}}
        if proc == "tag.getVotableTags":
            return {"result": {"data": {"json": [{"name": "woman", "score": 9}, {"name": "outdoors", "score": 3}]}}}
        if proc == "image.getGenerationData":
            return {"result": {"data": {"json": {"meta": {"prompt": "a prompt", "steps": 30},
                                                 "resources": [{"modelName": "m"}]}}}}
        raise AssertionError(f"unexpected tRPC call {proc}")

    def calls(self, what):
        return [u for u, _ in self.requests if what in u]


class FakeStash:
    def __init__(self, libs, settings):
        self.libs = libs
        self.settings = settings
        self.scans, self.tasks, self.configured = [], [], []
        self.jobs = []                   # what jobQueue answers
        self.jobs_after = None           # (n checks, jobs): start answering jobs after n queue checks
        self.queue_checks = 0
        self.scenes = {}

    def plugin_settings(self, plugin_id=S.PLUGIN_ID):
        return dict(self.settings)

    def gql(self, query, variables=None):
        if "configuration { general { stashes" in query:
            return {"configuration": {"general": {"stashes": [{"path": p} for p in self.libs]}}}
        if "metadataScan" in query:
            self.scans.append(list(variables["input"]["paths"]))
            return {"metadataScan": "1"}
        if "jobQueue" in query:
            self.queue_checks += 1
            if self.jobs_after and self.queue_checks >= self.jobs_after[0]:
                return {"jobQueue": self.jobs_after[1]}
            return {"jobQueue": self.jobs}
        if "runPluginTask" in query:
            self.tasks.append((variables["task_name"], {a["key"]: a["value"]["str"] for a in variables["args"]}))
            return {"runPluginTask": "9"}
        if "configurePlugin" in query:
            self.configured.append(variables["input"])
            self.settings = dict(variables["input"])
            return {"configurePlugin": {}}
        if "findScenes" in query:
            return {"findScenes": {"scenes": []}}
        raise AssertionError(query)


class CaptureLog:
    def __init__(self):
        self.lines = []

    def info(self, m):
        self.lines.append(("i", m))

    def warning(self, m):
        self.lines.append(("w", m))

    def error(self, m):
        self.lines.append(("e", m))

    def debug(self, m):
        self.lines.append(("d", m))

    def progress(self, f):
        pass


# ---------------------------------------------------------------- helpers

class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.lib = os.path.join(self.root, "library")
        self.assets = os.path.join(self.root, "assets")
        os.makedirs(self.lib)
        self.clock = FakeClock()
        self.log = CaptureLog()

    def tearDown(self):
        self.tmp.cleanup()

    def settings(self, cols, **kw):
        s = {CS.KEY_SETTING: KEY, "civitai_sync_collections": json.dumps(cols),
             "civitai_sync_file_sleep": "4-10", "civitai_sync_api_sleep": "2-5", "civitai_sync_rate": "0",
             "civitai_sync_pause_between": 30, "civitai_sync_sleep_429": 120}
        s.update(kw)
        return s

    def col(self, cid="100", name="Faves", folder="faves", **kw):
        d = {"id": cid, "name": name, "type": "Image", "folder": os.path.join(self.lib, folder), "enabled": True,
             "added": int(cid)}
        d.update(kw)
        return d

    def syncer(self, stash, civ, args=None, **kw):
        return CS.Syncer(stash, stash.settings, self.assets, self.assets, self.log, S.PLUGIN_ID, "run-1",
                         args or {}, clock=self.clock, opener=civ, **kw)

    def once(self, stash, civ, **kw):
        return self.syncer(stash, civ, **kw).run("collections_sync_once")

    def state(self):
        return CS.Store(self.assets).load()

    def all_output(self, stash=None):
        """Everything the engine wrote or said: files under the temp dir, log lines, Stash calls."""
        chunks = [repr(self.log.lines)]
        for dirpath, _, names in os.walk(self.root):
            for n in names:
                with open(os.path.join(dirpath, n), "rb") as fh:
                    chunks.append(fh.read().decode("utf-8", "replace"))
        if stash:
            chunks += [repr(stash.scans), repr(stash.tasks)]
        return "\n".join(chunks)


# ---------------------------------------------------------------- tests

class TestHelpers(unittest.TestCase):
    def test_unpack_packed_answer(self):
        pack = [{"items": 1}, [2], {"id": 3, "name": 4, "type": 5, "gone": -1}, 7, "Faves", "Image"]
        self.assertEqual(CS.decode_trpc({"result": {"data": json.dumps(pack)}}),
                         {"items": [{"id": 7, "name": "Faves", "type": "Image", "gone": None}]})
        self.assertEqual(CS.decode_trpc({"result": {"data": {"json": [1]}}}), [1])
        self.assertEqual(CS.decode_trpc({"result": {"data": [2]}}), [2])

    def test_collection_link(self):
        self.assertEqual(CS.collection_id("https://civitai.com/collections/123456?x=1"), "123456")
        self.assertEqual(CS.collection_id("civitai.red/collections/77"), "77")
        self.assertEqual(CS.collection_id(" 42 "), "42")
        with self.assertRaises(ValueError):
            CS.collection_id("https://civitai.com/models/1")

    def test_backoff_doubles_to_a_day(self):
        self.assertEqual([CS.backoff_seconds(n) for n in (1, 2, 3, 4)], [1800, 3600, 7200, 14400])
        self.assertEqual(CS.backoff_seconds(20), 86400)

    def test_settings_defaults_and_parsing(self):
        s = CS.SyncSettings({})
        self.assertEqual((s.max_files, s.file_sleep, s.api_sleep, s.rate, s.interval_hours, s.nsfw),
                         (300, (4.0, 10.0), (2.0, 5.0), 2 * 1024 ** 2, 6.0, 31))
        s = CS.SyncSettings({"civitai_sync_max_files": 0, "civitai_sync_rate": "500k", "civitai_sync_pg_only": True})
        self.assertEqual((s.max_files, s.rate, s.nsfw), (0, 500 * 1024, 1))
        self.assertIsNone(CS.SyncSettings({"civitai_sync_rate": "0"}).rate)

    def test_video_urls_prefer_the_cdn(self):
        urls, ext = CS.media_urls({"id": 5, "url": "abc", "type": "video", "name": "clip.mp4"})
        self.assertEqual(urls[0], f"{CS.IMAGE_CDN}/abc/transcode=true,original=true,quality=100/clip.mp4")
        self.assertEqual(urls[1], f"{CS.MEDIA_CACHE}/abc/original")
        self.assertEqual(ext, "mp4")
        urls, ext = CS.media_urls({"id": 6, "url": "def", "type": "image", "name": None, "mimeType": "image/jpeg"})
        self.assertEqual((urls, ext), ([f"{CS.IMAGE_CDN}/def/original=true/6.jpeg"], "jpeg"))


class TestSync(Base):
    def setup_one(self, n=3, cap=None, **settings_kw):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image",
                                   "items": [image(i) for i in range(1, n + 1)]}})
        kw = dict(settings_kw)
        if cap is not None:
            kw["civitai_sync_max_files"] = cap
        stash = FakeStash([self.lib], self.settings([self.col()], **kw))
        return civ, stash

    def test_downloads_new_files_with_sidecars_and_asks_for_a_scan(self):
        civ, stash = self.setup_one(3)
        civ.media[2] = png_with_workflow({"nodes": [1]})
        self.once(stash, civ)
        folder = os.path.join(self.lib, "faves")
        self.assertEqual(sorted(os.listdir(folder)),
                         ["1.json", "1.png", "2.json", "2.png", "2.workflow.json", "3.json", "3.png"])
        with open(os.path.join(folder, "1.png"), "rb") as fh:
            self.assertEqual(fh.read(), civ.bytes_for(1))
        with open(os.path.join(folder, "1.json")) as fh:
            side = json.load(fh)
        self.assertEqual(side["schema"], "civitai-collection-sync/1")
        self.assertEqual((side["id"], side["file"], side["title"], side["tags"]), (1, "1.png", "Post 901", ["woman", "outdoors"]))
        self.assertEqual(side["author"]["url"], "https://civitai.com/user/artist")
        self.assertEqual(side["collection"], {"id": 100, "name": "Faves", "url": "https://civitai.com/collections/100"})
        self.assertEqual(side["prompt"], "a prompt")
        self.assertIsNone(side["comfyui"])
        with open(os.path.join(folder, "2.json")) as fh:
            self.assertEqual(json.load(fh)["comfyui"], {"workflow": "2.workflow.json", "prompt": None, "source": "file"})
        with open(os.path.join(folder, "2.workflow.json")) as fh:
            self.assertEqual(json.load(fh), {"nodes": [1]})
        # Sourcerer's Civitai Info reads the sidecar unchanged
        self.assertEqual(S.sidecar_for(os.path.join(folder, "1.png"))["id"], 1)
        self.assertEqual(stash.scans, [[os.path.join(folder, f"{i}.png") for i in (1, 2, 3)]])
        st = self.state()["collections"]["100"]
        self.assertEqual((st["last_result"], st["remote_total"], st["on_disk"], st["last_downloaded"]), ("ok", 3, 3, 3))
        view = load(os.path.join(self.assets, CS.VIEW_FILE))
        self.assertEqual({k: view["collections"][0][k] for k in ("total", "on_disk", "left", "with_metadata", "backing_off")},
                         {"total": 3, "on_disk": 3, "left": 0, "with_metadata": 3, "backing_off": False})
        status = load(os.path.join(self.assets, CS.STATUS_FILE))
        self.assertEqual((status["status"], status["run_id"]), ("done", "run-1"))

    def test_folder_counts_media_and_the_ones_with_a_sidecar(self):
        folder = os.path.join(self.lib, "counts")
        os.makedirs(folder)
        for name in ("1.png", "1.json", "2.mp4", "3.webp", "3.json", "3.workflow.json", "4.png.part", ".hidden",
                     "5.json"):
            with open(os.path.join(folder, name), "w") as fh:
                fh.write("x")
        os.makedirs(os.path.join(folder, "sub"))
        self.assertEqual(CS.folder_counts(folder), (3, 2))
        self.assertEqual(CS.count_files(folder), 3)
        self.assertEqual(CS.folder_counts(os.path.join(self.lib, "missing")), (0, 0))

    def test_folder_scan_counts_bytes_of_finished_files(self):
        folder = os.path.join(self.lib, "bytes")
        os.makedirs(os.path.join(folder, "sub"))
        for name, size in (("1.png", 1000), ("1.json", 20), ("2.mp4", 5000), ("2.workflow.json", 7),
                           ("3.png.part", 400), ("4.json.tmp", 9), (".hidden", 50), ("sub/9.png", 60)):
            with open(os.path.join(folder, name), "wb") as fh:
                fh.write(b"x" * size)
        self.assertEqual(CS.folder_scan(folder), {"files": 2, "with_metadata": 1, "bytes": 6027})
        self.assertEqual(CS.folder_scan(os.path.join(self.lib, "missing")), {"files": 0, "with_metadata": 0, "bytes": 0})

    def _quiet(self, folder, age=3600):
        t = time.time() - age
        os.utime(folder, (t, t))

    def test_folder_usage_reads_a_folder_again_only_when_it_changed(self):
        folder = os.path.join(self.lib, "cached")
        os.makedirs(folder)
        with open(os.path.join(folder, "1.png"), "wb") as fh:
            fh.write(b"x" * 100)
        self._quiet(folder)
        cache = os.path.join(self.root, "usage.json")
        scans, real = [], CS.folder_scan
        CS.folder_scan = lambda f: scans.append(f) or real(f)
        try:
            self.assertEqual(CS.folder_usage([folder], cache)[folder]["bytes"], 100)
            self.assertEqual(CS.folder_usage([folder, folder], cache)[folder]["bytes"], 100)
            self.assertEqual(len(scans), 1, "an unchanged folder comes from the cache")
            # a file growing in place doesn't touch the folder: still the cached value until Refresh
            with open(os.path.join(folder, "1.png"), "ab") as fh:
                fh.write(b"x" * 50)
            self.assertEqual(CS.folder_usage([folder], cache)[folder]["bytes"], 100)
            self.assertEqual(CS.folder_usage([folder], cache, fresh=True)[folder]["bytes"], 150)
            self.assertEqual(len(scans), 2)
            # a new file (moved into place) changes the folder's mtime: read again
            with open(os.path.join(folder, "2.png"), "wb") as fh:
                fh.write(b"x" * 10)
            self._quiet(folder, 1800)
            self.assertEqual(CS.folder_usage([folder], cache)[folder], {"files": 2, "with_metadata": 0, "bytes": 160})
            self.assertEqual(len(scans), 3)
            # a folder that changed a moment ago isn't trusted from the cache
            os.utime(folder)
            CS.folder_usage([folder], cache)
            CS.folder_usage([folder], cache)
            self.assertEqual(len(scans), 5)
            # a broken cache file is just ignored
            with open(cache, "w") as fh:
                fh.write("{not json")
            self.assertEqual(CS.folder_usage([folder], cache)[folder]["bytes"], 160)
        finally:
            CS.folder_scan = real

    def test_view_shows_bytes_per_collection_and_in_total(self):
        civ, stash = self.setup_one(3)
        self.once(stash, civ)
        folder = os.path.join(self.lib, "faves")
        expect = sum(os.path.getsize(os.path.join(folder, n)) for n in os.listdir(folder))
        view = load(os.path.join(self.assets, CS.VIEW_FILE))
        self.assertEqual(view["collections"][0]["bytes"], expect)
        self.assertEqual(view["bytes"], expect)
        # a second collection in the same folder doesn't count its files twice in the total
        other = self.col("200", "Same folder")
        s = CS.SyncSettings(self.settings([self.col(), other]))
        view = CS.write_view(CS.Store(self.assets), s, self.assets, time.time())
        self.assertEqual([c["bytes"] for c in view["collections"]], [expect, expect])
        self.assertEqual(view["bytes"], expect)

    def test_second_run_fetches_only_what_is_new(self):
        civ, stash = self.setup_one(2)
        self.once(stash, civ)
        civ.collections["100"]["items"].insert(0, image(9))
        civ.requests.clear()
        self.once(stash, civ)
        media = [u for u, _ in civ.requests if "image.civitai.com" in u]
        self.assertEqual(len(media), 1)
        self.assertIn("uuid-9", media[0])
        self.assertEqual(stash.scans[-1], [os.path.join(self.lib, "faves", "9.png")])

    def test_files_already_on_disk_are_kept_and_get_a_sidecar(self):
        civ, stash = self.setup_one(2)
        folder = os.path.join(self.lib, "faves")
        os.makedirs(folder)
        with open(os.path.join(folder, "1.png"), "wb") as fh:
            fh.write(b"mine")
        self.once(stash, civ)
        with open(os.path.join(folder, "1.png"), "rb") as fh:
            self.assertEqual(fh.read(), b"mine")           # not downloaded again
        self.assertTrue(os.path.exists(os.path.join(folder, "1.json")))   # backfilled
        self.assertEqual(stash.scans, [[os.path.join(folder, "2.png")]])

    def test_never_deletes_local_files(self):
        civ, stash = self.setup_one(3)
        self.once(stash, civ)
        folder = os.path.join(self.lib, "faves")
        with open(os.path.join(folder, "mine.mp4"), "wb") as fh:
            fh.write(b"x")
        os.remove(os.path.join(folder, "2.png"))            # deleted locally
        civ.collections["100"]["items"] = [image(1)]        # 3 removed from the collection on Civitai
        civ.requests.clear()
        self.once(stash, civ)
        self.assertEqual(sorted(f for f in os.listdir(folder) if not f.endswith(".json")), ["1.png", "3.png", "mine.mp4"])
        self.assertFalse([u for u, _ in civ.requests if "image.civitai.com" in u])   # 2 isn't fetched again

    def test_recheck_brings_back_deleted_files(self):
        civ, stash = self.setup_one(2)
        self.once(stash, civ)
        os.remove(os.path.join(self.lib, "faves", "2.png"))
        CS.task_recheck(stash.settings, self.assets, {"collection": "100"})
        self.once(stash, civ)
        self.assertTrue(os.path.exists(os.path.join(self.lib, "faves", "2.png")))

    def test_pacing_sleeps_before_files_and_between_api_calls(self):
        civ, stash = self.setup_one(3)
        civ.clock = self.clock
        self.once(stash, civ)
        api = [t for u, t in civ.times if "/api/" in u]
        self.assertGreaterEqual(len(api), 8)                 # getById, 2 listing pages, 3 x (tags, generation, post)
        self.assertTrue(all(b - a >= 2.0 for a, b in zip(api, api[1:])))   # 2-5 s between API calls
        media = [t for u, t in civ.times if "image.civitai.com" in u]
        before = [max(t for u, t in civ.times if t < m) for m in media]   # the request just before each file
        self.assertTrue(all(m - b >= 4.0 for m, b in zip(media, before)))  # 4-10 s before each file

    def test_at_most_n_new_files_per_collection_per_round(self):
        civ, stash = self.setup_one(5, cap=2)
        self.once(stash, civ)
        folder = os.path.join(self.lib, "faves")
        self.assertEqual(len([f for f in os.listdir(folder) if f.endswith(".png")]), 2)
        self.assertEqual(self.state()["collections"]["100"]["last_result"], "capped")
        self.once(stash, civ)
        self.assertEqual(len([f for f in os.listdir(folder) if f.endswith(".png")]), 4)

    def test_a_collections_own_limit_overrides_the_global_one(self):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(i) for i in range(1, 6)]},
                           "200": {"name": "Other", "type": "Image", "items": [image(i) for i in range(11, 16)]}})
        stash = FakeStash([self.lib], self.settings([self.col(max_files=1), self.col("200", "Other", "other", max_files=0)],
                                                    civitai_sync_max_files=3))
        self.once(stash, civ)
        count = lambda d: len([f for f in os.listdir(os.path.join(self.lib, d)) if f.endswith(".png")])
        self.assertEqual((count("faves"), count("other")), (1, 5))     # 1 = its own cap, 0 = no cap
        self.assertEqual(self.state()["collections"]["100"]["last_result"], "capped")
        view = json.load(open(os.path.join(self.assets, CS.VIEW_FILE)))
        self.assertEqual([c["max_files"] for c in view["collections"]], [1, 0])
        self.assertEqual([c["max_files"] for c in CS.parse_collections(
            {"civitai_sync_collections": json.dumps([self.col(max_files=""), self.col("2", max_files="-1"),
                                                     self.col("3", max_files="7")])})], [None, None, 7])

    def test_bandwidth_cap(self):
        civ, stash = self.setup_one(1, civitai_sync_rate="1k", civitai_sync_file_sleep="0", civitai_sync_api_sleep="0")
        size = len(civ.bytes_for(1))
        civ.media[1] = b"z" * (200 * 1024)
        size = len(civ.media[1])
        self.once(stash, civ)
        # 200 KiB at 1 KiB/s: the copy loop slept about 200 s
        self.assertGreaterEqual(sum(self.clock.sleeps), size / 1024 - 1)

    def test_resumes_a_partial_download(self):
        civ, stash = self.setup_one(1)
        folder = os.path.join(self.lib, "faves")
        os.makedirs(folder)
        body = civ.bytes_for(1)
        with open(os.path.join(folder, "1.png.part"), "wb") as fh:
            fh.write(body[:500])
        self.once(stash, civ)
        media = [h for u, h in civ.requests if "image.civitai.com" in u]
        self.assertEqual(media[0].get("range"), "bytes=500-")
        with open(os.path.join(folder, "1.png"), "rb") as fh:
            self.assertEqual(fh.read(), body)
        self.assertFalse(os.path.exists(os.path.join(folder, "1.png.part")))

    def test_resumes_when_a_download_breaks_off(self):
        civ, stash = self.setup_one(1)
        civ.cut_after["uuid-1"] = 300
        self.once(stash, civ)
        media = [h for u, h in civ.requests if "image.civitai.com" in u]
        self.assertEqual([h.get("range") for h in media], [None, "bytes=300-"])
        with open(os.path.join(self.lib, "faves", "1.png"), "rb") as fh:
            self.assertEqual(fh.read(), civ.bytes_for(1))

    def test_video_falls_back_to_the_media_cache(self):
        civ = FakeCivitai({"100": {"name": "Vids", "type": "Image", "items": [image(4, kind="video")]}})
        stash = FakeStash([self.lib], self.settings([self.col()]))
        civ.missing.add("image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/uuid-4")
        self.once(stash, civ)
        media = [u for u, _ in civ.requests if "civitai.com/" in u and "/api/" not in u]
        self.assertTrue(media[0].startswith("https://image.civitai.com/"))
        self.assertTrue(media[1].startswith("https://image-b2.civitai.com/"))
        self.assertTrue(os.path.exists(os.path.join(self.lib, "faves", "4.mp4")))

    def test_429_waits_inside_the_run_then_rests_the_collection_and_ends_the_round(self):
        civ = FakeCivitai({"100": {"name": "A", "type": "Image", "items": [image(1), image(2)]},
                           "200": {"name": "B", "type": "Image", "items": [image(3)]}})
        stash = FakeStash([self.lib], self.settings([self.col("100", "A", "a"), self.col("200", "B", "b")]))
        civ.rate_limit["image.getInfinite"] = 1            # one 429, then fine
        t0 = self.clock.now()
        self.once(stash, civ)
        self.assertGreaterEqual(sum(self.clock.sleeps), 240)   # waited 120-360 s (midpoint 240), in slices
        st = self.state()
        a = st["collections"]["100"]
        self.assertEqual(sorted(os.listdir(os.path.join(self.lib, "a")))[:2], ["1.json", "1.png"])   # run went on
        self.assertEqual(a["backoff_level"], 1)
        self.assertAlmostEqual(a["backoff_until"] - a["last_end"], 1800)
        self.assertNotIn("200", st["collections"])           # the round stopped before B
        self.assertGreater(self.clock.now(), t0)
        # next round: A is resting, B runs
        self.once(stash, civ)
        st = self.state()
        self.assertEqual(st["collections"]["200"]["last_result"], "ok")
        self.assertEqual(st["collections"]["100"]["backoff_level"], 1)
        # once the rest is over, a clean run resets the backoff
        self.clock.t = a["backoff_until"] + 1
        self.once(stash, civ)
        st = self.state()["collections"]["100"]
        self.assertNotIn("backoff_level", st)
        self.assertNotIn("backoff_until", st)

    def test_backoff_grows_with_each_rate_limited_run(self):
        civ, stash = self.setup_one(1)
        for level, rest in ((1, 1800), (2, 3600), (3, 7200)):
            civ.rate_limit["collection.getById"] = 1
            self.clock.t += 2 * 86400
            self.once(stash, civ)
            st = self.state()["collections"]["100"]
            self.assertEqual(st["backoff_level"], level)
            self.assertAlmostEqual(st["backoff_until"] - st["last_end"], rest)

    def test_persistent_429_on_a_download_stops_the_collection(self):
        civ, stash = self.setup_one(2)
        civ.rate_limit["image.civitai.com"] = 99
        self.once(stash, civ)
        st = self.state()["collections"]["100"]
        self.assertEqual((st["last_result"], st["backoff_level"]), ("rate_limited", 1))
        self.assertEqual(len([u for u in civ.calls("image.civitai.com")]), CS.RETRIES + 1)
        self.assertEqual(stash.scans, [])

    def test_sync_one_now_ignores_backoff(self):
        civ, stash = self.setup_one(1)
        CS.Store(self.assets).cstatus("100", backoff_level=2, backoff_until=self.clock.now() + 3600)
        self.once(stash, civ)
        self.assertFalse(os.path.exists(os.path.join(self.lib, "faves", "1.png")))
        self.syncer(stash, civ, {"collection": "https://civitai.com/collections/100"}).run("collections_sync_once")
        self.assertTrue(os.path.exists(os.path.join(self.lib, "faves", "1.png")))

    def test_folder_outside_the_library_is_refused(self):
        civ = FakeCivitai({"100": {"name": "A", "type": "Image", "items": [image(1)]}})
        stash = FakeStash([self.lib], self.settings([{"id": "100", "name": "A", "type": "Image",
                                                      "folder": os.path.join(self.root, "elsewhere")}]))
        self.once(stash, civ)
        st = self.state()["collections"]["100"]
        self.assertEqual(st["last_result"], "error")
        self.assertIn("isn't inside a Stash library folder", st["last_error"])
        self.assertFalse(os.path.exists(os.path.join(self.root, "elsewhere")))

    def test_post_collection(self):
        civ = FakeCivitai({"300": {"name": "Posts", "type": "Post", "items": [55]}})
        civ.posts[55] = {"title": "My post", "images": [image(11), image(12)]}
        stash = FakeStash([self.lib], self.settings([self.col("300", "Posts", "posts", type="Post")]))
        self.once(stash, civ)
        with open(os.path.join(self.lib, "posts", "11.json")) as fh:
            side = json.load(fh)
        self.assertEqual((side["title"], side["post_tags"], side["author"]["username"]), ("My post", ["posttag"], "poster"))
        self.assertEqual(self.state()["collections"]["300"]["remote_total"], 2)


class TestOverTime(Base):
    def setup_two(self):
        civ = FakeCivitai({"100": {"name": "A", "type": "Image", "items": [image(i) for i in range(1, 5)]},
                           "200": {"name": "B", "type": "Image", "items": [image(9)]}})
        stash = FakeStash([self.lib], self.settings([self.col("100", "A", "a"), self.col("200", "B", "b")]))
        return civ, stash

    def test_steps_aside_for_other_jobs_and_carries_on(self):
        civ, stash = self.setup_two()
        # a Stash scan gets queued while the first collection is downloading
        stash.jobs_after = (8, [{"id": "1", "status": "RUNNING", "description": f"Running plugin task: {CS.LOOP_TASK}"},
                                {"id": "2", "status": "READY", "description": "Scanning..."}])
        msg = self.syncer(stash, civ).run("collections_sync")
        self.assertIn("other Stash tasks are waiting", msg)
        self.assertEqual(stash.tasks[-1][0], CS.LOOP_TASK)
        self.assertEqual(stash.tasks[-1][1]["relay"], "1")
        self.assertEqual(stash.tasks[-1][1]["run_id"], "run-1")
        got = sorted(f for f in os.listdir(os.path.join(self.lib, "a")) if f.endswith(".png"))
        self.assertTrue(0 < len(got) < 4)
        self.assertEqual(stash.scans, [[os.path.join(self.lib, "a", f) for f in got]])   # scan queued before the relay
        st = self.state()
        self.assertTrue(st["loop"]["wanted"])
        self.assertEqual(st["round"]["progress"]["100"]["position"], len(got))
        listing_calls = len(civ.calls("image.getInfinite"))
        # the queue is clear again: the next copy picks up mid-collection without listing again
        stash.jobs_after, stash.jobs = None, []
        sy = self.syncer(stash, civ, {"relay": "1", "run_id": "run-1"}, relay_seconds=10 ** 9)
        stash.jobs_after = (60, [{"id": "3", "status": "READY", "description": "Generate"}])
        sy.run("collections_sync")
        self.assertEqual(sorted(f for f in os.listdir(os.path.join(self.lib, "a")) if f.endswith(".png")),
                         ["1.png", "2.png", "3.png", "4.png"])
        self.assertTrue(os.path.exists(os.path.join(self.lib, "b", "9.png")))
        self.assertEqual(len(civ.calls("image.getInfinite")) - listing_calls, 1)   # only B was listed
        st = self.state()
        self.assertIsNone(st["round"])
        # the round ended, the loop waited for the next one until the Generate job came along
        self.assertGreater(st["next_round_at"], self.clock.now())
        self.assertEqual(st["loop"]["state"], "handed over")

    def test_waits_for_the_next_round_and_runs_it(self):
        civ, stash = self.setup_two()
        stash.jobs_after = (10 ** 9, [])
        sy = self.syncer(stash, civ, relay_seconds=10 ** 9)
        # stop the loop once it has waited into the second round
        first_round_end = {}

        def check():
            st = CS.Store(self.assets).load()
            if not first_round_end and st.get("next_round_at"):
                first_round_end["t"] = st["next_round_at"]
                civ.collections["200"]["items"].append(image(10))
            if first_round_end and st.get("next_round_at", 0) > first_round_end["t"]:
                raise CS.Handover("test over", requeue=False)
        orig = sy.check_queue

        def check_queue():
            orig()
            check()
        sy.check_queue = check_queue
        sy.run("collections_sync")
        self.assertTrue(os.path.exists(os.path.join(self.lib, "b", "10.png")))
        self.assertGreaterEqual(self.clock.now(), first_round_end["t"])

    def test_hands_over_to_a_fresh_copy_after_a_while(self):
        civ, stash = self.setup_two()
        sy = self.syncer(stash, civ, relay_seconds=60)
        msg = sy.run("collections_sync")
        self.assertIn("fresh copy", msg)
        self.assertEqual(stash.tasks[-1][0], CS.LOOP_TASK)

    def test_a_second_loop_already_queued_takes_over(self):
        civ, stash = self.setup_two()
        stash.jobs = [{"id": "2", "status": "READY", "description": f"Running plugin task: {CS.LOOP_TASK}"}]
        msg = self.syncer(stash, civ).run("collections_sync")
        self.assertIn("another copy", msg)
        self.assertEqual(stash.tasks, [])

    def test_stop(self):
        civ, stash = self.setup_two()
        CS.Store(self.assets).update(lambda d: d["loop"].update(wanted=True))
        CS.task_stop(self.assets)
        msg = self.syncer(stash, civ, {"relay": "1"}).run("collections_sync")
        self.assertIn("stopped", msg)
        self.assertFalse(civ.requests)

    def test_hook_restarts_a_loop_that_went_quiet(self):
        stash = FakeStash([self.lib], {})
        store = CS.Store(self.assets)
        store.update(lambda d: d["loop"].update(wanted=True, heartbeat=1000.0))
        self.assertTrue(CS.maybe_resume(stash, self.assets, S.PLUGIN_ID, now=1000.0 + CS.STALE_SECONDS + 1))
        self.assertEqual(stash.tasks, [(CS.LOOP_TASK, {"mode": "collections_sync", "relay": "1"})])
        # alive (fresh heartbeat), or not wanted: nothing
        self.assertFalse(CS.maybe_resume(stash, self.assets, S.PLUGIN_ID, now=1000.0 + CS.STALE_SECONDS + 2))
        store.update(lambda d: d["loop"].update(wanted=False, heartbeat=0))
        self.assertFalse(CS.maybe_resume(stash, self.assets, S.PLUGIN_ID, now=10 ** 10))
        self.assertEqual(len(stash.tasks), 1)



class TestTasksAndSecrets(Base):
    def test_list_collections_including_private(self):
        civ = FakeCivitai({"100": {"name": "Secret faves", "type": "Image", "read": "Private", "items": []},
                           "200": {"name": "Poses", "type": "Model", "items": []}})
        stash = FakeStash([self.lib], self.settings([], civitai_sync_root=self.lib + "/civitai"))
        CS.OPENER, saved = civ, CS.OPENER
        try:
            msg = CS.task_list(stash, stash.settings, self.assets, clock=self.clock)
        finally:
            CS.OPENER = saved
        data = load(os.path.join(self.assets, CS.LIST_FILE))
        by_id = {c["id"]: c for c in data["collections"]}
        self.assertEqual(by_id["100"]["read"], "Private")
        self.assertTrue(by_id["100"]["syncable"])
        self.assertEqual(by_id["100"]["suggested_folder"], self.lib + "/civitai/Secret faves")
        self.assertFalse(by_id["200"]["syncable"])
        self.assertIn("2 collections", msg)

    def test_add_and_remove_keep_the_other_settings(self):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": []},
                           "200": {"name": "Poses", "type": "Model", "items": []}})
        stash = FakeStash([self.lib], self.settings([], civitai_creator_as="performer"))
        CS.task_add(stash, stash.settings, S.PLUGIN_ID, {"collection": "https://civitai.com/collections/100",
                                                         "folder": self.lib + "/faves/"}, clock=self.clock, opener=civ)
        cols = json.loads(stash.settings["civitai_sync_collections"])
        self.assertEqual([(c["id"], c["folder"], c["name"]) for c in cols], [("100", self.lib + "/faves", "Faves")])
        self.assertEqual((stash.settings[CS.KEY_SETTING], stash.settings["civitai_creator_as"]), (KEY, "performer"))
        with self.assertRaises(CS.SyncError):
            CS.task_add(stash, stash.settings, S.PLUGIN_ID, {"collection": "100", "folder": "/elsewhere"},
                        clock=self.clock, opener=civ)
        with self.assertRaises(CS.SyncError):
            CS.task_add(stash, stash.settings, S.PLUGIN_ID, {"collection": "200", "folder": self.lib + "/p"},
                        clock=self.clock, opener=civ)
        CS.task_add(stash, stash.settings, S.PLUGIN_ID, {"collection": "100", "max_files": "25"},
                    clock=self.clock, opener=civ)
        cols = json.loads(stash.settings["civitai_sync_collections"])
        self.assertEqual((cols[0]["folder"], cols[0]["max_files"]), (self.lib + "/faves", 25))
        CS.task_remove(stash, stash.settings, S.PLUGIN_ID, {"collection": "100"})
        self.assertEqual(json.loads(stash.settings["civitai_sync_collections"]), [])

    def test_key_only_goes_to_the_api_and_never_into_output(self):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(1), image(2, kind="video")]}})
        stash = FakeStash([self.lib], self.settings([self.col()]))
        civ.rate_limit["tag.getVotableTags"] = 1
        self.once(stash, civ)
        for url, headers in civ.requests:
            if "/api/" in url:
                self.assertEqual(headers.get("authorization"), "Bearer " + KEY)
            else:
                self.assertNotIn("authorization", headers)
                self.assertNotIn(KEY, url)
        self.assertTrue(os.path.exists(os.path.join(self.lib, "faves", "2.mp4")))
        self.assertNotIn(KEY, self.all_output(stash))

    def test_key_never_in_errors_from_plugin_main(self):
        stash = FakeStash([self.lib], self.settings([self.col()]))

        def leaky(req, timeout):                       # an error that quotes the key back
            raise OSError(f"proxy refused Authorization: Bearer {KEY}")
        saved = (S.stash_from_connection, S.ASSETS_DIR, CS.OPENER, CS.Clock)
        S.stash_from_connection = lambda conn: stash
        CS.OPENER, CS.Clock = leaky, FakeClock
        err = io.StringIO()
        try:
            from contextlib import redirect_stderr
            with redirect_stderr(err):
                out = S.plugin_main({"server_connection": {"PluginDir": self.root},
                                     "args": {"mode": "collections_list", "run_id": "r9"}})
                stash.settings[CS.KEY_SETTING] = KEY
                bad = S.plugin_main({"server_connection": {"PluginDir": self.root},
                                     "args": {"mode": "collections_add", "collection": "100", "folder": KEY}})
        finally:
            S.stash_from_connection, S.ASSETS_DIR, CS.OPENER, CS.Clock = saved
        self.assertIn("error", out)
        self.assertIn("error", bad)
        self.assertNotIn(KEY, json.dumps(out) + json.dumps(bad) + err.getvalue())
        status = load(os.path.join(self.root, "assets", CS.STATUS_FILE))
        self.assertEqual(status["status"], "error")
        self.assertNotIn(KEY, self.all_output(stash))

    def test_plugin_main_runs_a_round(self):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(1)]}})
        stash = FakeStash([self.lib], self.settings([self.col()], civitai_sync_file_sleep="0",
                                                    civitai_sync_api_sleep="0", civitai_sync_pause_between=0))
        saved = (S.stash_from_connection, S.ASSETS_DIR, CS.OPENER, CS.Clock)
        S.stash_from_connection = lambda conn: stash
        CS.OPENER, CS.Clock = civ, FakeClock
        try:
            from contextlib import redirect_stderr
            with redirect_stderr(io.StringIO()):
                out = S.plugin_main({"server_connection": {"PluginDir": self.root},
                                     "args": {"mode": "collections_sync_once", "run_id": "r1"}})
                view = S.plugin_main({"server_connection": {"PluginDir": self.root},
                                      "args": {"mode": "collections_status", "run_id": "r2"}})
        finally:
            S.stash_from_connection, S.ASSETS_DIR, CS.OPENER, CS.Clock = saved
        self.assertIn("Round done", out["output"])
        self.assertIn("1 collection set up", view["output"])
        self.assertTrue(os.path.exists(os.path.join(self.lib, "faves", "1.png")))
        data = load(os.path.join(self.root, "assets", CS.VIEW_FILE))
        self.assertEqual((data["collections"][0]["on_disk"], data["has_api_key"]), (1, True))
        self.assertNotIn(KEY, self.all_output(stash))


if __name__ == "__main__":
    unittest.main()
