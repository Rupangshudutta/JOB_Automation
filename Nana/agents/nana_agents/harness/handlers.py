"""Task handlers: one function per task type in contracts/task-types.json."""
from __future__ import annotations

import json
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from nana_agents.applications import move_application
from nana_agents.apply.fill import fill_application, finish
from nana_agents.auto.resume import load_site_resume
from nana_agents.apply.suggest import suggest_answers
from nana_agents.auto.confirmed import load_confirmed, with_confirmed
from nana_agents.auto.run import RunFailed, RunOver, load_run, run_client, run_settings
from nana_agents.auto.steps import SitePosting, finish_run, run_job, start_run, with_job_skills
from nana_agents.config import Settings
from nana_agents.errors import LLMOutputError, PermanentError, SourceBlocked, SourceError
from nana_agents.harness.queue import Task
from nana_agents.llm.client import LLMClient, make_client
from nana_agents.llm.fit import score_job
from nana_agents.outreach.draft import draft_for_application
from nana_agents.outreach.hunter import HunterError, find_hr_contact
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.pipeline.store import StoreStats, high_water, record_source_state, save_match, store_postings
from nana_agents.profile import SearchProfile
from nana_agents.scouts import ats, feeds
from nana_agents.scouts.base import PoliteClient, ScoutResult
from nana_agents.tailoring.ats import JobKeyword, Matcher
from nana_agents.tailoring.facts import FactStore, load_facts
from nana_agents.tailoring.render import pdf_filename, render_pdf, resume_html
from nana_agents.tailoring.tailor import ValidationReport, tailor

log = logging.getLogger(__name__)


@dataclass
class TaskContext:
    conn: psycopg.Connection
    task: Task
    settings: Settings
    profile: SearchProfile
    scorer: KeywordScorer
    http: PoliteClient
    _llm: LLMClient | None = field(default=None, repr=False)

    @property
    def llm(self) -> LLMClient:
        if self._llm is None:
            self._llm = make_client(self.settings)
        return self._llm


Handler = Callable[[TaskContext], None]


def run_scout(ctx: TaskContext, source_key: str, fetch: Callable[[], ScoutResult], *, company_id: UUID | None = None) -> StoreStats:
    """Shared flow for every discovery task: fetch, store, and record how the source behaved."""
    try:
        result = fetch()
    except SourceBlocked as exc:
        record_source_state(ctx.conn, source_key, status="blocked", error=str(exc))
        raise
    except (SourceError, PermanentError) as exc:
        record_source_state(ctx.conn, source_key, status="error", error=str(exc))
        raise

    stats = store_postings(
        ctx.conn,
        result.postings,
        profile=ctx.profile,
        scorer=ctx.scorer,
        llm_enabled=ctx.settings.llm_enabled,
        llm_min_keyword_score=ctx.settings.llm_min_keyword_score,
        company_id=company_id,
    )
    newest: datetime | None = max((p.posted_at for p in result.postings if p.posted_at), default=None)
    record_source_state(
        ctx.conn,
        source_key,
        status="ok" if result.postings else "empty",
        item_count=len(result.postings),
        error=f"{result.skipped} items skipped (missing title, company or link)" if result.skipped else None,
        high_water_at=newest,
    )
    log.info("%s: %d pages, %s", source_key, result.pages, stats.summary())
    return stats


def handle_himalayas(ctx: TaskContext) -> None:
    since = high_water(ctx.conn, "himalayas")
    run_scout(ctx, "himalayas", lambda: feeds.fetch_himalayas_feed(ctx.http, high_water=since, max_pages=ctx.settings.himalayas_max_pages))


def handle_himalayas_search(ctx: TaskContext) -> None:
    run_scout(ctx, "himalayas_search", lambda: feeds.fetch_himalayas_search(ctx.http, ctx.profile.search_queries))


def handle_remoteok(ctx: TaskContext) -> None:
    run_scout(ctx, "remoteok", lambda: feeds.fetch_remoteok(ctx.http))


def handle_wwr(ctx: TaskContext) -> None:
    run_scout(ctx, "weworkremotely", lambda: feeds.fetch_wwr(ctx.http))


def handle_remotive(ctx: TaskContext) -> None:
    run_scout(ctx, "remotive", lambda: feeds.fetch_remotive(ctx.http))


