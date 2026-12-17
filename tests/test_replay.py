import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from enrich.__main__ import get_site
from enrich.audit import reconcile
from enrich.crawl import Crawl, Page
from enrich.extract import decoding_schema
from enrich.recover import recover
from enrich.schema import Result, Usage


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

    @patch("enrich.recover.load_model")
    def test_recovery_and_explicit_byline(self, load):
        model = load.return_value
        text = {
            "product_sentence": "Acme makes payroll software.",
            "capability_sentence": "It automates tax forms.",
            "target_audience": "Payroll teams",
        }
        model.create_chat_completion.return_value = {
            "usage": {"prompt_tokens": 10, "completion_tokens": 5},
            "choices": [{"message": {"content": json.dumps(text)}}],
        }
        result = Result(domain="acme.com", usage=Usage(model="test", input_tokens=12))
        pages = [
            Page("https://acme.com/", "Payroll software.", [], {}),
            Page(
                "https://acme.com/blog/news",
                "3 minute read Lea Smith CEO and Co-Founder",
                [],
                {},
            ),
        ]
        recover(result, pages, Path("test"))
        reconcile(result, pages)
        self.assertEqual(result.usage.input_tokens, 22)
        self.assertEqual(result.target_audience, "Payroll teams")
        self.assertEqual(result.leadership[0].name, "Lea Smith")
        self.assertEqual(result.status, "partial")

    def test_decoder_retains_required_fields(self):
        schema = decoding_schema()
        self.assertFalse(schema["additionalProperties"])
        self.assertIn("leadership", schema["required"])
        self.assertIn("role", schema["$defs"]["Member"]["required"])
