"""Draft an HR email for approved jobs (design section 9.4). You send it yourself.

Who it goes to comes from the contacts table (code, from the posting). The LLM writes only the
subject and body, which code checks like a tailored resume: no tool, number or years your resume
does not support, no addresses or links (code adds those). Two bad drafts fall back to a plain
template built from your approved resume summary, so every draft stays truthful.
"""
from __future__ import annotations

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from pydantic import BaseModel, Field

from nana_agents.errors import LLMOutputError
from nana_agents.outreach.finder import Contact, find_jd_contacts
from nana_agents.profile import SearchProfile
from nana_agents.tailoring.facts import FactStore, JsonLLM
from nana_agents.tailoring.tailor import unsupported_claims

log = logging.getLogger(__name__)

MAX_SUBJECT = 120
MAX_BODY = 1500
RECENT_DAYS = 30  # never email the same address twice within this many days


class EmailDraft(BaseModel):
    subject: str = Field(description="short subject line naming the role")
    body: str = Field(description="greeting and 2 or 3 short paragraphs; no signature, no links, no email addresses")


SYSTEM_PROMPT = """You write a short, polite email from a job seeker to the hiring contact named in a job posting.
- Mention the role(s) by title and say a tailored resume is attached.
- Give 2 or 3 concrete points from RESUME that match the job. Use only facts in RESUME; never add skills,
  numbers, years or claims it does not contain.
- No signature, no links, no email addresses, no placeholders in brackets: they are added separately.
- Plain text, under 180 words."""


@dataclass(frozen=True)
class JobRef:
    id: UUID
    title: str
    company: str
    url: str
    description_md: str


def check_email(draft: EmailDraft, facts: FactStore, profile: SearchProfile, jobs: list[JobRef]) -> list[str]:
    problems: list[str] = []
    allowed = "\n".join(f"{j.title} {j.company}" for j in jobs)
    for where, text, limit in (("subject", draft.subject, MAX_SUBJECT), ("body", draft.body, MAX_BODY)):
        if len(text) > limit:
            problems.append(f"{where} is longer than {limit} characters")
        if re.search(r"@|https?://|www\.", text):
            problems.append(f"{where} contains an address or link; those are added by code")
        if re.search(r"\[[^\]]+\]|\{[^}]+\}", text):
            problems.append(f"{where} contains a placeholder in brackets")
        problems += unsupported_claims(where, text, facts, profile, allowed_text=allowed)
    return problems


def fallback_email(resume_summary: str, jobs: list[JobRef]) -> EmailDraft:
    roles = " and ".join(f"the {j.title} role" for j in jobs)
    return EmailDraft(
        subject=f"Application: {jobs[0].title}" + (f" and {len(jobs) - 1} more" if len(jobs) > 1 else ""),
        body=(f"Hello,\n\nI found {roles} at {jobs[0].company} and would like to apply. "
              f"My tailored resume is attached.\n\n{resume_summary}\n\nThank you for your time and consideration."),
    )


def write_email(llm: JsonLLM, facts: FactStore, profile: SearchProfile, resume: dict[str, Any], jobs: list[JobRef],
                attempts: int = 2, *, to_name: str | None = None) -> tuple[EmailDraft, bool]:
    """Returns (draft, written_by_llm). Falls back to the template after two rejected drafts."""
    points = [b["text"] for e in resume.get("entries", []) for g in e["groups"] for b in g["bullets"]][:8]
    user = (
        "JOBS:\n" + "\n".join(f"- {j.title} at {j.company}\n  {j.description_md[:1500]}" for j in jobs)
        + f"\n\nRESUME:\nSummary: {resume.get('summary', facts.summary)}\nPoints:\n" + "\n".join(f"- {p}" for p in points)
        + (f"\n\nThe email goes to {to_name}: greet them by first name." if to_name else "")
    )
    for _ in range(attempts):
        try:
            draft = llm.complete_json(SYSTEM_PROMPT, user, EmailDraft)
        except LLMOutputError:
            break  # the template needs no AI
        problems = check_email(draft, facts, profile, jobs)
        if not problems:
            return draft, True
        user += "\n\nYour previous draft was rejected:\n- " + "\n- ".join(problems[:10])
    return fallback_email(resume.get("summary", facts.summary), jobs), False


def with_signature(body: str, facts: FactStore, jobs: list[JobRef]) -> str:
    contact = facts.contact
    links = "\n".join(f"{j.title} at {j.company}: {j.url}" for j in jobs)
    details = " | ".join(x for x in (contact.phone, contact.email) if x)
    signature = "\n".join(x for x in (contact.name, details, *contact.links) if x)
    return f"{body.strip()}\n\nPosting{'s' if len(jobs) > 1 else ''}:\n{links}\n\nBest regards,\n{signature}\n"