def handle_ats(ctx: TaskContext) -> None:
    company_id = ctx.task.payload.get("company_id")
    row = ctx.conn.execute(
        "SELECT id, name, ats_type, ats_slug, active FROM companies WHERE id = %s", (company_id,)
    ).fetchone() if company_id else None
    if row is None:
        raise PermanentError(f"discover.ats: company {company_id!r} not found")
    if not row["active"] or not row["ats_type"] or not row["ats_slug"]:
        log.info("discover.ats: skipping %s (inactive or no ATS board)", row["name"])
        return
    run_scout(
        ctx,
        f"{row['ats_type']}:{row['ats_slug']}",
        lambda: ats.fetch_board(ctx.http, row["ats_type"], row["ats_slug"], row["name"]),
        company_id=row["id"],
    )
    ctx.conn.execute("UPDATE companies SET last_crawled_at = now() WHERE id = %s", (row["id"],))


def handle_score_llm(ctx: TaskContext) -> None:
    job_id = ctx.task.payload.get("job_id")
    version = ctx.task.payload.get("profile_version")
    job = ctx.conn.execute(
        "SELECT id, title, company_name, location, description_md FROM jobs WHERE id = %s", (job_id,)
    ).fetchone() if job_id else None
    if job is None:
        raise PermanentError(f"score.llm: job {job_id!r} not found")
    if version != ctx.profile.profile_version:
        log.info("score.llm: skipping job %s, scored for profile v%s but current is v%s", job_id, version, ctx.profile.profile_version)
        return
    # The read above ran in autocommit mode, so no transaction stays open during the slow LLM call.
    profile_summary = ctx.settings.profile_summary_path.read_text(encoding="utf-8")
    fit = score_job(
        ctx.llm,
        profile_summary,
        title=job["title"],
        company=job["company_name"],
        location=job["location"],
        description_md=job["description_md"] or "",
    )
    save_match(ctx.conn, job["id"], ctx.profile.profile_version, f"llm:{ctx.llm.model}", fit.score, fit.model_dump())
    log.info("score.llm: %s @ %s scored %d", job["title"], job["company_name"], fit.score)


def facts_for(ctx: TaskContext, application_id: str, task: str) -> FactStore:
    """The resume behind one application: the one given on the site for a Go with AI run, else your imported resume."""
    row = ctx.conn.execute(
        "SELECT r.resume_key FROM applications a JOIN auto_runs r ON r.id = a.auto_run_id WHERE a.id = %s", (application_id,)
    ).fetchone()
    if row is not None:
        return load_site_resume(ctx.settings, row["resume_key"]).facts
    if not ctx.settings.resume_master_path.exists():
        raise PermanentError(f"{task}: no fact store yet. Run `uv run nana resume import` in agents/, then try again.")
    return load_facts(ctx.settings.resume_master_path)


def handle_tailor_resume(ctx: TaskContext) -> None:
    """Approved job -> tailored, validated resume draft (+ PDF) waiting for your review."""
    app_id = ctx.task.payload.get("application_id")
    row = ctx.conn.execute(
        """SELECT a.id, a.status, j.title, j.company_name, j.description_md
           FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = %s""",
        (app_id,),
    ).fetchone() if app_id else None
    if row is None:
        raise PermanentError(f"tailor.resume: application {app_id!r} not found")
    if row["status"] not in ("approved", "tailoring"):
        log.info("tailor.resume: skipping %s @ %s (status is now %s)", row["title"], row["company_name"], row["status"])
        return
    facts = facts_for(ctx, app_id, "tailor.resume")
    move_application(ctx.conn, row["id"], ("approved",), "tailoring", {"task_id": str(ctx.task.id)})

    try:
        content, report = tailor(ctx.llm, facts, ctx.profile, title=row["title"], company=row["company_name"],
                                 description_md=row["description_md"] or "")
    except LLMOutputError as exc:  # the model never produced valid JSON: show it as a failed draft, do not loop
        content, report = None, ValidationReport(problems=[str(exc)])
    except Exception as exc:
        if ctx.task.attempts < ctx.task.max_attempts:
            raise  # e.g. a rate limit or timeout: the queue retries with back-off
        # Last attempt: record why, so the job reaches review with a Regenerate button instead of staying stuck.
        content, report = None, ValidationReport(
            problems=[f"The LLM could not be reached after {ctx.task.attempts} attempts ({type(exc).__name__}: {str(exc)[:300]}). "
                      "Check the LLM settings or quota, then click Regenerate."]
        )

    version = ctx.conn.execute(
        "SELECT COALESCE(max(version), 0) + 1 AS v FROM resume_versions WHERE application_id = %s", (row["id"],)
    ).fetchone()["v"]
    pdf_path = None
    if content is not None and ctx.settings.resume_render_pdf:
        path = ctx.settings.output_dir / "resumes" / pdf_filename(facts.contact.name, row["company_name"], row["title"], version)
        pdf_path = str(render_pdf(resume_html(content, facts.contact), path))

    with ctx.conn.transaction():
        ctx.conn.execute(
            """INSERT INTO resume_versions (application_id, version, status, content, report, pdf_path, model)
               VALUES (%s, %s, %s, %s, %s, %s, %s)""",
            (row["id"], version, "draft" if content is not None else "failed",
             Jsonb(content) if content is not None else None, Jsonb(report.as_dict()), pdf_path, ctx.llm.model),
        )
        move_application(ctx.conn, row["id"], ("tailoring",), "resume_review", {"version": version, "ok": report.ok})
    log.info("tailor.resume: %s @ %s -> v%d %s%s", row["title"], row["company_name"], version,
             "passed the checks" if report.ok else "FAILED the checks: " + "; ".join(report.problems[:3]),
             f", PDF {pdf_path}" if pdf_path else "")


