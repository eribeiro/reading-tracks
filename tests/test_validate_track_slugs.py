import unittest

from scripts import validate


class TrackSlugTests(unittest.TestCase):
    def run_check(self, lineages):
        validate.errors.clear()
        validate.check_lineages(lineages, [], set())
        return list(validate.errors)

    def test_slug_format(self):
        self.assertEqual(validate.track_slug("batch-to-Dataflow"), "batch-to-dataflow")
        self.assertEqual(validate.track_slug("AI database_Systems"), "ai-database-systems")
        self.assertEqual(validate.track_slug("--x--"), "x")

    def test_distinct_slugs_pass(self):
        self.assertEqual(self.run_check({"lakehouse": [], "batch-to-Dataflow": []}), [])

    def test_colliding_slugs_fail(self):
        errs = self.run_check({"batch-to-Dataflow": [], "batch-to-dataflow": []})
        self.assertEqual(len(errs), 1)
        self.assertIn("collides with lineage 'batch-to-Dataflow'", errs[0])

    def test_empty_slug_fails(self):
        self.assertIn("no letters or digits", self.run_check({"--": []})[0])


if __name__ == "__main__":
    unittest.main()
