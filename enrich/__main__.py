"""CLI and batch orchestration. Each domain has an independent failure boundary."""

import argparse
import json
import os
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path

from dotenv import load_dotenv
from pydantic import ValidationError

from .audit import reconcile
from .crawl import Crawl, Page, bounded_crawl, internal, normalize
from .extract import extract, verify
from .recover import recover
from .schema import Result, Usage


def get_site(domain: str, limit: int, snapshots: Path | None) -> Crawl:
    if snapshots is None:
        return bounded_crawl(domain, limit)
    snapshots.mkdir(exist_ok=True, parents=True)
    path = snapshots / f"{domain}.json"
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8"))
        pages = [Page(**d) for d in data["pages"][:limit] if internal(d["url"], domain)]
        print(f"  replay {len(pages)} rendered pages from {path}", flush=True)
        return Crawl(pages, data["warnings"])
    site = bounded_crawl(domain, limit)
    if site.pages:
        path.write_text(json.dumps(asdict(site), ensure_ascii=False), encoding="utf-8")
    return site


def run(
    domains: list[str],
    output: Path,
    model: Path,
    limit: int = 7,
    snapshots: Path | None = None,
    progress: Callable[[str], None] | None = None,
) -> list[Result]:
    results = []
    output.parent.mkdir(parents=True, exist_ok=True)
    for raw in domains:
        result = Result(domain=raw, usage=Usage(model=model.name))
        print(f"\n[{len(results) + 1}/{len(domains)}] {raw}", flush=True)
        stage = "domain"
        try:
            result.domain = normalize(raw)
            stage = "crawl"
            if progress:
                progress("Crawling pages")
            site = get_site(result.domain, limit, snapshots)
            result.warnings.extend(site.warnings)
            if site.pages:
                result.sources = [p.url for p in site.pages]
                for page in site.pages:
                    for email in page.emails:
                        result.contact_sources.setdefault(email, page.url)
                result.contact_points = sorted(result.contact_sources)
                result.status = "partial"
                stage = "extraction"
                if progress:
                    progress("Extracting profile")
                print(f"  extract from {len(site.pages)} pages", flush=True)
                try:
                    data = extract(result.domain, site.pages, model, result.usage)
                    verify(result, data, site.pages)
                except ValidationError:
                    result.warnings.append("extraction failed (ValidationError)")
                    stage = "product-only recovery"
                    if progress:
                        progress("Retrying extraction")
                    recover(result, site.pages, model)
                reconcile(result, site.pages)
            else:
                result.warnings.append("No usable pages")
        except Exception as exc:
            result.warnings.append(f"{stage} failed ({type(exc).__name__})")
        results.append(result)
        tmp = output.with_suffix(output.suffix + ".part")
        tmp.write_text(
            json.dumps([r.model_dump() for r in results], indent=2, ensure_ascii=False)
            + "\n",
            encoding="utf-8",
        )
        tmp.replace(output)
        u = result.usage
        print(
            f"  {result.status} | {len(result.contact_points)} emails | {len(result.leadership)} leaders"
            f" | {u.input_tokens} in / {u.output_tokens} out | API ${u.estimated_api_cost_usd:.2f}",
            flush=True,
        )
        for warning in result.warnings:
            print("  warning:", warning, flush=True)
    print(f"\nSaved {len(results)} records to {output}")
    return results


def main() -> None:
    load_dotenv(Path.cwd() / ".env")
    parser = argparse.ArgumentParser(
        description="Enrich a list of public company domains"
    )
    parser.add_argument("domains", nargs="+", help="Bare company domains")
    parser.add_argument("--output", type=Path, default=Path("output.json"))
    parser.add_argument("--max-pages", type=int, choices=range(1, 16), default=7)
    parser.add_argument(
        "--model",
        type=Path,
        default=Path(os.getenv("MODEL_PATH", "models/qwen2.5-3b-instruct-q4_k_m.gguf")),
    )
    parser.add_argument(
        "--snapshots", type=Path, help="Save or reuse rendered text in this directory"
    )
    args = parser.parse_args()
    if not args.model.is_file():
        parser.error("Missing GGUF model. See README or set MODEL_PATH.")
    results = run(args.domains, args.output, args.model, args.max_pages, args.snapshots)
    if any(r.company_overview is None for r in results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