def handle_outreach_draft(ctx: TaskContext) -> None:
    """Approved resume -> look for a contact email in the posting -> draft an email you send yourself."""
    app_id = ctx.task.payload.get("application_id")
    if not app_id:
        raise PermanentError("outreach.draft: payload has no application_id")
    if ctx.task.payload.get("auto"):
        return _draft_in_run(ctx, app_id)
    facts = facts_for(ctx, app_id, "outreach.draft")
    outcome = draft_for_application(ctx.conn, ctx.llm, facts, ctx.profile, app_id, ctx.llm.model)
    log.info("outreach.draft: application %s: %s", app_id, outcome)


@dataclass(frozen=True)
class RunWork:
    """What a Go with AI run knows about one of its applications."""

    run_id: UUID
    title: str
    company: str
    description: str
    facts: FactStore
    profile: SearchProfile
    llm: LLMClient | None  # None once the run is over: its key is gone and its budget closed
    hunter_key: str


def run_work(ctx: TaskContext, application_id: str) -> RunWork | None:
    row = ctx.conn.execute(
        """SELECT a.auto_run_id, r.posting, r.ats, j.title, j.company_name, j.description_md
           FROM applications a JOIN jobs j ON j.id = a.job_id
           JOIN auto_run_jobs r ON r.application_id = a.id AND r.run_id = a.auto_run_id WHERE a.id = %s""", (application_id,)
    ).fetchone()
    run = load_run(ctx.conn, row["auto_run_id"]) if row else None
    if row is None or run is None:
        return None
    profile = with_job_skills(ctx.profile, SitePosting.model_validate(row["posting"]))
    keywords = [JobKeyword.model_validate(k) for k in (row["ats"] or {}).get("keywords", [])]
    facts = load_site_resume(ctx.settings, run.resume_key).facts
    facts = with_confirmed(facts, load_confirmed(ctx.conn, facts), run.profile.skills, keywords, Matcher(profile))
    llm, hunter_key = None, ""
    if run.status == "running":
        try:
            llm, hunter_key = run_client(ctx.conn, ctx.settings, run)[0], run_settings(ctx.settings, run).hunter_key
        except RunFailed as exc:
            log.warning("%s", exc)
    return RunWork(run.id, row["title"], row["company_name"], row["description_md"] or "", facts, profile, llm, hunter_key)


class _QuietAI:
    """The run's AI for the extras (an email, suggested answers): a problem there never costs the application itself."""

    model = "template"

    def __init__(self, llm: LLMClient | None) -> None:
        self._llm = llm
        if llm is not None:
            self.model = llm.model

    def complete_json(self, system: str, user: str, schema: type) -> object:
        if self._llm is None:
            raise LLMOutputError("the run is over")
        try:
            return self._llm.complete_json(system, user, schema)
        except LLMOutputError:
            raise
        except Exception as exc:  # noqa: BLE001  the budget, the network, the provider
            log.warning("go with AI: going on without the AI: %s", type(exc).__name__)
            raise LLMOutputError(str(exc) if isinstance(exc, RunOver) else type(exc).__name__) from exc


def _draft_in_run(ctx: TaskContext, application_id: str) -> None:
    work = run_work(ctx, application_id)
    if work is None or _run_was_stopped(ctx, application_id):
        return
    problem: list[str] = []

    def look_up(company: str):  # noqa: ANN202
        if not work.hunter_key:
            return None
        try:
            return find_hr_contact(work.hunter_key, company)
        except HunterError as exc:
            problem.append(str(exc))
            return None

    ai = _QuietAI(work.llm)
    outcome = draft_for_application(ctx.conn, ai, work.facts, work.profile, application_id, ai.model, look_up=look_up, without_address=True)
    note = " ".join([outcome[0].upper() + outcome[1:] + ".", *problem])
    ctx.conn.execute("UPDATE auto_run_jobs SET email_note = %s WHERE application_id = %s AND run_id = %s", (note, application_id, work.run_id))
    log.info("outreach.draft: application %s: %s", application_id, note)


