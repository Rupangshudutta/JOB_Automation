"""Tailoring: the code validator enforces every truth rule, and the task moves the application safely."""
from __future__ import annotations

from datetime import date
from uuid import uuid4

import httpx
import pytest

from conftest import make_settings
from nana_agents.harness.handlers import TaskContext, handle_tailor_resume
from nana_agents.harness.queue import Task
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.scouts.base import PoliteClient
from nana_agents.tailoring.facts import Bullet, Contact, Entry, FactStore, Group, SkillGroup, save_facts
from nana_agents.tailoring.tailor import TailorDraft, build_content, tailor, validate

FACTS = FactStore(
    contact=Contact(name="Asha Rao", email="asha@example.com"),
    headline="Salesforce Developer",
    summary="Salesforce Developer with over a year of experience in Apex and LWC.",
    skill_groups=[SkillGroup(category="Salesforce", skills=["Apex", "LWC", "SOQL"]),
                  SkillGroup(category="Web", skills=["TypeScript", "Angular"])],
    entries=[
        Entry(id="j1", kind="job", title="Salesforce Developer", organization="Acme", start="2025-09", groups=[
            Group(id="j1g1", name="Acme CPQ", bullets=[
                Bullet(id="j1g1b1", text="Built the quote approval workflow in Apex and LWC."),
                Bullet(id="j1g1b2", text="Cut PDF generation from about 12 s to 1 s."),
                Bullet(id="j1g1b3", text="Wrote SOQL queries within governor limits."),
            ]),
        ]),
        Entry(id="p2", kind="project", title="Side Project", groups=[
            Group(id="p2g1", bullets=[Bullet(id="p2g1b1", text="Built an Angular and TypeScript app.")]),
        ]),
    ],
)
TODAY = date(2026, 11, 9)


def _draft(**overrides) -> TailorDraft:
    values = {
        "summary": "Salesforce Developer experienced in Apex, LWC and SOQL.",
        "entries": [{"entry_id": "j1", "bullets": [
            {"source_id": "j1g1b3", "text": "Wrote efficient SOQL queries within governor limits."},
            {"source_id": "j1g1b1", "text": "Built the quote approval workflow using Apex and Lightning Web Components (LWC)."},
            {"source_id": "j1g1b2", "text": "Cut PDF generation from about 12 s to 1 s."},
        ]}],
        "skills_first": ["SOQL", "Apex"],
    }
    values.update(overrides)
    return TailorDraft.model_validate(values)


def test_a_faithful_draft_passes(profile):
    assert validate(_draft(), FACTS, profile, today=TODAY) == []


@pytest.mark.parametrize(("change", "expected"), [
    ({"summary": "Salesforce Developer with 5 years of Apex experience."}, "claims 5 years"),
    ({"summary": "Certified Platform Developer skilled in Apex."}, "Salesforce certification"),
    ({"summary": "Experienced with Salesforce CPQ (SBQQ) and Apex."}, "SBQQ"),
    ({"summary": "Salesforce Developer who knows AWS and Apex."}, "AWS"),
    ({"skills_first": ["Apex", "MuleSoft"]}, "skill 'MuleSoft' is not in your skills list"),
])
def test_invented_claims_are_rejected(profile, change, expected):
    problems = validate(_draft(**change), FACTS, profile, today=TODAY)
    assert any(expected in p for p in problems), problems


def test_a_changed_number_is_rejected(profile):
    draft = _draft(entries=[{"entry_id": "j1", "bullets": [{"source_id": "j1g1b2", "text": "Cut PDF generation from 20 s to 1 s."}]}])
    assert any("number(s) ['20']" in p for p in validate(draft, FACTS, profile, today=TODAY))


def test_a_bullet_must_point_at_a_real_bullet_of_the_same_entry(profile):
    draft = _draft(entries=[{"entry_id": "j1", "bullets": [
        {"source_id": "j1g1b9", "text": "Led a team of five."},
        {"source_id": "p2g1b1", "text": "Built an Angular and TypeScript app."},
        {"source_id": "j1g1b1", "text": "Built the approval workflow."},
        {"source_id": "j1g1b1", "text": "Built the approval workflow again."},
    ]}])
    problems = validate(draft, FACTS, profile, today=TODAY)
    assert any("j1g1b9 does not point" in p for p in problems)
    assert any("p2g1b1 does not point" in p for p in problems)
    assert any("j1g1b1 is used twice" in p for p in problems)


def test_a_job_cannot_be_hidden_but_a_project_can(profile):
    problems = validate(_draft(entries=[{"entry_id": "p2", "bullets": [{"source_id": "p2g1b1", "text": "Built an Angular app."}]}]),
                        FACTS, profile, today=TODAY)
    assert any("jobs cannot be hidden" in p for p in problems)


def test_content_keeps_your_order_and_the_source_text_for_the_diff():
    content = build_content(_draft(), FACTS)
    bullets = content["entries"][0]["groups"][0]["bullets"]
    assert [b["source_id"] for b in bullets] == ["j1g1b3", "j1g1b1", "j1g1b2"]
    assert bullets[2]["changed"] is False and bullets[0]["changed"] is True
    assert bullets[0]["source_text"] == "Wrote SOQL queries within governor limits."
    assert content["skill_groups"][0]["skills"][:2] == ["SOQL", "Apex"]
    assert "contact" not in content and "asha@example.com" not in str(content)


