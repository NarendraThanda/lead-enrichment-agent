"""Exercise the HTTP API without network access or model weights."""

import socket
import tempfile
import time
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from enrich.schema import Result
from enrich.web import Job, create_app, public_domain

CLIENT = {"X-Relay-Client": "dashboard"}


class DashboardTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.model = self.folder / "model.gguf"
        self.model.touch()
        self.client = self.enterContext(TestClient(create_app(self.folder, self.model)))

    def start(self, **fields):
        return self.client.post("/api/runs", json=fields, headers=CLIENT)

    def finish(self, key):
        for _ in range(200):
            job = self.client.get(f"/api/runs/{key}").json()
            if job["status"] not in {"running", "stopping"}:
                return job
            time.sleep(0.01)
        self.fail("Worker did not finish")

    def test_dashboard_serves_only_public_assets(self):
        self.assertIn("Lead enrichment", self.client.get("/").text)
        self.assertIn("tailwindcss", self.client.get("/static/app.css").text)
        for path in (
            "/.env",
            "/static/.env",
            "/static/%2e%2e/%2e%2e/.env.example",
            "/models/model.gguf",
        ):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get("/api/runs").json()["runs"], [])
        self.assertEqual(self.client.get(f"/api/runs/{uuid4()}").status_code, 404)

    def test_sample_works_without_model(self):
        self.model.unlink()
        self.assertFalse(self.client.get("/api/runs").json()["model_ready"])
        self.assertEqual(self.client.get("/api/sample").status_code, 200)
        self.assertEqual(self.start(domains=["example.com"]).status_code, 503)

    def test_validation_and_cross_site_requests(self):
        valid = {"domains": ["example.com"]}
        for headers in ({}, {**CLIENT, "Sec-Fetch-Site": "cross-site"}):
            response = self.client.post("/api/runs", json=valid, headers=headers)
            self.assertEqual(response.status_code, 403)
        for domains in (
            [],
            ["localhost"],
            ["192.168.1.1"],
            ["a.test/path"],
            ["x.com"] * 11,
        ):
            self.assertEqual(self.start(domains=domains).status_code, 422)
        for options in ({"max_pages": 16}, {"max_pages": 0}, {"model": "other"}):
            self.assertEqual(self.start(**valid, **options).status_code, 422)

    @patch("enrich.web.socket.getaddrinfo")
    def test_nonpublic_dns_answers(self, lookup):
        lookup.return_value = [
            (None, None, None, None, (address, 443)) for address in ("1.1.1.1", "::1")
        ]
        self.assertFalse(public_domain("example.com"))
        lookup.side_effect = socket.gaierror()
        self.assertFalse(public_domain("unreachable.invalid"))

    @patch("enrich.web.public_domain", side_effect=[False, True])
    @patch("enrich.web.run")
    def test_failed_host_then_success(self, run, resolve):
        run.return_value = [
            Result(domain="example.com", status="partial", usage={"model": "fixture"})
        ]
        response = self.start(
            domains=["a.invalid", "WWW.Example.com", "example.com"], max_pages=2
        )
        self.assertEqual(response.status_code, 202)
        job = self.finish(response.json()["id"])
        self.assertEqual(job["status"], "complete")
        self.assertEqual([r["status"] for r in job["results"]], ["failed", "partial"])
        self.assertEqual(run.call_args.args[0], ["example.com"])
        self.assertEqual(run.call_args.args[3], 2)
        self.assertEqual(self.client.get("/api/runs").json()["runs"][0]["count"], 2)

    @patch("enrich.web.public_domain", return_value=True)
    def test_busy_progress_and_stop_after_current(self, resolve):
        entered, release = Event(), Event()

        def work(domains, output, model, pages, *, progress):
            progress("Crawling pages")
            entered.set()
            release.wait(5)
            return [Result(domain=domains[0], usage={"model": model.name})]

        with patch("enrich.web.run", side_effect=work):
            key = self.start(domains=["a.com", "b.com"]).json()["id"]
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(
                    self.client.get(f"/api/runs/{key}").json()["stage"],
                    "Crawling pages",
                )
                self.assertEqual(self.start(domains=["c.com"]).status_code, 409)
                stop = self.client.post(f"/api/runs/{key}/stop", headers=CLIENT)
                self.assertEqual(stop.json()["status"], "stopping")
            finally:
                release.set()
            done = self.finish(key)
        self.assertEqual(done["status"], "stopped")
        self.assertEqual(len(done["results"]), 1)

    def test_restart_preserves_finished_profiles(self):
        job = Job(
            domains=["a.com", "b.com"],
            results=[Result(domain="a.com", usage={"model": "fixture"})],
        )
        (self.folder / f"{job.id}.json").write_text(job.model_dump_json())
        response = self.client.get(f"/api/runs/{job.id}").json()
        self.assertEqual(response["status"], "interrupted")
        self.assertEqual(response["results"][0]["domain"], "a.com")
