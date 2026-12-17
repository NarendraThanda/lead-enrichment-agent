import io
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from enrich.__main__ import get_site
from enrich.crawl import Crawl, Page
from enrich.extract import decoding_schema


class SnapshotTests(unittest.TestCase):
    @patch("enrich.__main__.bounded_crawl")
    def test_replay_keeps_order_and_limit(self, live):
        first = Page("https://acme.com/", "Payroll software", [], {})
        second = Page("https://acme.com/contact", "Ask about Acme", [], {})
        live.return_value = Crawl([first, second])
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            self.assertEqual(
                get_site("acme.com", 2, Path(folder)).pages, [first, second]
            )
            self.assertEqual(get_site("acme.com", 1, Path(folder)).pages, [first])
        live.assert_called_once_with("acme.com", 2)

    def test_decoder_retains_required_fields(self):
        schema = decoding_schema()
        self.assertFalse(schema["additionalProperties"])
        self.assertIn("leadership", schema["required"])
        self.assertIn("role", schema["$defs"]["Member"]["required"])
