"""Find a hiring contact at a company through Hunter.io, with your own Hunter key (free accounts can use the API).

Used only in a Go with AI run, only when the posting itself names no address, and only when you typed a key on the
site. Hunter is sent the company's name and nothing about you. Only addresses Hunter saw published on a web page
are used (provenance "found"), never ones it worked out from a pattern.
"""
from __future__ import annotations

import logging
import re

import httpx

from nana_agents.outreach.finder import NON_HIRING_MAILBOXES, SYSTEM_MAILBOXES, Contact, domain_matches_company

log = logging.getLogger(__name__)

URL = "https://api.hunter.io/v2/domain-search"
_HIRING = re.compile(r"recruit|talent|hiring|human resources|\bhr\b|people (?:operations|partner|team)|staffing", re.I)


class HunterError(Exception):
    """Why Hunter could not be asked, in words the person can act on. Never holds the key."""


def find_hr_contact(key: str, company: str, *, client: httpx.Client | None = None) -> Contact | None:
    """The best hiring contact Hunter knows at this company, or None."""
    http = client or httpx.Client(timeout=30.0)
    try:
        # In a header, not the address, so the key never lands in a log.
        response = http.get(URL, params={"company": company, "department": "hr", "limit": 10}, headers={"X-API-KEY": key})
    except httpx.HTTPError as exc:
        raise HunterError(f"Hunter.io could not be reached ({type(exc).__name__}).") from exc
    finally:
        if client is None:
            http.close()
    if response.status_code == 401:
        raise HunterError("Hunter.io refused the key. Check it in the limits for Go with AI.")
    if response.status_code in (402, 429):
        raise HunterError("Your Hunter.io account has no searches left for now.")
    if response.status_code >= 400:
        raise HunterError(f"Hunter.io could not answer (error {response.status_code}).")
    try:
        found = response.json()["data"]["emails"] or []
    except (ValueError, KeyError, TypeError) as exc:
        raise HunterError("Hunter.io sent an answer Nana could not read.") from exc

    ranked: list[tuple[bool, bool, int, Contact]] = []
    for item in found:
        email = str(item.get("value") or "").strip().lower()
        local = email.split("@")[0]
        if not re.fullmatch(r"[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}", email) or item.get("provenance") == "inferred":
            continue
        if (item.get("verification") or {}).get("status") == "invalid" or local in SYSTEM_MAILBOXES or NON_HIRING_MAILBOXES.match(local):
            continue
        name = " ".join(x for x in (item.get("first_name"), item.get("last_name")) if x) or None
        position = str(item.get("position") or "").strip()
        page = next((s.get("uri") for s in item.get("sources") or [] if s.get("uri")), None)
        evidence = f"Hunter.io{f', {position}' if position else ''}{f', published at {page}' if page else ''}"
        contact = Contact(email=email, sentence=evidence[:500], domain_verified=domain_matches_company(email, company), name=name)
        ranked.append((contact.domain_verified, bool(_HIRING.search(position)), int(item.get("confidence") or 0), contact))
    return max(ranked, key=lambda r: r[:3])[3] if ranked else None
