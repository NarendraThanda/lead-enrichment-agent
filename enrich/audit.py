"""Reconcile explicit founder badges on first-party press and team pages."""

import argparse
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv

from .crawl import Page, internal, normalize
from .recover import recover
from .schema import Result, VerifiedMember

# Only accept the narrow, explicit pattern "Full Name Job Title/Co-Founder".
# Broad prose like "worked with a founder" is deliberately excluded.
BADGE = re.compile(
    r"\b(?P<name>[A-Z][a-zA-Z'’-]+ [A-Z][a-zA-Z'’-]+) "
    r"(?P<role>(?:C[A-Z]{1,3}O|[A-Z][a-z]+(?: [A-Z][a-z]+){0,2})"
    r"\s*/\s*(?:Co-?Founder|Founder))\b"
)


BYLINE = re.compile(
    r"\b(?P<name>[A-Z][a-zA-Z'’-]+ [A-Z][a-zA-Z'’-]+) "
    r"(?P<role>C[A-Z]{1,3}O and Co-?Founder)\b"
)


def reconcile(result: Result, pages: list[Page]) -> int:
    changes = 0
    for page in pages:
        if "/blog/" in page.url:
            matches = BYLINE.finditer(page.text[:350])
        elif re.search(
            r"/(?:press(?:-media)?|team|leadership|founders)/?$",
            urlsplit(page.url).path,
        ):
            matches = BADGE.finditer(page.text)
        else:
            continue
        for match in matches:
            name, role = match["name"], match["role"]
            member = next(
                (m for m in result.leadership if m.name.casefold() == name.casefold()),
                None,
            )
            if member is None:
                result.leadership.append(
                    VerifiedMember(
                        name=name, role=role, linkedin_url=None, source_url=page.url
                    )
                )
                changes += 1
            elif member.role != role and "founder" in member.role.casefold():
                member.role = role
                member.source_url = page.url
                changes += 1
    # Full profile coverage is required for the final 0.10.
    if any(m.linkedin_url is None for m in result.leadership):
        result.confidence = min(result.confidence, 0.90)
    if (
        result.company_overview
        and result.contact_points
        and result.leadership
        and not result.warnings
    ):
        result.status = "ok"
    return changes


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Recheck explicit titles and optionally retry missing profiles"
    )
    parser.add_argument("input", type=Path)
    parser.add_argument("--snapshots", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("audited.json"))
    parser.add_argument(
        "--retry",
        action="store_true",
        help="Retry missing descriptions using product snippets",
    )
    args = parser.parse_args()
    load_dotenv(Path.cwd() / ".env")
    records = [
        Result.model_validate(row)
        for row in json.loads(args.input.read_text(encoding="utf-8"))
    ]
    for result in records:
        if not result.sources:
            continue
        path = args.snapshots / f"{normalize(result.domain)}.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        pages = [
            Page(**p)
            for p in data["pages"]
            if p["url"] in result.sources and internal(p["url"], result.domain)
        ]
        if args.retry and not result.company_overview:
            model = Path(os.getenv("MODEL_PATH", "models/" + result.usage.model))
            try:
                recover(result, pages, model)
            except (ValueError, RuntimeError, OSError, KeyError) as exc:
                result.warnings.append(f"Recovery failed ({type(exc).__name__})")
        count = reconcile(result, pages)
        print(
            f"{result.domain} | {count} title updates | {len(result.leadership)} leaders"
        )
    args.output.parent.mkdir(exist_ok=True, parents=True)
    tmp = args.output.with_suffix(args.output.suffix + ".part")
    tmp.write_text(
        json.dumps([r.model_dump() for r in records], indent=2, ensure_ascii=False)
        + "\n",
        encoding="utf-8",
    )
    tmp.replace(args.output)


if __name__ == "__main__":
    main()