def handle_apply_fill(ctx: TaskContext) -> None:
    """Ready to apply -> fill the employer's form in Nana's browser window and stop before Submit."""
    app_id = ctx.task.payload.get("application_id")
    if not app_id:
        raise PermanentError("apply.fill: payload has no application_id")
    if ctx.task.payload.get("auto") and _run_was_stopped(ctx, app_id):
        finish(ctx.conn, app_id, None, "", "manual_required", {
            "reason": "You stopped the Go with AI run before Nana filled this form. Click Fill again to fill it now.", "fields": []})
        return
    work = run_work(ctx, app_id)
    facts = work.facts if work else facts_for(ctx, app_id, "apply.fill")

    def suggest(asks):  # noqa: ANN001, ANN202
        assert work is not None
        try:
            return suggest_answers(ctx.conn, asks, company=work.company, title=work.title, description=work.description,
                                   facts=work.facts, profile=work.profile, llm=_QuietAI(work.llm) if work.llm else None)
        except LLMOutputError as exc:  # the questions are asked without the AI's suggestions
            log.info("apply.fill: no suggestions: %s", exc)
            return suggest_answers(ctx.conn, asks, company=work.company, title=work.title, description=work.description,
                                   facts=work.facts, profile=work.profile, llm=None)

    try:
        outcome = fill_application(ctx.conn, ctx.settings, facts, app_id, suggest=suggest if work else None)
    except PermanentError:
        raise
    except Exception as exc:
        if ctx.task.attempts < ctx.task.max_attempts:
            raise  # e.g. a page that loaded too slowly: the queue retries with back-off
        outcome = finish(ctx.conn, app_id, None, "", "manual_required", {
            "reason": f"Nana could not fill the form after {ctx.task.attempts} attempts ({type(exc).__name__}: "
                      f"{str(exc).splitlines()[0][:300] if str(exc) else ''}). Click Fill again, or apply yourself.",
            "fields": []})
    log.info("apply.fill: application %s: %s", app_id, outcome)


def _run_was_stopped(ctx: TaskContext, application_id: str) -> bool:
    return ctx.conn.execute(
        "SELECT 1 FROM applications a JOIN auto_runs r ON r.id = a.auto_run_id WHERE a.id = %s AND r.status = 'stopped'", (application_id,)
    ).fetchone() is not None


def handle_auto_start(ctx: TaskContext) -> None:
    """Go with AI, step 1: read the resume given on the site."""
    start_run(ctx.conn, ctx.settings, _run_id(ctx), last_attempt=ctx.task.attempts >= ctx.task.max_attempts)


def handle_auto_job(ctx: TaskContext) -> None:
    """Go with AI, step 2: one job, from its keywords to a queued form."""
    position = ctx.task.payload.get("position")
    if not isinstance(position, int):
        raise PermanentError("auto.job: payload has no position")
    run_job(ctx.conn, ctx.settings, ctx.profile, _run_id(ctx), position, last_attempt=ctx.task.attempts >= ctx.task.max_attempts)


def handle_auto_finish(ctx: TaskContext) -> None:
    """Go with AI, last step: the forms and emails are done, so close the run and forget its key."""
    finish_run(ctx.conn, ctx.settings, _run_id(ctx))


def _run_id(ctx: TaskContext) -> str:
    run_id = ctx.task.payload.get("run_id")
    if not run_id:
        raise PermanentError(f"{ctx.task.type}: payload has no run_id")
    return run_id


HANDLERS: dict[str, Handler] = {
    "discover.himalayas": handle_himalayas,
    "discover.himalayas_search": handle_himalayas_search,
    "discover.remoteok": handle_remoteok,
    "discover.wwr": handle_wwr,
    "discover.remotive": handle_remotive,
    "discover.ats": handle_ats,
    "score.llm": handle_score_llm,
    "tailor.resume": handle_tailor_resume,
    "outreach.draft": handle_outreach_draft,
    "apply.fill": handle_apply_fill,
    "auto.start": handle_auto_start,
    "auto.job": handle_auto_job,
    "auto.finish": handle_auto_finish,
}


def check_contract(contract_path: Path, handlers: dict[str, Handler] = HANDLERS) -> None:
    """Fail fast if Node and Python disagree on task types (a typo would leave tasks queued forever)."""
    declared = set(json.loads(contract_path.read_text(encoding="utf-8"))["taskTypes"])
    missing, extra = declared - set(handlers), set(handlers) - declared
    if missing or extra:
        raise RuntimeError(f"task contract mismatch: no handler for {sorted(missing)}; not in contract: {sorted(extra)}")
