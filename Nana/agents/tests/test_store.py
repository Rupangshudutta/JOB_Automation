"""Storing postings: dedupe, filters, scores, follow-up tasks and source status (needs NANA_TEST_DATABASE_URL)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import httpx
import pytest

from conftest import fixture_json, make_settings
from nana_agents.errors import PermanentError, SourceBlocked
from nana_agents.harness.handlers import TaskContext, handle_ats, run_scout
from nana_agents.harness.queue import Task
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.pipeline.store import high_water, record_source_state, rescore_jobs, store_postings
from nana_agents.scouts import feeds
from nana_agents.scouts.base import JobPosting, PoliteClient, ScoutResult


def _store(db, profile, postings, *, llm_enabled=False):
    return store_postings(
        db, postings, profile=profile, scorer=KeywordScorer(profile), llm_enabled=llm_enabled, llm_min_keyword_score=40
    )


def _posting(**overrides) -> JobPosting:
    values = {
        "source": "test",
        "url": "https://example.com/jobs/1",
        "title": "Salesforce Developer",
        "company_name": "Acme",
        "location": "India",
        "description_html": "<p>Apex, LWC and SOQL. 2+ years of experience.</p>",
    }
    values.update(overrides)
    return JobPosting(**values)


def _ctx(db, profile, payload=None) -> TaskContext:
    no_network = PoliteClient(
        "Nana-test", min_interval_s=0, transport=httpx.MockTransport(lambda _r: httpx.Response(500)), sleep=lambda _s: None
    )
    task = Task(id=uuid4(), type="discover.test", payload=payload or {}, attempts=1, max_attempts=5)
    return TaskContext(
        conn=db, task=task, settings=make_settings(), profile=profile, scorer=KeywordScorer(profile), http=no_network
    )


def _count(db, sql: str) -> int:
    return db.execute(f"SELECT count(*) AS n FROM {sql}").fetchone()["n"]


def test_running_a_source_twice_stores_each_job_once(db, profile):
    postings = feeds.parse_himalayas(fixture_json("himalayas_search.json")["jobs"]).postings
    first = _store(db, profile, postings)
    second = _store(db, profile, postings)
    assert (first.new, first.seen_again) == (3, 0)
    assert (second.new, second.seen_again) == (0, 3)
    assert _count(db, "jobs") == 3
    assert _count(db, "job_matches WHERE scorer = 'keyword-v1'") == 3


def test_filtered_jobs_are_kept_with_the_reason(db, profile):
    no_relevance = profile.model_copy(update={"min_keyword_score": 0})  # this test is about the other filters
    _store(db, no_relevance, feeds.parse_himalayas(fixture_json("himalayas_search.json")["jobs"]).postings)
    rows = {row["title"]: row for row in db.execute("SELECT title, filtered_out, location_eligibility FROM jobs")}
    assert rows["Team Lead - Salesforce"]["filtered_out"] == "title: 'Lead'"
    assert rows["Salesforce Senior/ Director Technical Architect, FINS/LSC"]["location_eligibility"] == "ineligible"
    unknown = rows["Web Developer: WordPress & HubSpot (U.S. Based, Remote Contractor)"]
    assert unknown["filtered_out"] is None and unknown["location_eligibility"] == "unknown"


def test_same_job_from_two_sources_is_linked_as_a_duplicate(db, profile):
    stats = _store(
        db,
        profile,
        [
            _posting(source="remoteok", url="https://remoteok.com/remote-jobs/1"),
            _posting(source="weworkremotely", url="https://weworkremotely.com/x", company_name="ACME", title="Salesforce developer!"),
        ],
    )
    by_source = {row["source"]: row for row in db.execute("SELECT id, source, duplicate_of FROM jobs")}
    assert by_source["remoteok"]["duplicate_of"] is None
    assert by_source["weworkremotely"]["duplicate_of"] == by_source["remoteok"]["id"]
    assert stats.duplicates == 1


def test_only_promising_unfiltered_jobs_are_sent_to_the_llm(db, profile):
    postings = [
        _posting(url="https://example.com/jobs/fit"),  # Salesforce in the title, plus Apex, LWC, SOQL: keyword score 62
        _posting(url="https://example.com/jobs/senior", title="Senior Salesforce Developer"),  # filtered by title
        _posting(url="https://example.com/jobs/writer", title="Content Writer", description_html="<p>Write blog posts.</p>"),
    ]
    stats = _store(db, profile, postings, llm_enabled=True)
    tasks = db.execute("SELECT type, payload, idempotency_key FROM tasks").fetchall()
    assert stats.llm_enqueued == 1 and len(tasks) == 1
    assert tasks[0]["type"] == "score.llm" and tasks[0]["payload"]["profile_version"] == profile.profile_version

    assert _store(db, profile, postings, llm_enabled=True).llm_enqueued == 0  # seen again: no second LLM call
    assert _count(db, "tasks") == 1


def test_jobs_matching_too_few_skills_are_filtered_as_not_relevant(db, profile):
    strict = profile.model_copy(update={"min_keyword_score": 15})
    _store(db, strict, [
        _posting(url="https://example.com/jobs/fit"),
        _posting(url="https://example.com/jobs/nurse", title="Registered Nurse", description_html="<p>Care for patients.</p>"),
    ])
    rows = {row["title"]: row["filtered_out"] for row in db.execute("SELECT title, filtered_out FROM jobs")}
    assert rows["Salesforce Developer"] is None
    assert rows["Registered Nurse"] == "relevance: keyword score 0 is below 15"
    assert _count(db, "job_matches WHERE scorer = 'keyword-v1'") == 2  # filtered jobs still keep their score


def test_rescore_applies_a_changed_profile_to_stored_jobs(db, profile):
    loose = profile.model_copy(update={"min_keyword_score": 0})
    _store(db, loose, [
        _posting(url="https://example.com/jobs/fit"),
        _posting(url="https://example.com/jobs/writer", title="Content Writer", description_html="<p>Write blog posts.</p>"),
    ])
    strict = profile.model_copy(update={"min_keyword_score": 15})

    preview = rescore_jobs(db, profile=strict, scorer=KeywordScorer(strict), llm_enabled=True, llm_min_keyword_score=40, dry_run=True)
    assert (preview.checked, preview.newly_filtered, preview.newly_shown) == (2, 1, 0)
    assert _count(db, "jobs WHERE filtered_out IS NOT NULL") == 0  # a dry run saves nothing
    assert _count(db, "tasks") == 0

    stats = rescore_jobs(db, profile=strict, scorer=KeywordScorer(strict), llm_enabled=True, llm_min_keyword_score=40)
    assert (stats.newly_filtered, stats.llm_enqueued) == (1, 1)  # the writer leaves review; the fit job gets an LLM score
    assert db.execute("SELECT filtered_out FROM jobs WHERE title = 'Content Writer'").fetchone()["filtered_out"].startswith("relevance:")

    back = rescore_jobs(db, profile=loose, scorer=KeywordScorer(loose), llm_enabled=True, llm_min_keyword_score=40)
    assert (back.newly_shown, back.llm_enqueued) == (1, 0)  # lowering the bar brings it back; no second LLM call
    assert _count(db, "tasks") == 1


def test_llm_scoring_off_enqueues_nothing(db, profile):
    assert _store(db, profile, [_posting()], llm_enabled=False).llm_enqueued == 0
    assert _count(db, "tasks") == 0


def test_high_water_mark_never_moves_backwards(db):
    newest = datetime(2026, 11, 6, 10, tzinfo=timezone.utc)
    record_source_state(db, "himalayas", status="ok", high_water_at=newest)
    record_source_state(db, "himalayas", status="ok", high_water_at=newest - timedelta(days=1))
    record_source_state(db, "himalayas", status="empty", high_water_at=None)
    assert high_water(db, "himalayas") == newest


def test_blocked_source_is_recorded_as_blocked_not_as_empty(db, profile):
    def fetch() -> ScoutResult:
        raise SourceBlocked("remoteok answered 403")

    with pytest.raises(SourceBlocked):
        run_scout(_ctx(db, profile), "remoteok", fetch)
    state = db.execute("SELECT last_status, last_error FROM source_state WHERE source = 'remoteok'").fetchone()
    assert state["last_status"] == "blocked" and "403" in state["last_error"]


def test_source_with_no_postings_is_recorded_as_empty(db, profile):
    run_scout(_ctx(db, profile), "remotive", lambda: ScoutResult(postings=[], skipped=2))
    state = db.execute("SELECT last_status, last_item_count, last_error FROM source_state WHERE source = 'remotive'").fetchone()
    assert state["last_status"] == "empty" and state["last_item_count"] == 0
    assert "2 items skipped" in state["last_error"]


def test_ats_task_for_a_missing_company_fails_permanently(db, profile):
    with pytest.raises(PermanentError):
        handle_ats(_ctx(db, profile, {"company_id": str(uuid4())}))
