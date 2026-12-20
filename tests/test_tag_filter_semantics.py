"""Task #597: what Stash's scene tag filter does with green (included) and red (excluded) tags.

A user saw "creator + tag A: no scenes, creator + tags A and B: some scenes". Stash's sidebar tag
filter is "includes all" (AND) unless "(any of)" is picked, and a red tag is not "switched off": it
excludes, i.e. hides every scene that has it. So "A green, B red" is A AND NOT B; when all of a
creator's A scenes also have B it is empty, while "A and B green" isn't. Adding a green tag never
widens the result; turning a red tag green can.

These run against a real Stash (they create a studio, tags and file-less scenes in it), so they are
skipped unless SOURCERER_TEST_STASH points at a THROWAWAY Stash without a login, e.g.
    SOURCERER_TEST_STASH=http://127.0.0.1:19897 python3 -m unittest tests.test_tag_filter_semantics
Checked against Stash v0.32.0. The UI side (red items labelled "not") is in tests/ui_test.js.
"""
import json
import os
import unittest
import urllib.request
import uuid

URL = os.environ.get("SOURCERER_TEST_STASH", "").rstrip("/")


@unittest.skipUnless(URL, "set SOURCERER_TEST_STASH to a throwaway Stash to run these")
class TagFilterSemantics(unittest.TestCase):
    @classmethod
    def q(cls, query, variables=None):
        req = urllib.request.Request(URL + "/graphql", json.dumps({"query": query, "variables": variables or {}}).encode(),
                                     {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            d = json.load(r)
        if d.get("errors"):
            raise AssertionError(d["errors"])
        return d["data"]

    @classmethod
    def setUpClass(cls):
        run = uuid.uuid4().hex[:8]
        mk = "mutation($i:TagCreateInput!){tagCreate(input:$i){id}}"
        cls.A, cls.B, cls.C = (cls.q(mk, {"i": {"name": f"t597-{n}-{run}"}})["tagCreate"]["id"] for n in "ABC")
        cls.studio = cls.q("mutation($n:String!){studioCreate(input:{name:$n}){id}}", {"n": f"t597-creator-{run}"})["studioCreate"]["id"]
        # Every one of the creator's A scenes also has B: the case from the report.
        for title, tags in (("AB", [cls.A, cls.B]), ("ABC", [cls.A, cls.B, cls.C]), ("B", [cls.B]), ("C", [cls.C])):
            cls.q("mutation($i:SceneCreateInput!){sceneCreate(input:$i){id}}",
                  {"i": {"title": title, "studio_id": cls.studio, "tag_ids": tags}})

    def titles(self, items, excluded=(), modifier="INCLUDES_ALL"):
        f = {"studios": {"value": [self.studio], "modifier": "INCLUDES"},
             "tags": {"value": list(items), "excludes": list(excluded), "modifier": modifier, "depth": 0}}
        d = self.q("query($f:SceneFilterType){findScenes(scene_filter:$f,filter:{per_page:-1}){scenes{title}}}", {"f": f})
        return sorted(s["title"] for s in d["findScenes"]["scenes"])

    def test_green_tags_are_and(self):
        self.assertEqual(self.titles([self.A]), ["AB", "ABC"])
        self.assertEqual(self.titles([self.A, self.B]), ["AB", "ABC"])
        self.assertEqual(self.titles([self.A, self.B, self.C]), ["ABC"])

    def test_adding_a_green_tag_never_widens(self):
        for base in ([self.A], [self.B], [self.C], [self.A, self.C]):
            for extra in (self.A, self.B, self.C):
                if extra in base:
                    continue
                self.assertLessEqual(set(self.titles(base + [extra])), set(self.titles(base)), (base, extra))

    def test_red_tag_excludes_rather_than_switching_off(self):
        # "A green, B red" is A and NOT B: empty here...
        self.assertEqual(self.titles([self.A], [self.B]), [])
        # ...while "A and B green" isn't. That's the report: not a narrower filter, a different one.
        self.assertEqual(self.titles([self.A, self.B]), ["AB", "ABC"])
        # Red alone hides every scene with that tag.
        self.assertEqual(self.titles([], [self.C]), ["AB", "B"])

    def test_any_of_is_or_and_widens_by_design(self):
        self.assertEqual(self.titles([self.C], modifier="INCLUDES"), ["ABC", "C"])
        self.assertEqual(self.titles([self.C, self.B], modifier="INCLUDES"), ["AB", "ABC", "B", "C"])


if __name__ == "__main__":
    unittest.main()
