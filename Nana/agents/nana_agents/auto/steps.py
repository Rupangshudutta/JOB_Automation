"""The two steps of a Go with AI run: read the resume once, then take the jobs one at a time.

The site has already chosen the jobs: the person's boxes, best match first, repeats left out. So Nana drops none of
them for being too senior. For each one it lists the job's keywords, refines the resume until it scores 98 of 100
(tailoring/refine.py), asks the person about skills the resume does not show, and only then makes an application.
All the slow work happens before anything is saved, and saving is one transaction, so a run that stops halfway
never leaves a half-made application. The form is filled by the ordinary apply.fill task, which never presses
Submit, and the email to the hiring contact is drafted by outreach.draft, which never sends.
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
from nana_agents.auto.confirmed import load_confirmed, with_confirmed
from nana_agents.auto.resume import SiteResume, load_site_resume, make_site_resume
from nana_agents.auto.run import Run, RunFailed, RunOver, check_open, end_run, load_run, run_client
from nana_agents.config import Settings
from nana_agents.errors import LLMOutputError
from nana_agents.harness.queue import enqueue
from nana_agents.llm.client import ANSWER_TOKENS, CHARS_PER_TOKEN, LLMClient
from nana_agents.pipeline.filters import parse_experience
from nana_agents.pipeline.store import _insert_job, prepare
from nana_agents.profile import SearchProfile, Term
from nana_agents.scouts.base import JobPosting, from_iso
from nana_agents.tailoring.ats import TARGET, AtsReport, JobKeyword, Matcher, find_keywords, key, score_resume
from nana_agents.tailoring.refine import refine
from nana_agents.tailoring.render import pdf_filename, render_pdf, resume_html
from nana_agents.tailoring.tailor import MAX_JD_CHARS, TailorDraft, ValidationReport, build_content

log = logging.getLogger(__name__)

# Ask about this many skills per job at most, the required ones first. Each skill is asked once, ever.
MAX_SKILL_QUESTIONS = 8
# Finish one job before starting the next: its form first, then its email.
FILL_PRIORITY = 5
EMAIL_PRIORITY = 4
FINISH_PRIORITY = -1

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
    # How each of those skills is written in the posting and in the resume, e.g. {"Kubernetes": ["K8s"]}.
    wording: dict[str, list[str]] = Field(default_factory=dict)
    posted_at: str | None = Field(default=None, alias="postedAt")


@dataclass(frozen=True)
class Prepared:
    content: dict[str, Any]
    report: dict[str, Any]
    pdf: Path
    note: str
    ats: dict[str, Any]
    score: int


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
        _next(conn, settings, run)


# ---- Step 2: one job ------------------------------------------------------------------------------

def run_job(conn: psycopg.Connection, settings: Settings, search: SearchProfile, run_id: UUID | str, position: int,
            *, last_attempt: bool) -> None:
    run = load_run(conn, run_id)
    row = conn.execute("SELECT state, posting, ats FROM auto_run_jobs WHERE run_id = %s AND position = %s", (run_id, position)).fetchone()
    if run is None or run.status != "running" or row is None:
        return
    with _closing(conn, settings, run, last_attempt):
        if row["state"] in ("waiting", "working"):  # "working": an earlier attempt was interrupted, so do it again
            check_open(conn, run.id)
            conn.execute("UPDATE auto_run_jobs SET state = 'working', updated_at = now() WHERE run_id = %s AND position = %s", (run.id, position))
            reason = _prepare_job(conn, settings, search, run, position, SitePosting.model_validate(row["posting"]), row["ats"] or {})
            if reason is not None:
                _skip(conn, run.id, position, reason)
        _next(conn, settings, run)


def _prepare_job(conn: psycopg.Connection, settings: Settings, search: SearchProfile, run: Run, position: int,
                 posting: SitePosting, before: dict[str, Any]) -> str | None:
    """Prepare one application. Returns why the job was skipped, or None when it is ready for the form or waits for answers."""
    job = store_site_posting(conn, posting, search)
    if job["status"] not in (None, "pending_review"):
        return _ALREADY.get(job["status"], "Already prepared: it is in the list of earlier applications.")

    llm, context = run_client(conn, settings, run)
    resume = load_site_resume(settings, run.resume_key)
    profile = with_job_skills(search, posting)
    matcher = Matcher(profile)
    description = job["description_md"] or ""
    if before.get("keywords") is None:  # kept from an earlier attempt or round, so it is paid for once
        room = MAX_JD_CHARS if context is None else max(1500, int((context - ANSWER_TOKENS - 900) * CHARS_PER_TOKEN))
        try:
            keywords = find_keywords(llm, matcher, title=posting.title, description=description, listed=posting.skills, max_chars=min(MAX_JD_CHARS, room))
        except LLMOutputError:  # the words the site found by code are still there
            keywords = [JobKeyword(term=s, must=True) for s in posting.skills if matcher.shows(s, description)]
        before = {**before, "keywords": [k.model_dump() for k in keywords]}
        _note(conn, run.id, position, before, "Reading what the job asks for.")
    keywords = [JobKeyword.model_validate(k) for k in before["keywords"]]

    answers = load_confirmed(conn, resume.facts)
    resume = replace(resume, facts=with_confirmed(resume.facts, answers, run.profile.skills, keywords, matcher))
    prepared = _resume_for(conn, llm, settings, profile, matcher, resume, keywords, posting, description, run, position, before, context)
    if isinstance(prepared, str):
        return prepared
    if isinstance(prepared, list):
        more = f" ({len(prepared)} in all)" if len(prepared) > MAX_SKILL_QUESTIONS else ""
        conn.execute("UPDATE auto_run_jobs SET state = 'asking', reason = %s, updated_at = now() WHERE run_id = %s AND position = %s",
                     (f"The job asks for things your resume does not show{more}.", run.id, position))
        return None
    return _save(conn, run, position, posting, job, prepared, llm.model)


def _resume_for(conn: psycopg.Connection, llm: LLMClient, settings: Settings, profile: SearchProfile, matcher: Matcher, resume: SiteResume,
                keywords: list[JobKeyword], posting: SitePosting, description: str, run: Run, position: int, before: dict[str, Any],
                context: int | None) -> Prepared | list[str] | str:
    """The refined resume, or the skills to ask about first, or why there is no resume at all."""
    facts = resume.facts
    start = unchanged_content(facts)
    first = score_resume({**start, "skill_groups": [g for g in start["skill_groups"] if g["category"] != "Additional"], "additional": []},
                         facts, keywords, posting.title, matcher)
    before = {"before": first.score, **before}
    best, content, rounds, problems = first, None, 0, []
    note = "Your resume is used as it is: this AI model could not copy it word for word."
    if resume.can_tailor:
        def progress(number: int, score: int) -> None:
            _note(conn, run.id, position, {**before, "score": score, "rounds": number}, f"Refining your resume, round {number}: {score} of 100.")

        room = MAX_JD_CHARS if context is None else max(1200, int((context - ANSWER_TOKENS - 2600) * CHARS_PER_TOKEN) - len(facts.all_text()) * 2)
        _note(conn, run.id, position, before, f"Refining your resume. It starts at {first.score} of 100.")
        # When the budget runs out here, finish this job with the best resume so far. The next job ends the run.
        refined = refine(llm, facts, profile, matcher, keywords, start, title=posting.title, company=posting.company,
                         description=description[:min(MAX_JD_CHARS, room)], on_round=progress, stop_on=RunOver)
        content, best, rounds, problems = refined.content, refined.report, refined.rounds, refined.problems
        note = (f"Resume refined to {best.score} of 100 in {rounds} round{'s' if rounds != 1 else ''}. {refined.note}" if content
                else "Your resume is used as it is: " + (refined.note or "every tailored version failed Nana's truth checks.")).strip()
    ats = {**before, **best.as_dict(), "rounds": rounds}
    open_skills = [t for t in _unsupported(best, keywords) if key(t) not in load_confirmed(conn, facts)]
    if content is not None and best.score < TARGET and open_skills:
        _note(conn, run.id, position, {**ats, "ask": [{"skill": t, "key": key(t)} for t in open_skills[:MAX_SKILL_QUESTIONS]]}, None)
        return open_skills
    ats["ask"] = []
    if content is not None and best.score < TARGET:
        note += f" {_why_below(best, facts)}"

    folder = settings.output_dir / "resumes" / f"{str(run.id)[:8]}-{position}"
    path = folder / pdf_filename(facts.contact.name, posting.company, posting.title, 1)
    names = [k.term for k in keywords]
    report = {**ValidationReport(problems=problems if content is None else [], job_keywords=names, covered_before=first.covered,
                                 covered_after=best.covered, attempts=rounds).as_dict(), "note": note, "ats": ats}
    if content is None:
        report.update(ok=True, problems=[], covered_after=first.covered)
        content = start
        if resume.original_pdf:
            folder.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(resume.original_pdf, path)
            return Prepared(content, report, path, note, ats, best.score)
    if settings.resume_render_pdf:
        try:
            render_pdf(resume_html(content, facts.contact), path)
        except Exception as exc:  # noqa: BLE001  no browser, or it crashed: the job is skipped with a reason
            log.warning("go with AI: could not render the resume: %s", exc)
            return "Nana could not make a resume PDF for this job. Is Microsoft Edge or Chrome installed?"
    return Prepared(content, report, path, note, ats, best.score)


def _unsupported(report: AtsReport, keywords: list[JobKeyword]) -> list[str]:
    """What is still missing, required things first."""
    must = {k.term for k in keywords if k.must}
    return sorted(report.missing, key=lambda term: term not in must)


def _why_below(report: AtsReport, facts: Any) -> str:
    reasons = [f"you have not used {', '.join(report.missing[:5])}"] if report.missing else []
    reasons += [f"your resume has no {what}" for what, there in (("phone number", facts.contact.phone), ("email", facts.contact.email)) if not there]
    return f"That is as high as it can honestly go: {' and '.join(reasons)}." if reasons else ""


def _note(conn: psycopg.Connection, run_id: UUID, position: int, ats: dict[str, Any], reason: str | None) -> None:
    conn.execute("UPDATE auto_run_jobs SET ats = %s, reason = %s, updated_at = now() WHERE run_id = %s AND position = %s", (Jsonb(ats), reason, run_id, position))


def unchanged_content(facts: Any) -> dict[str, Any]:
    """The review screen's view of the resume with nothing reworded, reordered or dropped."""
    draft = TailorDraft(summary=facts.summary, skills_first=[], entries=[
        {"entry_id": e.id, "bullets": [{"source_id": b.id, "text": b.text} for g in e.groups for b in g.bullets]} for e in facts.entries])  # type: ignore[list-item]
    return build_content(draft, facts)