class StubLLM:
    model = "stub"

    def __init__(self, *drafts: TailorDraft) -> None:
        self.drafts = list(drafts)
        self.prompts: list[str] = []

    def complete_json(self, system, user, schema):
        self.prompts.append(user)
        return self.drafts.pop(0)


def test_tailor_regenerates_once_with_the_problems_and_reports_coverage(profile):
    bad = _draft(summary="Salesforce Developer who knows AWS.")
    llm = StubLLM(bad, _draft())
    content, report = tailor(llm, FACTS, profile, title="Salesforce Developer", company="X",
                             description_md="Apex, LWC, SOQL and Visualforce.")
    assert report.ok and report.attempts == 2 and content is not None
    assert "AWS" in llm.prompts[1] and "asha@example.com" not in llm.prompts[0]
    assert "Visualforce" in report.as_dict()["not_in_resume"]


def test_tailor_gives_up_after_two_bad_drafts(profile):
    bad = _draft(summary="Salesforce Developer who knows AWS.")
    content, report = tailor(StubLLM(bad, bad), FACTS, profile, title="T", company="X", description_md="Apex")
    assert content is None and not report.ok


# ---- The task, against the real database ----------------------------------------------------

def _ctx(db, profile, tmp_path, llm, application_id) -> TaskContext:
    settings = make_settings(resume_master_path=tmp_path / "facts.json", output_dir=tmp_path, resume_render_pdf=False)
    save_facts(FACTS, settings.resume_master_path)
    http = PoliteClient("t", min_interval_s=0, transport=httpx.MockTransport(lambda _r: httpx.Response(500)), sleep=lambda _s: None)
    task = Task(id=uuid4(), type="tailor.resume", payload={"application_id": str(application_id)}, attempts=1, max_attempts=5)
    return TaskContext(conn=db, task=task, settings=settings, profile=profile, scorer=KeywordScorer(profile), http=http, _llm=llm)


def _approved_application(db, status="approved"):
    job = db.execute(
        """INSERT INTO jobs (company_name, source, canonical_url, url_hash, dedupe_key, title, description_md, raw)
           VALUES ('Acme', 'test', 'https://x/1', md5('x1'), md5('x1'), 'Salesforce Developer', 'Apex and LWC', '{}') RETURNING id"""
    ).fetchone()["id"]
    return db.execute("INSERT INTO applications (job_id, status) VALUES (%s, %s) RETURNING id", (job, status)).fetchone()["id"]


def test_tailor_task_saves_a_draft_and_moves_the_application_to_review(db, profile, tmp_path):
    app_id = _approved_application(db)
    handle_tailor_resume(_ctx(db, profile, tmp_path, StubLLM(_draft()), app_id))
    version = db.execute("SELECT version, status, report FROM resume_versions WHERE application_id = %s", (app_id,)).fetchone()
    assert (version["version"], version["status"], version["report"]["ok"]) == (1, "draft", True)
    events = db.execute("SELECT from_status, to_status, actor FROM application_events WHERE application_id = %s ORDER BY id", (app_id,)).fetchall()
    assert [(e["from_status"], e["to_status"], e["actor"]) for e in events] == [("approved", "tailoring", "agent"), ("tailoring", "resume_review", "agent")]


def test_a_failed_draft_is_saved_as_failed_not_used(db, profile, tmp_path):
    app_id = _approved_application(db)
    bad = _draft(summary="Salesforce Developer who knows AWS.")
    handle_tailor_resume(_ctx(db, profile, tmp_path, StubLLM(bad, bad), app_id))
    row = db.execute("SELECT status, content FROM resume_versions WHERE application_id = %s", (app_id,)).fetchone()
    assert row["status"] == "failed" and row["content"] is None
    assert db.execute("SELECT status FROM applications WHERE id = %s", (app_id,)).fetchone()["status"] == "resume_review"


class DownLLM:
    model = "down"

    def complete_json(self, system, user, schema):
        raise RuntimeError("429 quota exceeded")


def test_an_unreachable_llm_is_retried_then_recorded_on_the_last_attempt(db, profile, tmp_path):
    app_id = _approved_application(db)
    ctx = _ctx(db, profile, tmp_path, DownLLM(), app_id)
    with pytest.raises(RuntimeError):
        handle_tailor_resume(ctx)  # attempt 1 of 5: the queue will retry
    assert db.execute("SELECT count(*) AS n FROM resume_versions").fetchone()["n"] == 0

    last = _ctx(db, profile, tmp_path, DownLLM(), app_id)
    last.task = Task(id=last.task.id, type="tailor.resume", payload=last.task.payload, attempts=5, max_attempts=5)
    handle_tailor_resume(last)
    row = db.execute("SELECT status, report FROM resume_versions WHERE application_id = %s", (app_id,)).fetchone()
    assert row["status"] == "failed" and "quota exceeded" in row["report"]["problems"][0]
    assert db.execute("SELECT status FROM applications WHERE id = %s", (app_id,)).fetchone()["status"] == "resume_review"


def test_rejecting_the_job_before_the_task_runs_cancels_the_work(db, profile, tmp_path):
    app_id = _approved_application(db, status="rejected")
    llm = StubLLM()
    handle_tailor_resume(_ctx(db, profile, tmp_path, llm, app_id))
    assert llm.prompts == [] and db.execute("SELECT count(*) AS n FROM resume_versions").fetchone()["n"] == 0
