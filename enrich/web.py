"""Local single-user dashboard. Run with one Uvicorn worker."""

import os
import socket
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from ipaddress import ip_address
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from typing import Literal
from uuid import UUID, uuid4

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import Field, TypeAdapter, field_validator

from .__main__ import run
from .crawl import normalize
from .discover import (
    Lead,
    Queries,
    Search,
    SearchError,
    directory,
    plan,
    rank,
    shortlist,
    web_candidates,
)
from .schema import Result, Strict, Usage

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "ui" / "public"


class Batch(Strict):
    domains: list[str] = Field(min_length=1, max_length=10)
    max_pages: int = Field(7, ge=1, le=15)

    @field_validator("domains")
    @classmethod
    def unique_domains(cls, values: list[str]) -> list[str]:
        domains = [normalize(value) for value in values]
        if any(len(host) > 253 for host in domains):
            raise ValueError("Domain name too long")
        return list(dict.fromkeys(domains))


class Job(Batch):
    id: str = Field(default_factory=lambda: str(uuid4()))
    created: datetime = Field(default_factory=lambda: datetime.now(UTC))
    status: Literal["running", "stopping", "stopped", "complete", "interrupted"] = (
        "running"
    )
    stage: str = "Starting"
    results: list[Result] = Field(default_factory=list)


class Discovery(Strict):
    id: str = Field(default_factory=lambda: str(uuid4()))
    request: Search
    status: Literal["running", "complete", "failed"] = "running"
    stage: str = "Qwen is planning the search"
    queries: Queries | None = None
    matches: list[Lead] = Field(default_factory=list)
    reviewed: int = 0
    usage: Usage


def public_domain(domain: str) -> bool:
    # Resolve before handing a web-submitted host to the browser. Run the
    # dashboard only on a trusted network; this is not an egress firewall.
    try:
        records = socket.getaddrinfo(domain, 443, type=socket.SOCK_STREAM)
        return bool(records) and all(ip_address(r[4][0]).is_global for r in records)
    except (OSError, UnicodeError, ValueError):
        return False


class Runs:
    def __init__(self, folder: Path, model: Path):
        self.folder = folder
        self.model = model
        self.lock = Lock()
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.current: Job | None = None
        self.discovery: Discovery | None = None

    def ensure_available(self) -> None:
        if not self.model.is_file():
            raise HTTPException(
                503, "Model missing. Run python download_model.py on the server first."
            )
        if self.current or (self.discovery and self.discovery.status == "running"):
            raise HTTPException(409, "A search or enrichment is already in progress.")

    def find(self, request: Search) -> Discovery:
        with self.lock:
            self.ensure_available()
            if request.source == "web":
                if request.location or request.hiring:
                    raise HTTPException(
                        422, "Location and hiring filters require directory search."
                    )
                if not os.getenv("TAVILY_API_KEY"):
                    raise HTTPException(
                        503, "Set TAVILY_API_KEY on the server to enable web search."
                    )
            task = Discovery(request=request, usage=Usage(model=self.model.name))
            self.discovery = task
            self.pool.submit(self.search, task)
            return task.model_copy(deep=True)

    def search(self, task: Discovery) -> None:
        usage = task.usage.model_copy()
        try:
            request = task.request
            queries = plan(request, self.model, usage)
            with self.lock:
                task.queries = queries
                task.stage = "Searching for companies"
            if request.source == "web":
                candidates = web_candidates(queries)
            else:
                candidates = shortlist(
                    directory(self.folder / "cache"), request, queries
                )
            with self.lock:
                task.stage = "Ranking companies with the local model"
                task.reviewed = len(candidates)
            matches = rank(request, candidates, self.model, usage, queries)
        except Exception as exc:  # noqa: BLE001 - always release the model after failed searches
            with self.lock:
                task.stage = (
                    str(exc)
                    if isinstance(exc, SearchError)
                    else "Could not finish the search. Retry with a shorter description."
                )
                task.usage = usage
                task.status = "failed"
            return
        with self.lock:
            task.usage = usage
            task.matches = matches
            task.stage = ""
            task.status = "complete"

    def save(self, job: Job) -> None:
        target = self.folder / f"{job.id}.json"
        part = target.with_suffix(".part")
        part.write_text(job.model_dump_json(), encoding="utf-8")
        part.replace(target)

    def get(self, key: UUID) -> Job:
        with self.lock:
            if self.current and self.current.id == str(key):
                return self.current.model_copy(deep=True)
        path = self.folder / f"{key}.json"
        if not path.is_file():
            raise HTTPException(404, "Run not found.")
        job = Job.model_validate_json(path.read_bytes())
        if job.status in ("running", "stopping"):
            job.status = "interrupted"
            job.stage = "Server restarted"
        return job

    def start(self, batch: Batch) -> Job:
        with self.lock:
            self.ensure_available()
            self.folder.mkdir(parents=True, exist_ok=True)
            job = Job(**batch.model_dump())
            self.save(job)
            self.current = job
            self.pool.submit(self.process, job)
            return job.model_copy(deep=True)

    def stop(self, key: UUID) -> Job:
        with self.lock:
            if not self.current or self.current.id != str(key):
                raise HTTPException(409, "This run is no longer active.")
            self.current.status = "stopping"
            return self.current.model_copy(deep=True)

    def process(self, job: Job) -> None:
        def progress(stage: str) -> None:
            with self.lock:
                job.stage = stage

        try:
            with TemporaryDirectory(dir=self.folder) as scratch:
                for host in job.domains:
                    with self.lock:
                        if job.status == "stopping":
                            break
                        job.stage = "Checking domain"
                    if public_domain(host):
                        [result] = run(
                            [host],
                            Path(scratch) / "result.json",
                            self.model,
                            job.max_pages,
                            progress=progress,
                        )
                    else:
                        result = Result(
                            domain=host,
                            usage={"model": self.model.name},
                            warnings=[
                                "Domain is unreachable or does not resolve to public addresses."
                            ],
                        )
                    with self.lock:
                        job.results.append(result)
                        self.save(job)
            job_status = (
                "complete" if len(job.results) == len(job.domains) else "stopped"
            )
        except Exception as exc:  # noqa: BLE001 - always clear the active worker on failure
            print(f"Batch {job.id} interrupted ({type(exc).__name__})", flush=True)
            job_status = "interrupted"
        with self.lock:
            self.current = None
            job.status = job_status
            job.stage = ""
            self.save(job)


