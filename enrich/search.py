"""Optional follow-up search. Keep unconfirmed links out of verified leadership."""

import argparse
import json
import os
import re
from pathlib import Path

import httpx
from dotenv import load_dotenv

from .schema import Result

PROFILE = re.compile(r"https://(?:[a-z]{2,3}\.)?linkedin\.com/in/[\w%-]+/?$")


def candidate_urls(results: list[dict], name: str, domain: str) -> list[str]:
    company = domain.split(".")[0]
    matches = set()
    for item in results:
        url = item.get("url", "").split("?")[0].split("#")[0]
        text = f"{item.get('title', '')} {item.get('content', '')}".casefold()
        if (
            PROFILE.fullmatch(url)
            and name.casefold() in text
            and re.search(r"\b" + re.escape(company.casefold()) + r"\b", text)
        ):
            matches.add(url.rstrip("/"))
    return sorted(matches)


def find_profiles(records: list[Result], client: httpx.Client) -> list[dict]:
    reviews = []
    for record in records:
        for member in record.leadership:
            if member.linkedin_url or "founder" not in member.role.casefold():
                continue
            row = {"name": member.name, "domain": record.domain, "candidates": []}
            reviews.append(row)
            try:
                response = client.post(
                    "https://api.tavily.com/search",
                    json={
                        "query": f'"{member.name}" "{record.domain.split(".")[0]}" founder site:linkedin.com/in/',
                        "search_depth": "basic",
                        "max_results": 5,
                        "include_domains": ["linkedin.com"],
                    },
                )
                response.raise_for_status()
                row["candidates"] = candidate_urls(
                    response.json()["results"], member.name, record.domain
                )
            except httpx.HTTPStatusError as exc:
                code = exc.response.status_code
                row["error"] = f"HTTP {code}"
                if code in (401, 403, 429):
                    return reviews
            except (
                httpx.RequestError,
                ValueError,
                KeyError,
                TypeError,
                AttributeError,
            ) as exc:
                row["error"] = type(exc).__name__
    return reviews


def main() -> None:
    load_dotenv(Path.cwd() / ".env")
    parser = argparse.ArgumentParser(
        description="Search for missing founder LinkedIn URLs via Tavily"
    )
    parser.add_argument("input", type=Path)
    args = parser.parse_args()
    key = os.getenv("TAVILY_API_KEY")
    if not key:
        parser.error("Set TAVILY_API_KEY in .env before using external search.")
    records = [
        Result.model_validate(item)
        for item in json.loads(args.input.read_text(encoding="utf-8"))
    ]
    with httpx.Client(headers={"Authorization": f"Bearer {key}"}, timeout=15) as client:
        print(json.dumps(find_profiles(records, client), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
