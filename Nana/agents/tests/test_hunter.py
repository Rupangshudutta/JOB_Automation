"""Hunter.io lookups against a stand-in server: only published addresses, best hiring contact first, and no key in errors."""
from __future__ import annotations

import httpx
import pytest

from nana_agents.outreach.hunter import HunterError, find_hr_contact


def person(email: str, position: str = "Recruiter", confidence: int = 90, **more):
    return {"value": email, "first_name": "Priya", "last_name": "Sen", "position": position, "confidence": confidence, "provenance": "found",
            "sources": [{"uri": "https://acme.com/careers"}], "verification": {"status": "valid"}, **more}


def ask(emails: list[dict] | None = None, status: int = 200):
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, json={"data": {"emails": emails or []}})

    contact = find_hr_contact("made-up-key", "Acme Pvt Ltd", client=httpx.Client(transport=httpx.MockTransport(handler)))
    return contact, seen


def test_the_best_hiring_contact_is_chosen_with_its_source():
    contact, [request] = ask([person("payroll@acme.com", "Payroll", 99), person("priya@acme.com", "Talent Acquisition Lead", 80), person("x@other.io", confidence=99)])
    assert contact.email == "priya@acme.com" and contact.name == "Priya Sen" and contact.domain_verified
    assert "Talent Acquisition Lead" in contact.sentence and "https://acme.com/careers" in contact.sentence
    assert request.headers["X-API-KEY"] == "made-up-key" and "made-up-key" not in str(request.url)
    assert dict(request.url.params) == {"company": "Acme Pvt Ltd", "department": "hr", "limit": "10"}  # nothing about the person


def test_guessed_invalid_and_non_hiring_addresses_are_never_used():
    contact, _ = ask([person("guess@acme.com", provenance="inferred"), person("old@acme.com", verification={"status": "invalid"}),
                      person("privacy@acme.com"), person("not an address")])
    assert contact is None


@pytest.mark.parametrize(("status", "says"), [(401, "refused the key"), (429, "no searches left"), (500, "error 500")])
def test_problems_are_said_in_plain_words(status, says):
    with pytest.raises(HunterError, match=says) as raised:
        ask(status=status)
    assert "made-up-key" not in str(raised.value)
