"""Offline checks for evidence, model choices and single-worker search."""

import os
import tempfile
import time
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from enrich.discover import (
    Queries,
    Search,
    SearchError,
    directory,
    plan,
    rank,
    shortlist,
    web_candidates,
)
from enrich.schema import Usage
from enrich.web import create_app

CLIENT = {"X-Relay-Client": "dashboard"}
TERMS = Queries(search="healthcare voice agents", related="medical voice automation")
ROW = {
    "name": "Acme",
    "status": "Active",
    "website": "https://www.acme.com/landing",
    "all_locations": "London, UK",
    "isHiring": True,
    "one_liner": "Voice agents for healthcare",
    "url": "https://www.ycombinator.com/companies/acme",
}


class DiscoveryTests(unittest.TestCase):
    @patch("enrich.discover.load_model")
    def test_model_expansion_finds_an_indirect_match(self, load):
        request = Search(query="Tools for doctors")
        load.return_value.create_chat_completion.return_value = {
            "usage": {"prompt_tokens": 50, "completion_tokens": 12},
            "choices": [
                {
                    "message": {
                        "content": '{"search":"physicians","related":"clinical automation"}'
                    }
                }
            ],
        }
        usage = Usage(model="test")
        queries = plan(request, Path("model"), usage)
        self.assertEqual(queries.search, request.query)
        self.assertEqual(usage.input_tokens, 50)
        leads = shortlist(
            [{**ROW, "one_liner": "Clinical automation"}], request, queries
        )
        self.assertEqual([r.domain for r in leads], ["acme.com"])

    def test_filters_and_distinct_domains(self):
        rows = [
            ROW,
            ROW,
            {**ROW, "website": "http://x.com", "status": "Inactive"},
            {**ROW, "website": "https://y.com", "isHiring": False},
            {**ROW, "website": "https://z.com", "all_locations": "Boston, US"},
            {
                **ROW,
                "website": "https://testing.com",
                "one_liner": "Voice agent testing",
            },
            {**ROW, "website": "https://127.0.0.1/"},
        ]
        selected = shortlist(
            rows,
            Search(
                query="voice agents for healthcare",
                location="United Kingdom",
                hiring=True,
            ),
            TERMS,
        )
        self.assertEqual([r.domain for r in selected], ["acme.com"])
        self.assertEqual(selected[0].url, ROW["url"])
        self.assertEqual(
            shortlist(
                rows,
                Search(query="agriculture"),
                Queries(search="agriculture", related="farming"),
            ),
            [],
        )

    @patch("enrich.discover.load_model")
    def test_accept_only_distinct_source_ids(self, load):
        query = Search(query="Healthcare", limit=2)
        leads = shortlist([ROW, {**ROW, "website": "https://other.com"}], query, TERMS)
        llm = load.return_value
        llm.tokenize.return_value = [1]
        llm.create_chat_completion.return_value = {
            "usage": {"prompt_tokens": 49, "completion_tokens": 10},
            "choices": [{"message": {"content": '{"ids":[-1,0,3,2,2,1]}'}}],
        }
        usage = Usage(model="test")
        result = rank(query, leads, Path("model"), usage, TERMS)
        self.assertEqual([r.domain for r in result], ["other.com", "acme.com"])
        self.assertEqual(usage.input_tokens, 49)
        self.assertEqual(usage.output_tokens, 10)
        self.assertEqual(rank(query, [], Path("model"), usage, TERMS), [])
        llm.create_chat_completion.assert_called_once()

    @patch("enrich.discover.httpx.get")
    def test_cache_and_outage(self, get):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            get.return_value.json.return_value = [ROW]
            get.return_value.content = b'[{"name":"Acme"}]'
            self.assertEqual(directory(folder)[0]["name"], "Acme")
            directory(folder)
            get.assert_called_once()
            os.utime(folder / "yc.json", (0, 0))
            get.side_effect = httpx.ReadTimeout("offline")
            self.assertEqual(directory(folder)[0]["name"], "Acme")
            with self.assertRaises(SearchError):
                directory(folder / "empty")

    @patch("enrich.discover.os.getenv", return_value="test-only")
    @patch("enrich.discover.httpx.post")
    def test_opt_in_web_search_and_redacted_error(self, post, getenv):
        request = Queries(search="legal software", related="law firm automation")
        post.return_value.json.return_value = {
            "results": [
                {
                    "url": "https://www.acme.com/page?tracking=1",
                    "content": "Legal software",
                },
                {"url": "https://acme.com/about", "content": "Other page"},
                {"url": "https://localhost/", "content": "Private"},
            ]
        }
        leads = web_candidates(request)
        self.assertIn(request.related, post.call_args.kwargs["json"]["query"])
        self.assertEqual([r.url for r in leads], ["https://www.acme.com/page"])
        self.assertNotIn("test-only", str(post.call_args.kwargs["json"]))
        post.side_effect = httpx.ConnectError("test-only")
        with self.assertRaises(SearchError) as caught:
            web_candidates(request)
        self.assertNotIn("test-only", str(caught.exception))


class SearchApiTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.enterContext(
            patch(
                "enrich.web.plan",
                side_effect=lambda req, *_: Queries(
                    search=req.query, related=req.query
                ),
            )
        )
        self.folder = Path(temp.name)
        self.model = self.folder / "local.gguf"
        self.model.touch()
        self.client = self.enterContext(TestClient(create_app(self.folder, self.model)))

    def post(self, **fields):
        return self.client.post(
            "/api/searches", json={"query": "voice agents", **fields}, headers=CLIENT
        )

    def finish(self, key):
        for _ in range(100):
            data = self.client.get(f"/api/searches/{key}").json()
            if data["status"] != "running":
                return data
            time.sleep(0.01)
        self.fail("Search did not finish")

    @patch.dict(os.environ, {"TAVILY_API_KEY": ""})
    def test_invalid_and_unavailable(self):
        self.assertEqual(
            self.client.post("/api/searches", json={"query": "voice"}).status_code, 403
        )
        self.assertEqual(self.post(query=" ").status_code, 422)
        self.assertEqual(self.post(limit=11).status_code, 422)
        self.assertEqual(self.post(source="web", hiring=True).status_code, 422)
        self.assertEqual(self.post(source="web").status_code, 503)
        self.model.unlink()
        self.assertEqual(self.post().status_code, 503)

    @patch("enrich.web.directory", return_value=[ROW])
    def test_search_locks_model_and_stores_latest_result(self, source):
        started, release = Event(), Event()

        def choose(request, leads, model, usage, queries):
            started.set()
            release.wait(4)
            return leads

        with patch("enrich.web.rank", side_effect=choose):
            task = self.post()
            self.assertEqual(task.status_code, 202)
            try:
                self.assertTrue(started.wait(2))
                self.assertEqual(self.post().status_code, 409)
                self.assertEqual(
                    self.client.post(
                        "/api/runs", headers=CLIENT, json={"domains": ["acme.com"]}
                    ).status_code,
                    409,
                )
            finally:
                release.set()
            key = task.json()["id"]
            result = self.finish(key)
        self.assertEqual(result["matches"][0]["domain"], "acme.com")
        self.assertEqual(self.client.get("/api/runs").json()["search_id"], key)

    @patch("enrich.web.directory", return_value=[ROW])
    def test_model_failure_releases_worker(self, source):
        with patch("enrich.web.rank", side_effect=ValueError("sensitive")):
            result = self.finish(self.post().json()["id"])
        self.assertEqual(result["status"], "failed")
        self.assertNotIn("sensitive", str(result))
        next_result = self.finish(self.post(query="agriculture").json()["id"])
        self.assertEqual(next_result["matches"], [])
        self.assertEqual(next_result["status"], "complete")
