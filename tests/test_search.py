import unittest

import httpx

from enrich.schema import Result, Usage, VerifiedMember
from enrich.search import find_profiles


class SearchTests(unittest.TestCase):
    def test_only_search_missing_profiles_and_reject_unrelated_results(self):
        def provider(request):
            self.assertIn("Lea Smith", request.content.decode())
            return httpx.Response(
                200,
                json={
                    "results": [
                        dict(
                            url="https://linkedin.com/in/lea?tracking=1",
                            title="Lea Smith at Acme",
                        ),
                        dict(
                            url="https://linkedin.com/in/someone",
                            title="Lea Smith at Other",
                        ),
                        dict(url="https://evil.com/in/lea", title="Lea Smith at Acme"),
                    ]
                },
            )

        member = VerifiedMember(
            name="Lea Smith",
            role="Co-founder",
            linkedin_url=None,
            source_url="https://acme.com/team",
        )
        record = Result(
            domain="acme.com",
            usage=Usage(model="test"),
            leadership=[
                member,
                member.model_copy(
                    update={
                        "name": "Another Founder",
                        "linkedin_url": "https://linkedin.com/in/another",
                    }
                ),
            ],
        )
        with httpx.Client(transport=httpx.MockTransport(provider)) as client:
            found = find_profiles([record], client)
        self.assertEqual(
            found,
            [
                {
                    "name": "Lea Smith",
                    "domain": "acme.com",
                    "candidates": ["https://linkedin.com/in/lea"],
                }
            ],
        )
        self.assertIsNone(record.leadership[0].linkedin_url)
