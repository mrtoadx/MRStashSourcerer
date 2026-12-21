"""Tests for the generation recipes Sourcerer hands to LewdGen (task #692): the recipe fields in the sidecar,
assets/civitai_recipes.json and when it is written. Synthetic data only. Run from the repo root:
python3 -m unittest discover -s tests"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import civitai_sync as CS  # noqa: E402
import MRStashSourcerer as S  # noqa: E402
from test_civitai_sync import Base, FakeCivitai, FakeStash, image, load  # noqa: E402

GEN = {"meta": {"prompt": "score_9, a lighthouse at dusk, <lora:glowA:0.7>", "negativePrompt": "blurry",
                "steps": 28, "sampler": "DPM++ 2M Karras", "cfgScale": 6.5, "seed": 42, "Size": "832x1216",
                "clipSkip": 2, "Model": "synthModel_v1", "Model hash": "abcdef1234",
                "hashes": {"model": "abcdef1234", "lora:glowA": "0123456789"},
                "civitaiResources": [{"type": "checkpoint", "modelVersionId": 111},
                                     {"type": "lora", "modelVersionId": 222, "weight": 0.7}]},
       "resources": [{"modelId": 1, "modelName": "Synth Model", "modelType": "Checkpoint", "versionId": 111,
                      "versionName": "v1"},
                     {"modelId": 2, "modelName": "Glow A", "modelType": "LORA", "versionId": 222, "strength": 0.7}]}


def sidecar(iid, gen=GEN, **kw):
    kwdict = {"file": dict(image(iid), baseModel="SDXL 1.0", stats={"likeCount": 3}), "url": f"https://x/{iid}"}
    out = CS.build_sidecar(kwdict, f"{iid}.png", ["woman"], gen, {"id": 900 + iid, "title": f"Post {iid}"},
                           now=1_800_000_000)
    out.update(kw)
    return out


def old_sidecar(iid, gen=GEN):
    """A sidecar from before 2.7.0 (or Civitai Collection Sync's): hashes and civitaiResources only raw."""
    side = sidecar(iid, gen)
    for k in ("hashes", "civitai_resources"):
        side.pop(k)
    side["generation"].pop("Model hash")
    return side


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh)


class SidecarFields(unittest.TestCase):
    def test_sidecar_carries_what_lewdgen_maps(self):
        side = sidecar(7)
        self.assertEqual(side["prompt"], GEN["meta"]["prompt"])
        self.assertEqual(side["negative_prompt"], "blurry")
        self.assertEqual(side["generation"], {"steps": 28, "sampler": "DPM++ 2M Karras", "cfgScale": 6.5,
                                              "seed": 42, "Size": "832x1216", "clipSkip": 2,
                                              "Model": "synthModel_v1", "Model hash": "abcdef1234"})
        self.assertEqual(side["hashes"], {"model": "abcdef1234", "lora:glowA": "0123456789"})
        self.assertEqual(side["civitai_resources"][1], {"type": "lora", "modelVersionId": 222, "weight": 0.7})
        self.assertEqual(side["resources"][1]["strength"], 0.7)
        self.assertEqual(side["base_model"], "SDXL 1.0")
        self.assertEqual(side["civitai"]["generation"], GEN)          # the raw answer is still kept

    def test_hidden_generation_data_gives_empty_fields(self):
        side = sidecar(8, gen=None)
        self.assertIsNone(side["prompt"])
        self.assertIsNone(side["hashes"])
        self.assertIsNone(side["civitai_resources"])
        self.assertIsNone(CS.recipe_of(side))

    def test_listing_meta_is_used_when_generation_data_failed(self):
        kwdict = {"file": dict(image(9), meta={"prompt": "a quiet harbour", "hashes": {"model": "feedbeef00"},
                                                "steps": 20})}
        side = CS.build_sidecar(kwdict, "9.png", None, None, None, now=0)
        self.assertEqual((side["prompt"], side["hashes"], side["generation"]),
                         ("a quiet harbour", {"model": "feedbeef00"}, {"steps": 20}))


class RecipeOf(unittest.TestCase):
    def test_keeps_only_the_recipe(self):
        rec = CS.recipe_of(sidecar(7))
        self.assertEqual(rec["schema"], CS.SCHEMA)
        self.assertEqual(rec["id"], 7)
        for gone in ("civitai", "author", "file", "file_url", "post", "collection", "description", "tags"):
            self.assertNotIn(gone, rec)
        self.assertEqual(rec["hashes"]["lora:glowA"], "0123456789")
        self.assertEqual(rec["stats"], {"likeCount": 3})
        self.assertEqual(rec["generation"]["cfgScale"], 6.5)

    def test_old_sidecars_get_their_hashes_lifted_out(self):
        rec = CS.recipe_of(old_sidecar(7))
        self.assertEqual(rec["hashes"], {"model": "abcdef1234", "lora:glowA": "0123456789"})
        self.assertEqual(len(rec["civitai_resources"]), 2)

    def test_prompt_from_the_raw_answer(self):
        side = old_sidecar(7)
        side["prompt"] = side["negative_prompt"] = side["generation"] = side["resources"] = None
        rec = CS.recipe_of(side)
        self.assertEqual((rec["prompt"], rec["negative_prompt"]), (GEN["meta"]["prompt"], "blurry"))
        self.assertEqual(rec["generation"]["steps"], 28)
        self.assertEqual(rec["resources"][0]["versionId"], 111)

    def test_not_a_sidecar(self):
        for side in (None, [], {"prompt": "x"}, {"schema": "other/1", "prompt": "x"}):
            self.assertIsNone(CS.recipe_of(side))


