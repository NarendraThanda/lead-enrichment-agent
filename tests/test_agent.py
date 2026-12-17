import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

from playwright.sync_api import sync_playwright
from pydantic import ValidationError

from enrich.__main__ import run
from enrich.audit import reconcile
from enrich.crawl import (
    DOM,
    Blocked,
    Crawl,
    Page,
    clean,
    internal,
    normalize,
    priority,
    read_page,
)
from enrich.extract import evidence, extract, profile_matches, supported, verify
from enrich.schema import Extraction, Result, Usage

URL = "https://acme.com/about"
EMAIL = "sales@acme.com"
PROFILE = "https://www.linkedin.com/in/lea-smith"
PAGE = Page(
    URL,
    "Acme builds payroll software. Lea Smith, CEO and Co-Founder. Our investors Tom Hill, CTO",
    [EMAIL],
    {PROFILE: "Lea Smith, CEO"},
)
DATA = {
    "product_sentence": "Acme makes payroll software.",
    "capability_sentence": "It helps employers pay staff.",
    "target_audience": "Payroll teams",
    "contact_points": [EMAIL, "fake@acme.com"],
    "leadership": [{"name": "Lea Smith", "role": "CEO", "linkedin_url": None}],
    "confidence": 1.0,
}


class AgentTests(unittest.TestCase):
    def test_domain_validation(self):
        self.assertEqual(normalize(" WWW.Acme.com "), "acme.com")
        for bad in [
            "127.0.0.1",
            "localhost",
            "a.com/login",
            "https://acme.com",
            "invalid@acme.com",
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                normalize(bad)

    def test_stay_on_site(self):
        self.assertEqual(internal(URL + "?campaign=test#team", "acme.com"), URL)
        self.assertEqual(
            internal("https://docs.acme.com/support", "acme.com"),
            "https://docs.acme.com/support",
        )
        for bad in [
            "https://notacme.com",
            "https://acme.com.evil.com",
            "http://acme.com",
            "https://user@acme.com",
            "https://acme.com:8000",
        ]:
            self.assertIsNone(internal(bad, "acme.com"))

    def test_frontier(self):
        self.assertLess(priority(URL), priority("https://acme.com/pricing/"))
        self.assertIsNone(priority("https://acme.com/jp/about"))
        self.assertIsNone(priority("https://acme.com/logout"))

    def test_investors_and_customers_excluded(self):
        quote = Page("https://acme.com/", "Tom Hill, CTO of customer", [], {})
        self.assertNotIn(
            "Tom Hill", str(evidence([PAGE, quote])["leadership_evidence"])
        )
        self.assertFalse(supported("Lea Smith", "CTO", "Lea Smith, CEO"))

    def test_first_name_link_needs_full_slug(self):
        self.assertTrue(profile_matches(PROFILE, "Connect with Lea", "Lea Smith"))
        self.assertFalse(profile_matches(PROFILE, "Connect with Lea", "Lea James"))
        self.assertFalse(profile_matches(PROFILE, "Connect with Liz", "Lea Smith"))
        self.assertFalse(
            profile_matches(
                PROFILE.replace("linkedin.com", "example.org"), "Lea Smith", "Lea Smith"
            )
        )

    def test_press_titles_are_idempotent(self):
        result = Result(domain="acme.com", usage=Usage(model="test"))
        page = Page(
            "https://acme.com/press-media/",
            "Lea Smith Product Architect/Co-Founder Lea built Acme.",
            [],
            {},
        )
        self.assertEqual(reconcile(result, [page]), 1)
        self.assertEqual(reconcile(result, [page]), 0)
        self.assertEqual(result.leadership[0].role, "Product Architect/Co-Founder")
        self.assertIsNone(result.leadership[0].linkedin_url)

    def test_grounding(self):
        r = Result(
            domain="acme.com", usage=Usage(model="test"), contact_sources={EMAIL: URL}
        )
        data = Extraction.model_validate(DATA)
        data.leadership.append(
            data.leadership[0].model_copy(update={"name": "Tom Hill"})
        )
        verify(r, data, [PAGE])
        self.assertEqual(r.contact_points, [EMAIL])
        self.assertEqual([m.linkedin_url for m in r.leadership], [PROFILE])
        self.assertLess(r.confidence, 1)
        self.assertTrue(r.warnings)

    def test_schema_rejects_drift(self):
        for change in [
            {"confidence": 1.1},
            {"confidence": "0.1"},
            {"unexpected": True},
            {"target_audience": "Lea Smith"},
            {"target_audience": "sales@acme.com"},
            {"capability_sentence": "One sentence. Then another."},
        ]:
            with self.subTest(change=change), self.assertRaises(ValidationError):
                Extraction.model_validate({**DATA, **change})

    def test_http_errors(self):
        for status, exc in [
            (404, ValueError),
            (429, Blocked),
            (403, Blocked),
            (503, ValueError),
        ]:
            ctx = Mock()
            page = ctx.new_page.return_value
            page.url = URL
            page.goto.return_value = Mock(status=status, headers={})
            with self.subTest(status=status), self.assertRaises(exc):
                read_page(ctx, URL, "acme.com")
            page.close.assert_called_once()

    def test_challenge(self):
        with self.assertRaises(Blocked):
            clean(
                URL,
                dict(title="Just a moment...", body="Verify you are human"),
                "acme.com",
            )

    @patch("enrich.extract.load_model")
    def test_schema_retry_counts_both_calls(self, load):
        def reply(value):
            return dict(
                choices=[dict(message=dict(content=json.dumps(value)))],
                usage=dict(prompt_tokens=21, completion_tokens=13),
            )

        load.return_value.create_chat_completion.side_effect = [reply({}), reply(DATA)]
        usage = Usage(model="test")
        data = extract("acme.com", [PAGE], Path("model"), usage)
        self.assertEqual(data.target_audience, "Payroll teams")
        self.assertEqual((usage.input_tokens, usage.output_tokens), (42, 26))

    @patch(
        "enrich.__main__.extract",
        side_effect=[
            ValidationError.from_exception_data("bad", []),
            Extraction.model_validate(DATA),
        ],
    )
    @patch(
        "enrich.__main__.bounded_crawl",
        side_effect=[TimeoutError(), Crawl([PAGE]), Crawl([PAGE])],
    )
    @patch("enrich.__main__.recover", side_effect=RuntimeError("failed retry"))
    def test_batch_isolation_and_checkpoint(self, recovery, crawler, llm):
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            output = Path(folder) / "out.json"
            run(["broken.com", "bad.com", "acme.com"], output, Path("model"))
            records = json.loads(output.read_text())
            self.assertEqual(
                [r["status"] for r in records], ["failed", "partial", "ok"]
            )
            self.assertEqual(records[1]["contact_points"], [EMAIL])
            self.assertFalse(output.with_suffix(".json.part").exists())

    def test_rendered_dom(self):
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                executable_path=os.getenv("CHROMIUM_PATH") or None
            )
            page = browser.new_page()
            page.set_content(f"""
                <nav>Ignore navigation <a href="/team">Our team</a></nav>
                <main>Acme builds payroll products for employers.
                <svg><text>Ignore drawing</text></svg></main>
                <footer><a href="mailto:{EMAIL}">Ignore footer</a></footer>
                <script>setTimeout(() => document.querySelector('main').append('Hydrated!'),50)</script>
            """)
            page.wait_for_function("document.body.innerText.includes('Hydrated!')")
            raw = page.evaluate(DOM)
            browser.close()
        item = clean(URL, raw, "acme.com")
        self.assertIn("Hydrated!", item.text)
        self.assertNotIn("Ignore", item.text)
        self.assertIn(EMAIL, item.emails)
        self.assertIn("/team", raw["urls"])