def draft_for_application(conn: psycopg.Connection, llm: JsonLLM, facts: FactStore, profile: SearchProfile,
                          application_id: UUID | str, model: str, *, look_up: Callable[[str], Contact | None] | None = None,
                          without_address: bool = False) -> str:
    """Find the posting's contact, then create or extend the open draft to that address. Returns what happened.

    look_up: another way to find a contact at the company, asked only when the posting names none.
    without_address: still write the draft when no address is found; the person types one before sending.
    """
    row = conn.execute(
        """SELECT a.id, a.status, j.id AS job_id, j.title, j.company_name, j.canonical_url, j.description_md
           FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = %s""",
        (application_id,),
    ).fetchone()
    if row is None:
        return "application not found"
    if row["status"] in ("pending_review", "rejected"):
        return f"skipped: the application is {row['status']}"

    contacts, found_in = find_jd_contacts(row["description_md"] or "", row["company_name"]), "jd_text"
    if not contacts and look_up is not None:
        looked_up = _asked_before(conn, row["company_name"]) or look_up(row["company_name"])
        contacts, found_in = [looked_up] if looked_up else [], "hunter"
    for c in contacts:
        conn.execute(
            """INSERT INTO contacts (job_id, email, sentence, domain_verified, name, found_in) VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT (job_id, email) DO NOTHING""",
            (row["job_id"], c.email, c.sentence, c.domain_verified, c.name, found_in),
        )
    if not contacts and not without_address:
        return "no contact email in this posting; Nana does not look anywhere else"
    contact = next((c for c in contacts if c.domain_verified), contacts[0]) if contacts else Contact("", "", False)

    recent = contact.email and conn.execute(
        """SELECT sent_at FROM outreach_emails WHERE lower(to_email) = %s AND status = 'sent'
           AND sent_at > now() - make_interval(days => %s) LIMIT 1""",
        (contact.email, RECENT_DAYS),
    ).fetchone()
    if recent:
        return f"skipped: you emailed {contact.email} on {recent['sent_at']:%Y-%m-%d}, less than {RECENT_DAYS} days ago"

    # Without an address there is nothing to share: each job keeps its own draft.
    open_draft = conn.execute(
        """SELECT id, job_ids, edited FROM outreach_emails WHERE status = 'draft'
           AND CASE WHEN %(to)s = '' THEN to_email = '' AND %(job)s = ANY(job_ids) ELSE lower(to_email) = %(to)s END""",
        {"to": contact.email, "job": row["job_id"]},
    ).fetchone()
    if open_draft and open_draft["edited"]:
        return f"you already have a draft to {contact.email or 'this company'} that you changed by hand, so Nana left it alone"
    job_ids = list(open_draft["job_ids"]) if open_draft else []
    if row["job_id"] not in job_ids:
        job_ids.append(row["job_id"])
    jobs = [JobRef(r["id"], r["title"], r["company_name"], r["canonical_url"], r["description_md"] or "")
            for r in conn.execute("SELECT id, title, company_name, canonical_url, description_md FROM jobs WHERE id = ANY(%s)",
                                  (job_ids,))]
    resume = conn.execute(
        """SELECT v.content FROM resume_versions v WHERE v.application_id = %s AND v.content IS NOT NULL
           ORDER BY (v.status = 'approved') DESC, v.version DESC LIMIT 1""",
        (row["id"],),
    ).fetchone()
    draft, by_llm = write_email(llm, facts, profile, resume["content"] if resume else {}, jobs, to_name=contact.name)
    body = with_signature(draft.body, facts, jobs)

    with conn.transaction():
        if open_draft:
            conn.execute(
                """UPDATE outreach_emails SET subject = %s, body = %s, job_ids = %s, model = %s, updated_at = now()
                   WHERE id = %s""",
                (draft.subject, body, job_ids, model if by_llm else "template", open_draft["id"]),
            )
        else:
            conn.execute(
                """INSERT INTO outreach_emails (to_email, subject, body, job_ids, domain_verified, model)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (contact.email, draft.subject, body, job_ids, contact.domain_verified, model if by_llm else "template"),
            )
    kind = "updated the draft" if open_draft else "drafted an email"
    if not contact.email:
        return "drafted an email without an address: none was found"
    return f"{kind} to {contact.email} ({len(job_ids)} job(s){', written from the template' if not by_llm else ''})"


def _asked_before(conn: psycopg.Connection, company: str) -> Contact | None:
    """The contact found at this company in the last 30 days, so a second job there does not cost another search."""
    row = conn.execute(
        """SELECT c.email, c.sentence, c.domain_verified, c.name FROM contacts c JOIN jobs j ON j.id = c.job_id
           WHERE c.found_in = 'hunter' AND lower(j.company_name) = lower(%s) AND c.created_at > now() - make_interval(days => %s)
           ORDER BY c.created_at DESC LIMIT 1""", (company, RECENT_DAYS)).fetchone()
    return Contact(**row) if row else None