class Export(Base):
    def test_newest_first_one_per_image(self):
        folder = os.path.join(self.lib, "faves")
        write(os.path.join(folder, "1.json"), sidecar(1))
        write(os.path.join(folder, "2_named.json"), sidecar(2))
        write(os.path.join(self.lib, "nested", "deeper", "3.json"), old_sidecar(3))
        write(os.path.join(self.lib, "other", "1.json"), sidecar(1, title="the newer copy"))   # same image
        write(os.path.join(folder, "4.json"), sidecar(4, gen=None))                           # no prompt
        write(os.path.join(folder, "1.workflow.json"), {"nodes": [1]})
        write(os.path.join(folder, "1.prompt.json"), {"1": {}})
        write(os.path.join(folder, "notes.json"), sidecar(5))                                  # no id in the name
        write(os.path.join(folder, "6.json"), {"something": "else"})
        write(os.path.join(self.lib, ".hidden", "7.json"), sidecar(7))
        with open(os.path.join(folder, "1.png"), "wb") as fh:
            fh.write(b"not json at all")
        for n, name in enumerate(("faves/1.json", "faves/2_named.json", "nested/deeper/3.json", "other/1.json",
                                  "faves/4.json", "faves/6.json")):
            os.utime(os.path.join(self.lib, name), (1000 + n, 1000 + n))
        out = CS.export_recipes([self.lib], self.assets, 1_800_000_000)
        data = load(os.path.join(self.assets, CS.RECIPES_FILE))
        self.assertEqual(data["schema"], CS.RECIPES_SCHEMA)
        self.assertEqual([r["id"] for r in data["recipes"]], [1, 3, 2])
        self.assertEqual(data["recipes"][0]["title"], "the newer copy")
        self.assertEqual(data["counts"], {"sidecars": 6, "read": 6, "no_prompt": 1, "not_sidecar": 1,
                                          "unreadable": 0, "duplicates": 1})
        self.assertEqual((out["count"], out["truncated"]), (3, False))
        self.assertNotIn("recipes", out)
        raw = json.dumps(data)
        self.assertNotIn(self.lib, raw)                    # no paths
        self.assertNotIn("artist", raw)                    # no author
        self.assertIn("1 generation recipe", CS.recipes_message(dict(out, count=1)))

    def test_cap_keeps_the_newest(self):
        for i in range(1, 6):
            p = os.path.join(self.lib, f"{i}.json")
            write(p, sidecar(i))
            os.utime(p, (1000 + i, 1000 + i))
        out = CS.export_recipes([self.lib], self.assets, 0, most=2)
        self.assertEqual([r["id"] for r in load(os.path.join(self.assets, CS.RECIPES_FILE))["recipes"]], [5, 4])
        self.assertTrue(out["truncated"])

    def test_setting(self):
        self.assertEqual(CS.recipes_max({}), 2000)
        self.assertEqual(CS.recipes_max({"civitai_recipes_max": 50}), 50)
        self.assertEqual(CS.recipes_max({"civitai_recipes_max": "0"}), 0)
        self.assertEqual(CS.recipes_max({"civitai_recipes_max": "junk"}), 2000)

    def test_a_sync_round_writes_it(self):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(1), image(2)]}})
        stash = FakeStash([self.lib], self.settings([self.col()]))
        self.once(stash, civ)
        data = load(os.path.join(self.assets, CS.RECIPES_FILE))
        self.assertEqual(sorted(r["id"] for r in data["recipes"]), [1, 2])
        self.assertEqual(data["recipes"][0]["prompt"], "a prompt")
        self.assertTrue(any(CS.RECIPES_FILE in m for _, m in self.log.lines))

    def test_a_round_with_the_export_off(self):
        civ = FakeCivitai({"100": {"name": "Faves", "type": "Image", "items": [image(1)]}})
        stash = FakeStash([self.lib], self.settings([self.col()], civitai_recipes_max=0))
        self.once(stash, civ)
        self.assertFalse(os.path.exists(os.path.join(self.assets, CS.RECIPES_FILE)))

    def test_the_plugin_task(self):
        write(os.path.join(self.lib, "1.json"), sidecar(1))
        stash = FakeStash([self.lib], {})
        old = S.ASSETS_DIR
        S.ASSETS_DIR = self.assets
        try:
            msg = S.export_recipes(stash, {}, self.log)
            self.assertIn("1 generation recipe for LewdGen", msg)
            self.assertTrue(os.path.exists(os.path.join(self.assets, CS.RECIPES_FILE)))
            msg = S.export_recipes(stash, {"civitai_recipes_max": 0}, self.log)
            self.assertIn("off", msg)
            self.assertFalse(os.path.exists(os.path.join(self.assets, CS.RECIPES_FILE)))
        finally:
            S.ASSETS_DIR = old


if __name__ == "__main__":
    unittest.main()
