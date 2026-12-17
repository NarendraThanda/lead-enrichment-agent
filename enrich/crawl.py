"""Bounded, best-first discovery on public company sites."""

import os
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import unquote, urlsplit
from urllib.robotparser import RobotFileParser

import httpx
from playwright.sync_api import BrowserContext, Route, TimeoutError, sync_playwright

DOM = Path(__file__).with_name("dom.js").read_text(encoding="utf-8")
HOST = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
DENIED = re.compile(
    r"just a moment|verify (?:that )?you are human|access denied|checking your browser|captcha challenge",
    re.IGNORECASE,
)
RANK = [
    r"/(?:about(?:-us|-[\w-]+)?|team|leadership|founders|our-team)$",
    r"^/company$",
    r"/contact(?:-us)?$",
    r"/(?:[\w-]*series-[a-h]|manifesto)$",
    r"/blog/authors?/[\w-]+$",
    r"/support$",
    r"/(?:blog|press|press-media)$",
    r"/pricing$",
    r"/careers$",
    r"/(?:contact-sales|contact/sales|privacy)$",
]


@dataclass
class Page:
    url: str
    text: str
    emails: list[str]
    profiles: dict[str, str]


@dataclass
class Crawl:
    pages: list[Page] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def normalize(domain: str) -> str:
    host = domain.strip().lower().removeprefix("www.")
    if not HOST.fullmatch(host) or host.endswith((".local", ".localhost", ".internal")):
        raise ValueError("Expected a public domain name")
    return host


def internal(url: str, domain: str) -> str | None:
    try:
        u = urlsplit(url)
        host = u.hostname or ""
        if u.scheme != "https" or u.netloc != host or not HOST.fullmatch(host):
            return None
        if host != domain and not host.endswith("." + domain):
            return None
        return f"https://{host}{u.path or '/'}"
    except ValueError:
        return None


def priority(url: str) -> int | None:
    path = urlsplit(url).path.lower().rstrip("/")
    if re.match(r"^/[a-z]{2}(?:-[a-z]{2})?/", path):
        return None
    return next((i for i, rule in enumerate(RANK) if re.search(rule, path)), None)


def clean(url: str, raw: dict, domain: str) -> Page:
    lines = (re.sub(r"\s+", " ", line).strip() for line in raw["body"].splitlines())
    body = " ".join(
        dict.fromkeys(
            line for line in lines if line and not line.startswith("Skip to ")
        )
    )
    if DENIED.search(raw["title"] + " " + body[:220]):
        raise Blocked("verification or access wall")
    if len(body) < 30:
        raise ValueError("insufficient rendered text")
    emails = {unquote(e).lower() for e in raw["emails"]}
    emails = sorted(
        e
        for e in emails
        if re.fullmatch(r"[\w.+-]+@(?:[\w-]+\.)*" + re.escape(domain), e)
        and not e.startswith(("noreply@", "no-reply@", "example@", "you@"))
    )
    return Page(
        url, " ".join((raw["title"], raw["description"], body)), emails, raw["profiles"]
    )


class Blocked(Exception):
    """Stop this site's crawl when the server asks us to back off."""


def guard(route: Route, domain: str) -> None:
    req = route.request
    if (
        req.resource_type in {"image", "font", "media"}
        or req.method
        not in {
            "GET",
            "HEAD",
        }
        or req.is_navigation_request()
        and not internal(req.url, domain)
    ):
        route.abort()
    else:
        route.continue_()


def read_page(ctx: BrowserContext, url: str, domain: str) -> tuple[Page, list[str]]:
    page = ctx.new_page()
    try:
        response = page.goto(url, wait_until="commit", timeout=18000)
        if response is None or not internal(page.url, domain):
            raise ValueError("unsupported redirect")
        if response.status in (401, 403, 429) or "retry-after" in response.headers:
            raise Blocked(f"HTTP {response.status}, stopping this domain")
        if response.status >= 400:
            raise ValueError(f"HTTP {response.status}")
        page.wait_for_function(
            "document.readyState !== 'loading' && document.body?.innerText.trim().length > 30",
            timeout=12000,
        )
        page.wait_for_timeout(
            1250
        )  # Allow hydration without waiting for ongoing analytics.
        raw = page.evaluate(DOM)
        return clean(page.url, raw, domain), raw["urls"]
    finally:
        page.close()


def allowed(url: str, cache: dict[str, RobotFileParser]) -> bool:
    origin = "https://" + urlsplit(url).netloc
    if origin not in cache:
        rules = RobotFileParser()
        response = httpx.get(origin + "/robots.txt", follow_redirects=True, timeout=7)
        if response.status_code in (401, 403, 429):
            raise Blocked(f"robots.txt HTTP {response.status_code}")
        if response.status_code >= 500:
            raise ValueError("robots.txt unavailable")
        rules.parse(response.text.splitlines() if response.is_success else [])
        cache[origin] = rules
    return cache[origin].can_fetch("*", url)


def crawl(
    domain: str, limit: int = 7, on_page: Callable[[Page], None] | None = None
) -> Crawl:
    result = Crawl()
    pending = {f"https://{domain}/": -1}
    seen: set[str] = set()
    robots: dict[str, RobotFileParser] = {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None)
        ctx = browser.new_context(service_workers="block")
        ctx.route("**/*", lambda route: guard(route, domain))
        for _ in range(limit):
            if not pending:
                break
            url = min(pending, key=pending.get)
            del pending[url]
            seen.add(url.rstrip("/"))
            print("  visit", url, flush=True)
            try:
                if not allowed(url, robots):
                    result.warnings.append(f"{url} skipped by robots.txt")
                    continue
                try:
                    page, links = read_page(ctx, url, domain)
                except TimeoutError:
                    time.sleep(1)
                    page, links = read_page(ctx, url, domain)
                seen.add(page.url.rstrip("/"))
                result.pages.append(page)
                if on_page:
                    on_page(page)
                for link in links:
                    candidate = internal(link, domain)
                    if candidate and candidate.rstrip("/") not in seen:
                        rank = priority(candidate)
                        if rank is not None:
                            pending[candidate] = rank
                pending = {
                    k: v for k, v in pending.items() if k.rstrip("/") not in seen
                }
            except Blocked as exc:
                result.warnings.append(f"{url} {exc}")
                break
            except Exception as exc:
                reason = str(exc) if isinstance(exc, ValueError) else type(exc).__name__
                result.warnings.append(f"{url} {reason}")
        browser.close()
    return result


def _worker(domain: str, limit: int, sender) -> None:
    try:
        result = crawl(domain, limit, on_page=sender.send)
        sender.send(result.warnings)
    finally:
        sender.close()


def bounded_crawl(domain: str, limit: int, seconds: float = 110) -> Crawl:
    """Kill a wedged browser driver without discarding already received pages."""
    import multiprocessing as mp

    ctx = mp.get_context("spawn")
    reader, writer = ctx.Pipe(duplex=False)
    worker = ctx.Process(target=_worker, args=(domain, limit, writer))
    result = Crawl()
    worker.start()
    writer.close()
    deadline = time.monotonic() + seconds
    try:
        while reader.poll(max(0, deadline - time.monotonic())):
            item = reader.recv()
            if isinstance(item, Page):
                result.pages.append(item)
            else:
                result.warnings.extend(item)
                break
        else:
            result.warnings.append("Domain crawl deadline reached")
    except EOFError:
        result.warnings.append("Browser worker ended early")
    finally:
        reader.close()
        worker.join(timeout=1)
        if worker.is_alive():
            worker.kill()
            worker.join()
    return result
