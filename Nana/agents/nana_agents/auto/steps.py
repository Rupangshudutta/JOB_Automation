"""The two steps of a Go with AI run: read the resume once, then take the jobs one at a time.

For each job: code checks first (already applied? too many years asked for?), then the AI's fit score, then the
tailored resume with Nana's truth checks, and only then an application. All the slow work happens before anything
is saved, and saving is one transaction, so a run that stops halfway never leaves a half-made application.
The form itself is filled by the ordinary apply.fill task, which never presses Submit.
"""
from __future__ import annotations

import logging
import re
import shutil
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any
from uuid import UUID

import anthropic
import openai
import psycopg
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from nana_agents.applications import move_application
from nana_agents.apply.form import detect_form
from nana_agents.auto.resume import SiteResume, load_site_resume, make_site_resume
from nana_agents.auto.run import Run, RunFailed, RunOver, check_open, end_run, load_run, run_client
from nana_agents.config import Settings
from nana_agents.errors import LLMOutputError
from nana_agents.harness.queue import enqueue
from nana_agents.llm.client import ANSWER_TOKENS, CHARS_PER_TOKEN, LLMClient
from nana_agents.llm.fit import MAX_JD_CHARS, score_job
from nana_agents.pipeline.filters import parse_experience
from nana_agents.pipeline.store import _insert_job, prepare, save_match
from nana_agents.profile import SearchProfile, Term
from nana_agents.scouts.base import JobPosting, from_iso
from nana_agents.tailoring.render import pdf_filename, render_pdf, resume_html
from nana_agents.tailoring.tailor import TailorDraft, ValidationReport, build_content, tailor

log = logging.getLogger(__name__)

# The AI's own scale (llm/fit.py): 60 and above is "worth applying".
MIN_FIT = 60
# A job may ask for this many years more than the person has before code turns it down without asking the AI.
YEARS_SLACK = 1
FILL_PRIORITY = 5  # open a finished job's form before starting on the next job

_BUSY = (openai.RateLimitError, anthropic.RateLimitError, openai.InternalServerError, anthropic.InternalServerError)
_AI_DOWN = (openai.OpenAIError, anthropic.AnthropicError)


class SitePosting(BaseModel):
    """One job as the site sent it."""

    title: str
    company: str
    url: str
    apply_url: str = Field(alias="applyUrl")
    location: str | None = None
    source: str
    description: str
    skills: list[str] = Field(default_factory=list)
    posted_at: str | None = Field(default=None, alias="postedAt")


@dataclass(frozen=True)
class Prepared:
    content: dict[str, Any]
    report: dict[str, Any]
    pdf: Path
    note: str


# ---- Step 1: the resume -------------------------------------------------------------------------

def start_run(conn: psycopg.Connection, settings: Settings, run_id: UUID | str, *, last_attempt: bool) -> None:
    run = load_run(conn, run_id)
    if run is None or run.status != "running":
        return
    with _closing(conn, settings, run, last_attempt):
        check_open(conn, run.id)
        llm, _ = run_client(conn, settings, run)
        resume = make_site_resume(settings, run.resume_key, run.profile, llm)
        contact = resume.facts.contact
        conn.execute("UPDATE auto_runs SET applicant = %s WHERE id = %s",
                     (Jsonb({"name": contact.name, "email": contact.email, "phone": contact.phone, "location": contact.location,
                             "tailored": resume.can_tailor}), run.id))
        _next(conn, settings, run, 0)


# ---- Step 2: one job ------------------------------------------------------------------------------

def run_job(conn: psycopg.Connection, settings: Settings, search: SearchProfile, run_id: UUID | str, position: int,
            *, last_attempt: bool) -> None:
    run = load_run(conn, run_id)
    row = conn.execute("SELECT state, posting, fit_score FROM auto_run_jobs WHERE run_id = %s AND position = %s", (run_id, position)).fetchone()
    if run is None or run.status != "running" or row is None:
        return
    with _closing(conn, settings, run, last_attempt):
        if row["state"] in ("waiting", "working"):  # "working": an earlier attempt was interrupted, so do it again
            check_open(conn, run.id)
            conn.execute("UPDATE auto_run_jobs SET state = 'working', updated_at = now() WHERE run_id = %s AND position = %s", (run.id, position))
            reason = _prepare_job(conn, settings, search, run, position, SitePosting.model_validate(row["posting"]), row["fit_score"])
            if reason is not None:
                _skip(conn, run.id, position, reason)
        _next(conn, settings, run, position)