def create_app(folder: Path | None = None, model: Path | None = None) -> FastAPI:
    load_dotenv(ROOT / ".env")
    model = model or ROOT / os.getenv(
        "MODEL_PATH", "models/qwen2.5-3b-instruct-q4_k_m.gguf"
    )
    runs = Runs(folder or ROOT / "runs" / "web", model)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        yield
        with runs.lock:
            if runs.current:
                runs.current.status = "stopping"
        runs.pool.shutdown(wait=True)

    app = FastAPI(title="Relay · Lead enrichment", lifespan=lifespan)

    def require_dashboard(
        request: Request,
        x_relay_client: str | None = Header(
            None,
            description="Set this header to dashboard for local writes.",
            examples=["dashboard"],
        ),
    ) -> None:
        site = request.headers.get("sec-fetch-site", "same-origin")
        if site not in ("same-origin", "none") or x_relay_client != "dashboard":
            raise HTTPException(403, "Use the same-origin dashboard.")

    @app.middleware("http")
    async def headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        if request.url.path == "/":
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'"
            )
        return response

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(STATIC / "index.html")

    @app.get("/api/sample")
    def sample() -> list[Result]:
        path = ROOT / "output.json"
        if not path.is_file():
            return []
        try:
            return TypeAdapter(list[Result]).validate_json(path.read_bytes())
        except ValueError:
            raise HTTPException(422, "The sample file is invalid.") from None

    @app.get("/api/runs")
    def history():
        paths = sorted(
            runs.folder.glob("*.json"),
            key=lambda path: path.stat().st_mtime,
            reverse=True,
        )
        items = []
        for path in paths[:50]:
            try:
                job = runs.get(UUID(path.stem))
            except ValueError:
                continue
            items.append(
                {**job.model_dump(exclude={"results"}), "count": len(job.results)}
            )
        with runs.lock:
            return {
                "runs": items,
                "model_ready": model.is_file(),
                "model": model.name,
                "web_search": bool(os.getenv("TAVILY_API_KEY")),
                "search_id": runs.discovery.id if runs.discovery else None,
            }

    @app.post(
        "/api/searches", status_code=202, dependencies=[Depends(require_dashboard)]
    )
    def find(request: Search) -> Discovery:
        return runs.find(request)

    @app.get("/api/searches/{key}")
    def matches(key: UUID) -> Discovery:
        with runs.lock:
            task = runs.discovery
            if task is None or task.id != str(key):
                raise HTTPException(404, "Search expired. Run the search again.")
            return task.model_copy(deep=True)

    @app.post("/api/runs", status_code=202, dependencies=[Depends(require_dashboard)])
    def start(batch: Batch) -> Job:
        return runs.start(batch)

    @app.get("/api/runs/{key}")
    def read(key: UUID) -> Job:
        return runs.get(key)

    @app.post("/api/runs/{key}/stop", dependencies=[Depends(require_dashboard)])
    def stop(key: UUID) -> Job:
        return runs.stop(key)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app


app = create_app()
