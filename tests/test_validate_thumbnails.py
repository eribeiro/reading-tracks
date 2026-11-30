import tempfile
import unittest
from pathlib import Path

from scripts import validate


class ThumbnailValidationTests(unittest.TestCase):
    def run_check(self, papers, files=()):
        validate.errors.clear()
        with tempfile.TemporaryDirectory() as root:
            for f in files:
                path = Path(root) / f
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"x")
            validate.check_thumbnails(papers, root)
        return list(validate.errors)

    def test_missing_thumbnail_is_allowed(self):
        self.assertEqual(self.run_check([{"id": "a-2020"}]), [])

    def test_existing_thumbnail_passes(self):
        papers = [{"id": "a-2020", "thumbnail": "assets/thumbnails/a-2020.webp"}]
        self.assertEqual(self.run_check(papers, ["assets/thumbnails/a-2020.webp"]), [])

    def test_rejects_bad_thumbnails(self):
        errs = "\n".join(self.run_check([
            {"id": "a-2020", "thumbnail": "assets/thumbnails/a-2020.webp"},
            {"id": "b-2020", "thumbnail": "https://example.org/b.png"},
            {"id": "c-2020", "thumbnail": "assets/thumbnails/other-2020.webp"},
            {"id": "d-2020", "thumbnail": "../secret/d-2020.webp"},
        ], ["assets/thumbnails/other-2020.webp"]))
        self.assertIn("thumbnail file 'assets/thumbnails/a-2020.webp' does not exist", errs)
        self.assertIn("'https://example.org/b.png' must be a path", errs)
        self.assertIn("should be named after the paper id", errs)
        self.assertIn("'../secret/d-2020.webp' must be a path", errs)


if __name__ == "__main__":
    unittest.main()