def _prepare_job(conn: psycopg.Connection, settings: Settings, search: SearchProfile, run: Run, position: int,
                 posting: SitePosting, fit_score: int | None) -> str | None:
    """Prepare one application. Returns why the job was skipped, or None when it is ready for the form."""
    job = store_site_posting(conn, posting, search)
    if job["status"] not in (None, "pending_review"):
        return _ALREADY.get(job["status"], "Nana is already working on this job.")
    years = run.profile.total_years
    if years is not None and job["experience_min"] is not None and job["experience_min"] > years + YEARS_SLACK:
        return f"Asks for {job['experience_min']}+ years of experience; your profile says {years:g}."

    llm, context = run_client(conn, settings, run)
    try:
        if fit_score is None:  # kept from an earlier attempt, so a retry does not pay for it twice
            room = MAX_JD_CHARS if context is None else max(1500, int((context - ANSWER_TOKENS - 900) * CHARS_PER_TOKEN))
            fit = score_job(llm, run.profile.summary(), title=posting.title, company=posting.company, location=posting.location,
                            description_md=job["description_md"] or "", max_jd_chars=min(MAX_JD_CHARS, room))
            fit_score = fit.score
            conn.execute("UPDATE auto_run_jobs SET fit_score = %s, reason = %s WHERE run_id = %s AND position = %s",
                         (fit.score, _short(fit.reasons), run.id, position))
            save_match(conn, job["id"], search.profile_version, f"llm:{llm.model}", fit.score, fit.model_dump())
            if fit.score < MIN_FIT:
                return f"The AI scored the fit {fit.score} of 100. {_short(fit.missing_must_haves, 'Missing: ') or _short(fit.reasons) or ''}".strip()
        elif fit_score < MIN_FIT:
            return f"The AI scored the fit {fit_score} of 100."
    except LLMOutputError as exc:
        return f"The AI could not check this job's fit ({exc}), so Nana did not apply."

    resume = load_site_resume(settings, run.resume_key)
    prepared = _resume_for(llm, settings, search, resume, posting, job, run, position)
    if prepared is None:
        return "Nana could not make a resume PDF for this job. Is Microsoft Edge or Chrome installed?"
    return _save(conn, run, position, posting, job, prepared, llm.model, fit_score)


def _resume_for(llm: LLMClient, settings: Settings, search: SearchProfile, resume: SiteResume, posting: SitePosting,
                job: dict[str, Any], run: Run, position: int) -> Prepared | None:
    """The tailored resume when it passes the truth checks, else the person's own resume, unchanged."""
    facts = resume.facts
    content, report, note = None, ValidationReport(), "Your resume is used as it is: this AI model could not copy it word for word."
    if resume.can_tailor:
        try:
            content, report = tailor(llm, facts, with_job_skills(search, posting.skills), title=posting.title, company=posting.company,
                                     description_md=job["description_md"] or "")
            note = "Resume tailored to this job." if content else "Your resume is used as it is: the tailored one failed Nana's truth checks."
        except LLMOutputError as exc:
            note = f"Your resume is used as it is: the AI could not tailor it ({exc})."
        except RunOver as exc:
            if exc.stopped:
                raise
            # This job already passed its fit check, so finish it with the resume we have. The next job ends the run.
            note = f"Your resume is used as it is. {exc}"
    folder = settings.output_dir / "resumes" / f"{str(run.id)[:8]}-{position}"
    path = folder / pdf_filename(facts.contact.name, posting.company, posting.title, 1)
    if content is None:
        report = ValidationReport(job_keywords=report.job_keywords, covered_before=report.covered_before,
                                  covered_after=report.covered_before, attempts=report.attempts)
        content = unchanged_content(facts)
        if resume.original_pdf:
            folder.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(resume.original_pdf, path)
            return Prepared(content, {**report.as_dict(), "note": note}, path, note)
    if settings.resume_render_pdf:
        try:
            render_pdf(resume_html(content, facts.contact), path)
        except Exception as exc:  # noqa: BLE001  no browser, or it crashed: the job is skipped with a reason
            log.warning("go with AI: could not render the resume: %s", exc)
            return None
    return Prepared(content, {**report.as_dict(), "note": note}, path, note)


def unchanged_content(facts: Any) -> dict[str, Any]:
    """The review screen's view of the resume with nothing reworded, reordered or dropped."""
    draft = TailorDraft(summary=facts.summary, skills_first=[], entries=[
        {"entry_id": e.id, "bullets": [{"source_id": b.id, "text": b.text} for g in e.groups for b in g.bullets]} for e in facts.entries])  # type: ignore[list-item]
    return build_content(draft, facts)