def with_job_skills(search: SearchProfile, posting: SitePosting) -> SearchProfile:
    """Teach the checks this job's skills and their other spellings: those are the words a model is most tempted to add."""
    known = {t.name.lower() for t in search.terms}
    extra = [Term(name=s, patterns=[re.escape(w) for w in dict.fromkeys([s, *posting.wording.get(s, [])]) if w.strip()], weight=1)
             for s in dict.fromkeys(posting.skills) if s.strip() and s.lower() not in known]
    return search.model_copy(update={"terms": [*search.terms, *extra]})


def _save(conn: psycopg.Connection, run: Run, position: int, posting: SitePosting, job: dict[str, Any], prepared: Prepared,
          model: str) -> str | None:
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
        move_application(conn, app["id"], ("pending_review",), "approved", {**trail, "ats": prepared.score})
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
        enqueue(conn, "outreach.draft", {"application_id": str(app["id"]), "auto": True}, idempotency_key=f"outreach.draft:{app['id']}:auto:{run.id}", priority=EMAIL_PRIORITY)
        conn.execute("UPDATE auto_run_jobs SET state = 'prepared', reason = %s, ats = %s, application_id = %s, updated_at = now() WHERE run_id = %s AND position = %s",
                     (prepared.note, Jsonb(prepared.ats), app["id"], run.id, position))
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

