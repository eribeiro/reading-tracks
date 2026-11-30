import tempfile
import unittest
from pathlib import Path

from scripts import validate


class JsonLoadingTests(unittest.TestCase):
    def setUp(self):
        validate.errors.clear()
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()
        validate.errors.clear()

    def test_valid_json_loads(self):
        (self.root / "config.json").write_text('{"schema_version": 5}')
        self.assertEqual(validate.load_json("config.json", self.root), {"schema_version": 5})
        self.assertEqual(validate.errors, [])

    def test_malformed_json_reports_error_with_location(self):
        (self.root / "config.json").write_text('{\n  "schema_version": 5,\n}')
        self.assertIsNone(validate.load_json("config.json", self.root))
        self.assertEqual(len(validate.errors), 1)
        self.assertIn("config.json: invalid JSON", validate.errors[0])
        self.assertIn("line 3", validate.errors[0])

    def test_missing_file_reports_error(self):
        self.assertIsNone(validate.load_json("data/papers.json", self.root))
        self.assertIn("data/papers.json: file not found", validate.errors[0])


if __name__ == "__main__":
    unittest.main()