def with_job_skills(search: SearchProfile, skills: list[str]) -> SearchProfile:
    """Teach the truth checker this job's skills: those are the words a model is most tempted to add to a resume."""
    known = {t.name.lower() for t in search.terms}
    extra = [Term(name=s, patterns=[re.escape(s.lower())], weight=1) for s in dict.fromkeys(skills) if s.strip() and s.lower() not in known]
    return search.model_copy(update={"terms": [*search.terms, *extra]})


def _save(conn: psycopg.Connection, run: Run, position: int, posting: SitePosting, job: dict[str, Any], prepared: Prepared,
          model: str, fit_score: int) -> str | None:
    """Create the application, walk it to "filling" and queue the form, all or nothing."""
    form = next((u for u in (posting.apply_url, posting.url) if detect_form(u)), None)
    trail = {"goWithAi": str(run.id)}
    with conn.transaction():
        # FOR SHARE: a Stop pressed right now waits for this job, and a Stop pressed a moment ago is seen here.
        still = conn.execute("SELECT status FROM auto_runs WHERE id = %s FOR SHARE", (run.id,)).fetchone()
        if still is None or still["status"] != "running":
            raise RunOver("You stopped the run.", stopped=True)
        app = conn.execute(
            """INSERT INTO applications (job_id, apply_url, auto_run_id, decided_at) VALUES (%s, %s, %s, now())
               ON CONFLICT (job_id) DO UPDATE SET apply_url = COALESCE(applications.apply_url, EXCLUDED.apply_url),
                 auto_run_id = EXCLUDED.auto_run_id, decided_at = now()
               WHERE applications.status = 'pending_review' RETURNING id""",
            (job["id"], form, run.id),
        ).fetchone()
        if app is None:
            return "You decided on this job in Nana while the run was working."
        move_application(conn, app["id"], ("pending_review",), "approved", {**trail, "fit": fit_score})
        move_application(conn, app["id"], ("approved",), "tailoring", trail)
        conn.execute(
            """INSERT INTO resume_versions (application_id, version, status, content, report, pdf_path, model, approved_at)
               VALUES (%s, 1, 'approved', %s, %s, %s, %s, now())""",
            (app["id"], Jsonb(prepared.content), Jsonb(prepared.report), str(prepared.pdf), model),
        )
        move_application(conn, app["id"], ("tailoring",), "resume_review", trail)
        move_application(conn, app["id"], ("resume_review",), "ready_to_apply", {**trail, "note": prepared.note})
        move_application(conn, app["id"], ("ready_to_apply",), "filling", trail)
        enqueue(conn, "apply.fill", {"application_id": str(app["id"]), "auto": True}, idempotency_key=f"apply.fill:{app['id']}:auto:{run.id}", priority=FILL_PRIORITY)
        conn.execute("UPDATE auto_run_jobs SET state = 'prepared', reason = %s, application_id = %s, updated_at = now() WHERE run_id = %s AND position = %s",
                     (prepared.note, app["id"], run.id, position))
    return None


_ALREADY = {
    "rejected": "You turned this job down in Nana earlier.",
    "submitted": "You already applied to this job.",
    "interviewing": "You already applied to this job.",
    "closed": "This job is closed in Nana.",
}


def store_site_posting(conn: psycopg.Connection, posting: SitePosting, search: SearchProfile) -> dict[str, Any]:
    """Save the job (or find it, if a scout already did) and say how far its application is.

    Nana's own title, place and relevance filters do not apply: the person chose these jobs with the site's boxes.
    """
    job = replace(prepare(JobPosting(
        source=f"site:{posting.source}", url=posting.url, title=posting.title, company_name=posting.company, location=posting.location,
        posted_at=from_iso(posting.posted_at), raw={"from": "job-finder"}), search), filtered_out=None)
    # The site already turned the employer's HTML into plain text, so it is stored as it came.
    low, high = parse_experience(posting.description)
    job = replace(job, description_md=posting.description.strip(), experience_min=low, experience_max=high)
    with conn.transaction():
        _insert_job(conn, job, None)
        row = conn.execute(
            """SELECT original.id, original.description_md, original.experience_min, a.status
               FROM jobs found JOIN jobs original ON original.id = COALESCE(found.duplicate_of, found.id)
               LEFT JOIN applications a ON a.job_id = original.id WHERE found.url_hash = %s""", (job.url_hash,)
        ).fetchone()
    return dict(row)


# ---- Moving on, and stopping --------------------------------------------------------------------------

