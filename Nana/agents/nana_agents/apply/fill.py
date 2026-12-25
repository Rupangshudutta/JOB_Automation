"""One fill run for one application (design 8.2): read the form, decide every field, then either
ask you the questions Nana cannot answer, or fill the whole form and leave it open for you to submit.

Nana never clicks Submit. Outcomes:
- needs_input: some required questions are new, sensitive or stale. They appear in the job's panel;
  when you answer them the fill runs again.
- ready_to_submit: every field Nana could fill is filled, your resume is attached, and a screenshot
  is saved. Check the browser window, tick any consent boxes you agree to, and click Submit there.
- manual_required: Nana cannot fill this form (unsupported site, no form found, no approved resume).
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from contextlib import AbstractContextManager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import psycopg
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import Page
from psycopg.types.json import Jsonb

from nana_agents.applications import move_application
from nana_agents.apply.answers import FormField, Resolution, Stored, company_key, profile_values, question_hash, resolve, traits
from nana_agents.apply.browser import form_page
from nana_agents.apply.form import ATS_NAMES, LAYOUTS, Filler, detect_form, read_fields
from nana_agents.apply.suggest import Suggest
from nana_agents.config import Settings
from nana_agents.errors import PermanentError
from nana_agents.tailoring.facts import FactStore

log = logging.getLogger(__name__)

PageOpener = Callable[[Settings], AbstractContextManager[Page]]
UNSUPPORTED = ("Nana can fill Greenhouse, Lever and Ashby forms only. Open the posting, click Apply, and if it leads to "
               "one of those, paste that address in the job's panel and click Fill again. Otherwise apply yourself.")


def fill_application(
    conn: psycopg.Connection, settings: Settings, facts: FactStore, application_id: UUID | str,
    *, open_page: PageOpener = form_page, suggest: Suggest | None = None,
) -> str:
    row = conn.execute(
        """SELECT a.id, a.status, a.apply_url, j.canonical_url, j.title, j.company_name,
                  (SELECT r.pdf_path FROM resume_versions r WHERE r.application_id = a.id AND r.status = 'approved'
                   ORDER BY r.version DESC LIMIT 1) AS pdf_path
           FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = %s""",
        (application_id,),
    ).fetchone()
    if row is None:
        raise PermanentError(f"apply.fill: application {application_id!r} not found")
    if row["status"] != "filling":
        return f"skipped: status is now {row['status']}"

    url = row["apply_url"] or row["canonical_url"]
    detected = detect_form(url)
    if detected is None:
        return finish(conn, row["id"], None, url, "manual_required", {"reason": UNSUPPORTED, "fields": []})
    ats, form_url = detected
    pdf = Path(row["pdf_path"]) if row["pdf_path"] else None
    if pdf is None or not pdf.exists():
        return finish(conn, row["id"], ats, form_url, "manual_required",
                      {"reason": "There is no approved resume PDF for this job. Approve a tailored resume first.", "fields": []})

    with open_page(settings) as page:
        page.goto(form_url, wait_until="domcontentloaded", timeout=60000)
        try:
            page.wait_for_selector(LAYOUTS[ats][0], timeout=20000)
        except PlaywrightError:
            page.close()
            return finish(conn, row["id"], ats, form_url, "manual_required", {
                "reason": f"Nana found no {ATS_NAMES[ats]} application form at that address. The job may be closed, "
                          "or the page asks for a login or a captcha. Open it and apply yourself.", "fields": []})
        page.wait_for_timeout(1000)  # let the form's scripts finish rendering conditional questions
        fields = read_fields(page, ats)
        decisions = decide_all(conn, row["id"], fields, facts, row["company_name"])
        asks = [(f, d) for f, d in decisions if d.action == "ask"]
        if asks:
            page.close()
            if suggest is not None:
                asks = suggest(asks)
            save_asks(conn, row["id"], asks, row["company_name"])
            return finish(conn, row["id"], ats, form_url, "needs_input", report(fields, decisions, {}, ats))

        filler = Filler(page, pdf)
        results = {f.index: filler.fill(f, d.value or "") for f, d in decisions if d.action == "fill"}
        shot = settings.output_dir / "screenshots" / f"{row['id']}-{datetime.now(UTC):%Y%m%d-%H%M%S}.png"
        shot.parent.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(shot), full_page=True)
        page.bring_to_front()
    used = [d.answer_id for f, d in decisions if d.answer_id and results.get(f.index) and results[f.index].ok]
    if used:
        conn.execute("UPDATE answers SET last_used_at = now() WHERE id = ANY(%s::uuid[])", (used,))
    return finish(conn, row["id"], ats, form_url, "ready_to_submit", report(fields, decisions, results, ats), str(shot))


def decide_all(conn: psycopg.Connection, application_id: UUID, fields: list[FormField], facts: FactStore,
               company: str) -> list[tuple[FormField, Resolution]]:
    hashes = [question_hash(f.label) for f in fields]
    stored: dict[str, list[Stored]] = {}
    for r in conn.execute(
        "SELECT id::text, question_hash, answer, sensitivity, scope_company, expires_at FROM answers WHERE question_hash = ANY(%s)",
        (hashes,),
    ).fetchall():
        stored.setdefault(r["question_hash"], []).append(
            Stored(id=r["id"], answer=r["answer"], sensitivity=r["sensitivity"], scope_company=r["scope_company"], expires_at=r["expires_at"]))
    confirmed = {r["question_hash"]: r["answer"] for r in conn.execute(
        "SELECT question_hash, answer FROM question_asks WHERE application_id = %s AND status = 'answered'", (application_id,))}
    profile, now = profile_values(facts), datetime.now(UTC)
    return [(f, resolve(f, profile=profile, confirmed=confirmed.get(h), stored=stored.get(h, []), company=company,
                        trait=traits(f.label, company), now=now)) for f, h in zip(fields, hashes, strict=True)]


def save_asks(conn: psycopg.Connection, application_id: UUID, asks: list[tuple[FormField, Resolution]], company: str) -> None:
    hashes = [question_hash(f.label) for f, _ in asks]
    with conn.transaction():
        conn.execute("DELETE FROM question_asks WHERE application_id = %s AND status = 'open' AND NOT (question_hash = ANY(%s))",
                     (application_id, hashes))
        for (f, d), h in zip(asks, hashes, strict=True):
            t = traits(f.label, company)
            conn.execute(
                """INSERT INTO question_asks (application_id, question_text, question_hash, kind, options, required, sensitivity,
                                              suggested_scope, company_key, expires_days, suggestion, reason)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                   ON CONFLICT (application_id, question_hash) DO UPDATE SET
                     question_text = EXCLUDED.question_text, kind = EXCLUDED.kind, options = EXCLUDED.options,
                     required = EXCLUDED.required, sensitivity = EXCLUDED.sensitivity, suggested_scope = EXCLUDED.suggested_scope,
                     expires_days = EXCLUDED.expires_days, suggestion = EXCLUDED.suggestion, reason = EXCLUDED.reason,
                     status = 'open', answer = NULL, answer_id = NULL, answered_at = NULL""",
                (application_id, f.label, h, f.kind, Jsonb(list(f.options)), f.required, "high" if t.sensitive else "normal",
                 "company" if t.company_scoped else "global", company_key(company), t.expires_days, d.suggestion, d.reason),
            )


def report(fields: list[FormField], decisions: list[tuple[FormField, Resolution]], results: dict[int, Any], ats: str) -> dict[str, Any]:
    rows = []
    for f, d in decisions:
        result = results.get(f.index)
        rows.append({
            "label": f.label, "kind": f.kind, "required": f.required, "action": d.action,
            "value": "(your resume PDF)" if f.kind == "file" and d.action == "fill" else d.value,
            "source": d.source, "reason": d.reason,
            "ok": None if result is None else result.ok, "detail": "" if result is None else result.detail,
        })
    counts = {k: sum(1 for r in rows if r["action"] == k) for k in ("fill", "ask", "blank", "leave")}
    counts["problems"] = sum(1 for r in rows if r["ok"] is False)
    return {"ats": ats, "fields": rows, "counts": counts}


def finish(conn: psycopg.Connection, application_id: UUID, ats: str | None, url: str, outcome: str,
           details: dict[str, Any], screenshot: str | None = None) -> str:
    with conn.transaction():
        conn.execute(
            "INSERT INTO fill_runs (application_id, ats, url, outcome, report, screenshot_path) VALUES (%s, %s, %s, %s, %s, %s)",
            (application_id, ats, url, outcome, Jsonb(details), screenshot),
        )
        detail = {"ats": ats, **details["counts"]} if "counts" in details else {"ats": ats, "reason": details.get("reason")}
        move_application(conn, application_id, ("filling",), outcome, detail)
    summary = details.get("counts") or details.get("reason", "")
    log.info("apply.fill: application %s -> %s (%s)", application_id, outcome, summary)
    return outcome