def _next(conn: psycopg.Connection, settings: Settings, run: Run, *, forms_done: bool = False) -> None:
    """Queue the next waiting job, or end the run once its last form and email are done (both may still need the AI)."""
    with conn.transaction():
        # The site can add work (answers to a job's questions) at any moment: it locks this same row first.
        conn.execute("SELECT 1 FROM auto_runs WHERE id = %s FOR UPDATE", (run.id,))
        counts = conn.execute(
            """SELECT count(*) FILTER (WHERE state IN ('prepared', 'asking')) AS used,
                      min(position) FILTER (WHERE state IN ('waiting', 'working') AND round > 0) AS answered,
                      min(position) FILTER (WHERE state IN ('waiting', 'working')) AS upcoming
               FROM auto_run_jobs WHERE run_id = %s""", (run.id,)
        ).fetchone()
        full = counts["used"] >= run.max_jobs
        upcoming = counts["answered"] or (None if full else counts["upcoming"])  # an answered job was counted before
        if upcoming is not None:
            queue_job(conn, run.id, upcoming)
            return
        if counts["used"] and not forms_done:
            # The worker takes one task at a time, highest priority first: by the time it gets here, they are done.
            enqueue(conn, "auto.finish", {"run_id": str(run.id)}, priority=FINISH_PRIORITY)
            return
        _finish(conn, settings, run, "That is your limit for one run." if full else "Every job has been checked.")


def queue_job(conn: psycopg.Connection, run_id: UUID, position: int) -> None:
    number = conn.execute("SELECT round FROM auto_run_jobs WHERE run_id = %s AND position = %s", (run_id, position)).fetchone()["round"]
    enqueue(conn, "auto.job", {"run_id": str(run_id), "position": position}, idempotency_key=f"auto.job:{run_id}:{position}:{number}")


def finish_run(conn: psycopg.Connection, settings: Settings, run_id: UUID | str) -> None:
    """The forms and emails of the last job are done, so the run can end, unless you gave it more to do meanwhile."""
    run = load_run(conn, run_id)
    if run is not None and run.status == "running":
        _next(conn, settings, run, forms_done=True)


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
        return "The AI model did not answer in time. Choose another or a faster model in AI settings, then press Go with AI again."
    if isinstance(exc, (openai.APIConnectionError, anthropic.APIConnectionError)):
        return "Nana could not reach the AI model. If it runs on this computer, check that its window is still open."
    if isinstance(exc, (openai.NotFoundError, anthropic.NotFoundError)):
        return "The AI provider does not know that model. Pick another one in AI settings."
    code = getattr(exc, "status_code", None)
    return f"The AI provider could not answer{f' (error {code})' if code else ''}. Press Test connection in AI settings."


def _short(items: list[str], prefix: str = "") -> str | None:
    text = "; ".join(i.strip().rstrip(".") for i in items[:2] if i.strip())
    return f"{prefix}{text[:220]}." if text else None