def _next(conn: psycopg.Connection, settings: Settings, run: Run, position: int) -> None:
    """Queue the next waiting job, or end the run."""
    counts = conn.execute(
        """SELECT count(*) FILTER (WHERE state = 'prepared') AS prepared,
                  min(position) FILTER (WHERE position > %s AND state IN ('waiting', 'working')) AS upcoming
           FROM auto_run_jobs WHERE run_id = %s""", (position, run.id)
    ).fetchone()
    if counts["prepared"] >= run.max_jobs:
        _finish(conn, settings, run, f"Prepared {counts['prepared']} applications, your limit for one run.")
    elif counts["upcoming"] is None:
        _finish(conn, settings, run, f"Checked every job. {counts['prepared']} applications prepared.")
    else:
        enqueue(conn, "auto.job", {"run_id": str(run.id), "position": counts["upcoming"]}, idempotency_key=f"auto.job:{run.id}:{counts['upcoming']}")


def _finish(conn: psycopg.Connection, settings: Settings, run: Run, message: str, status: str = "done") -> None:
    conn.execute("UPDATE auto_run_jobs SET state = 'skipped', reason = 'The run ended before this job.', updated_at = now() "
                 "WHERE run_id = %s AND state IN ('waiting', 'working')", (run.id,))
    end_run(conn, settings, run.id, status, message)


def _skip(conn: psycopg.Connection, run_id: UUID, position: int, reason: str) -> None:
    conn.execute("UPDATE auto_run_jobs SET state = 'skipped', reason = %s, updated_at = now() WHERE run_id = %s AND position = %s",
                 (reason, run_id, position))


class _closing:
    """Ends the run, with a sentence the person can act on, when a step cannot go on."""

    def __init__(self, conn: psycopg.Connection, settings: Settings, run: Run, last_attempt: bool) -> None:
        self._args = (conn, settings, run)
        self._last = last_attempt

    def __enter__(self) -> None:
        conn, _, run = self._args
        conn.execute("UPDATE auto_runs SET message = NULL WHERE id = %s AND status = 'running'", (run.id,))

    def __exit__(self, _type: object, exc: BaseException | None, _tb: object) -> bool:
        if exc is None or not isinstance(exc, Exception):
            return False
        if isinstance(exc, RunOver):
            _finish(*self._args, str(exc), "stopped" if exc.stopped else "done")
            return True
        if isinstance(exc, _BUSY) and not self._last:
            conn, _, run = self._args
            conn.execute("UPDATE auto_runs SET message = %s WHERE id = %s AND status = 'running'",
                         ("The AI provider asked Nana to slow down. Trying again in a minute or two.", run.id))
            return False  # a usage limit or a busy server: the queue tries this step again after a growing pause
        if isinstance(exc, RunFailed):
            _finish(*self._args, str(exc), "failed")
            return True
        if isinstance(exc, _AI_DOWN):
            _finish(*self._args, ai_problem(exc), "failed")
            return True
        if self._last:
            _finish(*self._args, f"Nana hit a problem it could not get past ({type(exc).__name__}). The Nana Worker window has the details.", "failed")
        return False


def ai_problem(exc: Exception) -> str:
    """What the person should do about it. Never repeats the provider's text, which can quote part of the key."""
    if isinstance(exc, (openai.AuthenticationError, anthropic.AuthenticationError, openai.PermissionDeniedError, anthropic.PermissionDeniedError)):
        return "The AI provider refused the API key. Check it in AI settings, then press Go with AI again."
    if isinstance(exc, (openai.RateLimitError, anthropic.RateLimitError)):
        return "The AI provider says you have reached a usage limit. Try again later, or use another provider."
    if isinstance(exc, (openai.APITimeoutError, anthropic.APITimeoutError)):
        return "The AI model took more than 10 minutes over one answer. Try a smaller or faster model."
    if isinstance(exc, (openai.APIConnectionError, anthropic.APIConnectionError)):
        return "Nana could not reach the AI model. If it runs on this computer, check that its window is still open."
    if isinstance(exc, (openai.NotFoundError, anthropic.NotFoundError)):
        return "The AI provider does not know that model. Pick another one in AI settings."
    code = getattr(exc, "status_code", None)
    return f"The AI provider could not answer{f' (error {code})' if code else ''}. Press Test connection in AI settings."


def _short(items: list[str], prefix: str = "") -> str | None:
    text = "; ".join(i.strip().rstrip(".") for i in items[:2] if i.strip())
    return f"{prefix}{text[:220]}." if text else None
