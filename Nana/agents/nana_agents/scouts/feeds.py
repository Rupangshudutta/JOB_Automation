"""Remote-job feeds: Himalayas, Remote OK, We Work Remotely, Remotive.

Each source has a pure `parse_*` function (data in, postings out, no network)
that the tests run against recorded real responses, and a `fetch_*` function
that does the HTTP calls. All four are remote-only boards, so remote_type is
'remote' because the source says so, not because Nana guesses.
"""
from __future__ import annotations

from datetime import datetime
from email.utils import parsedate_to_datetime
from typing import Any

from defusedxml import ElementTree

from nana_agents.errors import SourceError
from nana_agents.scouts.base import JobPosting, PoliteClient, ScoutResult, from_iso, from_unix

HIMALAYAS_FEED_URL = "https://himalayas.app/jobs/api"
HIMALAYAS_SEARCH_URL = "https://himalayas.app/jobs/api/search"
HIMALAYAS_PAGE_SIZE = 20
REMOTEOK_URL = "https://remoteok.com/api"
WWR_URL = "https://weworkremotely.com/categories/remote-programming-jobs.rss"
REMOTIVE_URL = "https://remotive.com/api/remote-jobs"


def _clean(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _expect(data: Any, kind: type, source: str) -> Any:
    if not isinstance(data, kind):
        raise SourceError(f"{source}: expected a JSON {kind.__name__}, got {type(data).__name__}")
    return data


# ── Himalayas ────────────────────────────────────────────────────────────────

def parse_himalayas(items: list[dict[str, Any]]) -> ScoutResult:
    result = ScoutResult(postings=[])
    for item in items:
        title, company = _clean(item.get("title")), _clean(item.get("companyName"))
        url = _clean(item.get("guid")) or _clean(item.get("applicationLink"))
        if not (title and company and url):
            result.skipped += 1
            continue
        restrictions = tuple(r.strip() for r in item.get("locationRestrictions") or [] if isinstance(r, str) and r.strip())
        result.postings.append(
            JobPosting(
                source="himalayas",
                url=url,
                title=title,
                company_name=company,
                external_id=url,
                location=", ".join(restrictions) or None,
                location_restrictions=restrictions,
                remote_type="remote",
                description_html=item.get("description") or item.get("excerpt"),
                posted_at=from_unix(item.get("pubDate")),
                raw=item,
            )
        )
    return result


def fetch_himalayas_feed(client: PoliteClient, *, high_water: datetime | None, max_pages: int) -> ScoutResult:
    """Newest jobs first. Stop paging once a page reaches jobs we already saw last run."""
    result = ScoutResult(postings=[])
    cursor: str | None = None
    for _ in range(max_pages):
        params: dict[str, Any] = {"limit": HIMALAYAS_PAGE_SIZE}
        if cursor:
            params["cursor"] = cursor
        data = _expect(client.get_json(HIMALAYAS_FEED_URL, params), dict, "himalayas")
        page = parse_himalayas(data.get("jobs") or [])
        result.pages += 1
        result.skipped += page.skipped
        result.postings.extend(page.postings)
        cursor = data.get("nextCursor")
        oldest = min((p.posted_at for p in page.postings if p.posted_at), default=None)
        if not cursor or not page.postings or (high_water and oldest and oldest <= high_water):
            break
    return result


def fetch_himalayas_search(client: PoliteClient, queries: list[str], *, pages_per_query: int = 2) -> ScoutResult:
    result = ScoutResult(postings=[])
    for query in queries:
        for page_number in range(1, pages_per_query + 1):
            data = _expect(client.get_json(HIMALAYAS_SEARCH_URL, {"q": query, "page": page_number}), dict, "himalayas")
            items = data.get("jobs") or []
            page = parse_himalayas(items)
            result.pages += 1
            result.skipped += page.skipped
            result.postings.extend(page.postings)
            if len(items) < HIMALAYAS_PAGE_SIZE:
                break
    return result


# ── Remote OK ────────────────────────────────────────────────────────────────

def parse_remoteok(data: list[Any]) -> ScoutResult:
    result = ScoutResult(postings=[])
    for item in data:
        if not isinstance(item, dict) or "legal" in item:
            continue  # the first element is Remote OK's API terms, not a job
        title, company, url = _clean(item.get("position")), _clean(item.get("company")), _clean(item.get("url"))
        if not (title and company and url):
            result.skipped += 1
            continue
        result.postings.append(
            JobPosting(
                source="remoteok",
                url=url,
                title=title,
                company_name=company,
                external_id=str(item.get("id") or "") or None,
                location=_clean(item.get("location")) or None,
                remote_type="remote",
                description_html=item.get("description"),
                posted_at=from_unix(item.get("epoch")),
                raw=item,
            )
        )
    return result


def fetch_remoteok(client: PoliteClient) -> ScoutResult:
    result = parse_remoteok(_expect(client.get_json(REMOTEOK_URL), list, "remoteok"))
    result.pages = 1
    return result


# ── We Work Remotely (RSS) ───────────────────────────────────────────────────

def parse_wwr(xml_text: str) -> ScoutResult:
    try:
        root = ElementTree.fromstring(xml_text)
    except ElementTree.ParseError as exc:
        raise SourceError(f"weworkremotely: RSS did not parse: {exc}") from exc
    result = ScoutResult(postings=[])
    for item in root.iterfind("./channel/item"):
        fields = {child.tag: (child.text or "").strip() for child in item}
        company, separator, title = fields.get("title", "").partition(": ")
        url = fields.get("link") or fields.get("guid", "")
        if not (separator and company and title and url):
            result.skipped += 1  # WWR titles are "Company: Job title"; anything else is not a posting we can trust
            continue
        region = fields.get("region") or None
        try:
            posted_at = parsedate_to_datetime(fields["pubDate"]) if fields.get("pubDate") else None
        except (TypeError, ValueError):
            posted_at = None
        result.postings.append(
            JobPosting(
                source="weworkremotely",
                url=url,
                title=title.strip(),
                company_name=company.strip(),
                external_id=fields.get("guid") or url,
                location=region,
                location_restrictions=(region,) if region else (),
                remote_type="remote",
                description_html=fields.get("description"),
                posted_at=posted_at,
                raw=fields,
            )
        )
    return result


def fetch_wwr(client: PoliteClient) -> ScoutResult:
    result = parse_wwr(client.get_text(WWR_URL))
    result.pages = 1
    return result


# ── Remotive ─────────────────────────────────────────────────────────────────

def parse_remotive(data: dict[str, Any]) -> ScoutResult:
    result = ScoutResult(postings=[])
    for item in data.get("jobs") or []:
        title, company, url = _clean(item.get("title")), _clean(item.get("company_name")), _clean(item.get("url"))
        if not (title and company and url):
            result.skipped += 1
            continue
        location = _clean(item.get("candidate_required_location"))
        restrictions = tuple(part.strip() for part in location.split(",") if part.strip())
        result.postings.append(
            JobPosting(
                source="remotive",
                url=url,
                title=title,
                company_name=company,
                external_id=str(item.get("id") or "") or None,
                location=location or None,
                location_restrictions=restrictions,
                remote_type="remote",
                description_html=item.get("description"),
                posted_at=from_iso(item.get("publication_date")),
                raw=item,
            )
        )
    return result


def fetch_remotive(client: PoliteClient) -> ScoutResult:
    result = parse_remotive(_expect(client.get_json(REMOTIVE_URL), dict, "remotive"))
    result.pages = 1
    return result
