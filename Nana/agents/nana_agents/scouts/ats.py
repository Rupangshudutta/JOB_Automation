"""Company job boards hosted on an ATS: Greenhouse, Lever and Ashby.

These boards publish public JSON meant for embedding a company's openings,
so reading them is the polite, official way to watch a company's careers page.
"""
from __future__ import annotations

import html
from typing import Any
from urllib.parse import parse_qsl, urlsplit

from nana_agents.errors import SourceError
from nana_agents.scouts.base import JobPosting, PoliteClient, ScoutResult, from_iso, from_unix

GREENHOUSE_URL = "https://boards-api.greenhouse.io/v1/boards/{slug}/jobs"
LEVER_URL = "https://api.lever.co/v0/postings/{slug}"
ASHBY_URL = "https://api.ashbyhq.com/posting-api/job-board/{slug}"

_GREENHOUSE_HOSTS = {"boards.greenhouse.io", "job-boards.greenhouse.io"}


def detect_ats(careers_url: str) -> tuple[str, str]:
    """Turn a careers-page URL into (ats_type, board slug).

    >>> detect_ats("https://job-boards.greenhouse.io/vercel")
    ('greenhouse', 'vercel')
    """
    parts = urlsplit(careers_url if "://" in careers_url else f"https://{careers_url}")
    host = (parts.hostname or "").lower()
    segments = [segment for segment in parts.path.split("/") if segment]
    if host in _GREENHOUSE_HOSTS:
        query = dict(parse_qsl(parts.query))
        if segments[:2] == ["embed", "job_board"] and query.get("for"):
            return "greenhouse", query["for"]
        if segments:
            return "greenhouse", segments[0]
    if host == "jobs.lever.co" and segments:
        return "lever", segments[0]
    if host == "jobs.ashbyhq.com" and segments:
        return "ashby", segments[0]
    raise ValueError(
        f"Not a supported job-board URL: {careers_url!r}. Supported: boards.greenhouse.io/<company>, "
        "job-boards.greenhouse.io/<company>, jobs.lever.co/<company>, jobs.ashbyhq.com/<company>."
    )


def _clean(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _remote_type_from(text: str) -> str:
    lowered = text.lower().replace("-", "").replace(" ", "")
    if "remote" in lowered:
        return "remote"
    if "hybrid" in lowered:
        return "hybrid"
    if "onsite" in lowered or "inoffice" in lowered:
        return "onsite"
    return "unknown"


def parse_greenhouse(data: dict[str, Any], company_name: str) -> ScoutResult:
    result = ScoutResult(postings=[])
    for item in data.get("jobs") or []:
        title, url = _clean(item.get("title")), _clean(item.get("absolute_url"))
        if not (title and url):
            result.skipped += 1
            continue
        location = _clean((item.get("location") or {}).get("name")) or None
        result.postings.append(
            JobPosting(
                source="greenhouse",
                url=url,
                title=title,
                company_name=_clean(item.get("company_name")) or company_name,
                external_id=str(item.get("id") or "") or None,
                location=location,
                remote_type=_remote_type_from(location or ""),
                # Greenhouse sends the HTML entity-escaped (&lt;p&gt;), so unescape once.
                description_html=html.unescape(item.get("content") or ""),
                # first_published is the posting date; updated_at changes on every small edit.
                posted_at=from_iso(item.get("first_published")),
                raw=item,
            )
        )
    return result


def parse_lever(data: list[dict[str, Any]], company_name: str) -> ScoutResult:
    result = ScoutResult(postings=[])
    for item in data:
        title, url = _clean(item.get("text")), _clean(item.get("hostedUrl"))
        if not (title and url):
            result.skipped += 1
            continue
        categories = item.get("categories") or {}
        locations = categories.get("allLocations") or ([categories["location"]] if categories.get("location") else [])
        workplace = _clean(item.get("workplaceType")).lower()
        sections = [item.get("description") or ""]
        for block in item.get("lists") or []:
            sections.append(f"<h3>{html.escape(_clean(block.get('text')))}</h3><ul>{block.get('content') or ''}</ul>")
        sections.append(item.get("additional") or "")
        created_ms = item.get("createdAt")
        result.postings.append(
            JobPosting(
                source="lever",
                url=url,
                title=title,
                company_name=company_name,
                external_id=_clean(item.get("id")) or None,
                location=" | ".join(locations) or None,
                remote_type=workplace if workplace in {"remote", "hybrid", "onsite"} else "unknown",
                description_html="\n".join(sections),
                posted_at=from_unix(created_ms / 1000) if isinstance(created_ms, (int, float)) else None,
                raw=item,
            )
        )
    return result


def parse_ashby(data: dict[str, Any], company_name: str) -> ScoutResult:
    result = ScoutResult(postings=[])
    for item in data.get("jobs") or []:
        if item.get("isListed") is False:
            continue  # the company hid it on purpose
        title, url = _clean(item.get("title")), _clean(item.get("jobUrl"))
        if not (title and url):
            result.skipped += 1
            continue
        locations = [_clean(item.get("location"))]
        locations += [_clean(extra.get("location")) for extra in item.get("secondaryLocations") or []]
        remote_type = _remote_type_from(_clean(item.get("workplaceType")))
        if remote_type == "unknown" and item.get("isRemote") is True:
            remote_type = "remote"
        result.postings.append(
            JobPosting(
                source="ashby",
                url=url,
                title=title,
                company_name=company_name,
                external_id=_clean(item.get("id")) or None,
                location=" | ".join(location for location in locations if location) or None,
                remote_type=remote_type,
                description_html=item.get("descriptionHtml"),
                posted_at=from_iso(item.get("publishedAt")),
                raw=item,
            )
        )
    return result


def fetch_board(client: PoliteClient, ats_type: str, slug: str, company_name: str) -> ScoutResult:
    if ats_type == "greenhouse":
        data = client.get_json(GREENHOUSE_URL.format(slug=slug), {"content": "true"})
        result = parse_greenhouse(_expect_dict(data, ats_type), company_name)
    elif ats_type == "lever":
        data = client.get_json(LEVER_URL.format(slug=slug), {"mode": "json"})
        if not isinstance(data, list):
            raise SourceError(f"lever/{slug}: expected a JSON list")
        result = parse_lever(data, company_name)
    elif ats_type == "ashby":
        data = client.get_json(ASHBY_URL.format(slug=slug))
        result = parse_ashby(_expect_dict(data, ats_type), company_name)
    else:
        raise ValueError(f"unknown ATS type {ats_type!r}")
    result.pages = 1
    return result


def _expect_dict(data: Any, source: str) -> dict[str, Any]:
    if not isinstance(data, dict):
        raise SourceError(f"{source}: expected a JSON object, got {type(data).__name__}")
    return data
