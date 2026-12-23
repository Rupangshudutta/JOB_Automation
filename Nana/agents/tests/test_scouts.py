"""Adapters against real responses recorded on 2026-11-06 (trimmed)."""
from __future__ import annotations

from datetime import timezone

import httpx
import pytest

from conftest import fixture_json, fixture_text
from nana_agents.errors import SourceBlocked, SourceError, SourceGone
from nana_agents.scouts import ats, feeds
from nana_agents.scouts.base import PoliteClient


def test_himalayas_feed_maps_fields_and_keeps_utc_dates():
    result = feeds.parse_himalayas(fixture_json("himalayas_feed.json")["jobs"])
    assert len(result.postings) == 3 and result.skipped == 0
    first = result.postings[0]
    assert first.url.startswith("https://himalayas.app/companies/")
    assert "utm_source" not in first.url  # we use the canonical guid, not the tracking link
    assert first.posted_at is not None and first.posted_at.tzinfo == timezone.utc
    assert first.remote_type == "remote"


def test_himalayas_empty_restrictions_stay_unknown_not_worldwide():
    postings = feeds.parse_himalayas(fixture_json("himalayas_search.json")["jobs"]).postings
    by_title = {p.title: p for p in postings}
    no_restriction = by_title["Web Developer: WordPress & HubSpot (U.S. Based, Remote Contractor)"]
    assert no_restriction.location is None and no_restriction.location_restrictions == ()
    assert by_title["Team Lead - Salesforce"].location_restrictions == ("India",)


def test_himalayas_skips_items_missing_required_fields():
    result = feeds.parse_himalayas([{"title": "", "companyName": "X", "guid": "https://x"}, {"title": "Dev", "companyName": "Y"}])
    assert result.postings == [] and result.skipped == 2


def test_remoteok_ignores_legal_notice_and_keeps_empty_location_unknown():
    result = feeds.parse_remoteok(fixture_json("remoteok.json"))
    assert len(result.postings) == 3
    assert all(p.source == "remoteok" for p in result.postings)
    assert any(p.location is None for p in result.postings)


def test_wwr_splits_company_from_title_and_reads_region():
    result = feeds.parse_wwr(fixture_text("wwr.rss"))
    assert len(result.postings) == 3
    first = result.postings[0]
    assert first.company_name == "Mixpanel" and first.title == "Customer Value Architect III"
    assert first.location_restrictions == ("Anywhere in the World",)
    assert first.posted_at is not None and first.posted_at.utcoffset().total_seconds() == 0
    assert ("USA Only",) in [p.location_restrictions for p in result.postings]


def test_wwr_rejects_broken_xml():
    with pytest.raises(SourceError):
        feeds.parse_wwr("<rss><channel><item>")


def test_remotive_splits_location_list():
    postings = feeds.parse_remotive(fixture_json("remotive.json")).postings
    assert ("USA",) in [p.location_restrictions for p in postings]
    assert all(p.posted_at is not None for p in postings)


def test_greenhouse_unescapes_html_and_uses_first_published():
    postings = ats.parse_greenhouse(fixture_json("greenhouse.json"), "Vercel").postings
    first = postings[0]
    assert first.description_html and first.description_html.lstrip().startswith("<")
    assert first.posted_at is not None and first.posted_at.year == 2026
    assert first.remote_type == "remote" and first.location == "Remote - Germany"
    assert postings[1].remote_type == "hybrid"


def test_lever_combines_description_lists_and_workplace_type():
    postings = ats.parse_lever(fixture_json("lever.json"), "Palantir").postings
    assert len(postings) == 2
    assert postings[0].remote_type in {"remote", "hybrid", "onsite"}
    assert "<h3>" in (postings[0].description_html or "")
    assert postings[0].posted_at is not None


def test_ashby_joins_secondary_locations():
    postings = ats.parse_ashby(fixture_json("ashby.json"), "Ashby").postings
    assert postings[0].remote_type == "remote"
    assert "Spain" in (postings[0].location or "")


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://job-boards.greenhouse.io/vercel", ("greenhouse", "vercel")),
        ("boards.greenhouse.io/embed/job_board?for=acme", ("greenhouse", "acme")),
        ("https://jobs.lever.co/palantir/6ed76ce8", ("lever", "palantir")),
        ("https://jobs.ashbyhq.com/ashby", ("ashby", "ashby")),
    ],
)
def test_detect_ats(url, expected):
    assert ats.detect_ats(url) == expected


def test_detect_ats_rejects_unknown_sites():
    with pytest.raises(ValueError):
        ats.detect_ats("https://careers.example.com/jobs")


def _client(handler) -> PoliteClient:
    return PoliteClient("Nana-test", min_interval_s=0, transport=httpx.MockTransport(handler), sleep=lambda _s: None)


def test_client_reports_403_as_blocked_not_as_empty():
    with _client(lambda request: httpx.Response(403)) as client, pytest.raises(SourceBlocked):
        client.get_json("https://example.com/api")


def test_client_reports_404_as_gone():
    with _client(lambda request: httpx.Response(404)) as client, pytest.raises(SourceGone):
        client.get_json("https://example.com/api")


def test_client_retries_5xx_then_succeeds():
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        return httpx.Response(503) if calls["n"] < 3 else httpx.Response(200, json={"ok": True})

    with _client(handler) as client:
        assert client.get_json("https://example.com/api") == {"ok": True}
    assert calls["n"] == 3


def test_client_sends_honest_user_agent():
    seen = {}

    def handler(request):
        seen["ua"] = request.headers["User-Agent"]
        return httpx.Response(200, json=[])

    with _client(handler) as client:
        client.get_json("https://example.com/api")
    assert seen["ua"] == "Nana-test"
