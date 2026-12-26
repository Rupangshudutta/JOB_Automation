"""Go with AI, from the site's request to a queued form, with a stand-in AI server and a made-up resume.

The API's part (writing the run, the resume and the AI settings) is done here by `start`, in the same shape.
"""
from __future__ import annotations

import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import httpx
import openai
import pytest
from psycopg.types.json import Jsonb

from nana_agents.auto.resume import looks_like_a_name
from nana_agents.auto.run import RunProfile, run_client
from nana_agents.auto.steps import SitePosting, ai_problem, queue_job, with_job_skills
from nana_agents.harness.worker import Worker
from nana_agents.harness.handlers import HANDLERS
from nana_agents.outreach.hunter import HunterError
from nana_agents.tailoring.ats import key
from nana_agents.tailoring.facts import FactStore
from nana_agents.tailoring.tailor import unsupported_claims
from tests.conftest import make_settings
from tests.test_facts import GOOD_BULLETS, PDF, _raw

FORM = "https://job-boards.greenhouse.io/acme/jobs/{}"
AUTO_TYPES = ("auto.start", "auto.job", "auto.finish")


class StubAI:
    """Answers both protocols. It knows which question it got from the instructions, as a real model would."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.requests: list[dict[str, Any]] = []
        self.headers: list[dict[str, str]] = []
        self.keywords: list[tuple[str, bool]] = [("Apex", True)]
        self.email = {"subject": "Application: Apex Developer", "body": "Hello,\n\nI build Apex tools. My tailored resume is attached.\n\nThank you."}
        self.suggestions: list[dict[str, Any]] = []
        self.tokens = 1000
        self.fail_with: tuple[int, str] | None = None
        self.refuse_formats: set[str] = set()
        self.stop_reason = "end_turn"
        self.resume = _raw(GOOD_BULLETS)
        self.tailored_bullets = GOOD_BULLETS
        self.on_ask = lambda _kind: None
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: object) -> None:
                return None

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                stub.requests.append({"path": self.path, **body})
                stub.headers.append({k.lower(): v for k, v in self.headers.items()})
                if stub.fail_with:
                    return self._send(stub.fail_with[0], {"error": {"message": stub.fail_with[1], "type": "error"}})
                if body.get("response_format", {}).get("type") in stub.refuse_formats:
                    return self._send(400, {"error": {"message": "response_format is not supported"}})
                claude = self.path.endswith("/v1/messages")
                system = body["system"] if claude else body["messages"][0]["content"]
                text = stub.answer(system, body["messages"][-1 if claude else 1]["content"])
                if claude:
                    return self._send(200, {"id": "msg_1", "type": "message", "role": "assistant", "model": body["model"],
                                            "content": [{"type": "text", "text": text}], "stop_reason": stub.stop_reason, "stop_sequence": None,
                                            "usage": {"input_tokens": stub.tokens - 100, "output_tokens": 100}})
                usage = {"prompt_tokens": stub.tokens - 100, "completion_tokens": 100, "total_tokens": stub.tokens}
                self._send(200, {"id": "c1", "object": "chat.completion", "created": 0, "model": body["model"], "usage": usage if stub.tokens else None,
                                 "choices": [{"index": 0, "message": {"role": "assistant", "content": f"<think>hmm</think>{text}"}, "finish_reason": "stop"}]})

            def _send(self, status: int, payload: dict[str, Any]) -> None:
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("x-should-retry", "false")  # the SDKs' own quick retries would only slow the tests down
                self.end_headers()
                self.wfile.write(data)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self._server.server_port}/v1"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def answer(self, system: str, user: str) -> str:
        if system.startswith("You convert a resume"):
            kind, reply = "resume", self.resume.model_dump_json()
        elif system.startswith("You list what an applicant"):
            kind, reply = "keywords", json.dumps({"keywords": [{"term": t, "must": m} for t, m in self.keywords]})
        elif system.startswith("You write a short, polite email"):
            kind, reply = "email", json.dumps(self.email)
        elif system.startswith("You help a job seeker answer"):
            kind, reply = "answers", json.dumps({"answers": self.suggestions})
        else:
            kind = "tailor"
            bullets = self.tailored_bullets(user) if callable(self.tailored_bullets) else self.tailored_bullets
            reply = json.dumps({"summary": "Salesforce Developer with one year of experience.", "skills_first": ["Apex"], "entries": [
                {"entry_id": "j1", "bullets": [{"source_id": f"j1g1b{i}", "text": t} for i, t in enumerate(bullets, 1)]}]})
        self.asked.append(kind)
        self.on_ask(kind)
        return reply

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture()
def ai():
    server = StubAI()
    yield server
    server.close()


@pytest.fixture()
def settings(tmp_path):
    return make_settings(output_dir=tmp_path / "output", site_resume_dir=tmp_path / "site", run_llm_path=tmp_path / "run-llm.json",
                         resume_master_path=tmp_path / "none.json", resume_pdf_path=tmp_path / "none.pdf", resume_render_pdf=False)


def job(title: str, number: int, **more: Any) -> dict[str, Any]:
    url = more.pop("url", FORM.format(number))
    return {"title": title, "company": "Acme", "url": url, "applyUrl": url, "location": "Remote", "source": "ats:greenhouse:acme",
            "description": f"{title}. We use Apex.", "skills": ["Apex"], "postedAt": "2026-12-20T00:00:00Z", **more}


def start(db, settings, ai, jobs, *, text: str = PDF, pdf: bytes | None = None, max_jobs=5, max_tokens=60000, minutes=60, years=2.0,
          provider="openai", context=None, hunter="") -> str:
    key, run = hashlib.sha256(text.encode()).hexdigest(), str(uuid4())
    settings.site_resume_dir.mkdir(exist_ok=True)
    (settings.site_resume_dir / f"{key}.txt").write_text(text, encoding="utf-8")
    if pdf:
        (settings.site_resume_dir / f"{key}.pdf").write_bytes(pdf)
    settings.run_llm_path.write_text(json.dumps({"runId": run, "provider": provider, "baseUrl": ai.base_url, "model": "stub-model",
                                                 "apiKey": "made-up-key", "contextTokens": context, "hunterKey": hunter}))
    db.execute("""INSERT INTO auto_runs (id, resume_key, resume_name, profile, max_jobs, max_tokens, deadline_at, model)
                  VALUES (%s, %s, 'asha.pdf', %s, %s, %s, now() + make_interval(mins => %s), 'stub-model')""",
               (run, key, Jsonb({"headline": "Salesforce Developer", "targetRoles": ["Salesforce Developer"], "skills": ["Apex", "SOQL"], "totalYears": years}),
                max_jobs, max_tokens, minutes))
    for position, posting in enumerate(jobs, 1):
        db.execute("INSERT INTO auto_run_jobs (run_id, position, posting) VALUES (%s, %s, %s)", (run, position, Jsonb(posting)))
    db.execute("INSERT INTO tasks (type, payload) VALUES ('auto.start', jsonb_build_object('run_id', %s::text))", (run,))
    return run


@pytest.fixture()
def work(db, settings, profile):
    """Run the auto tasks until none are left. The forms stay queued: test_fill.py covers filling them."""
    def go() -> int:
        return Worker(db, {t: HANDLERS[t] for t in AUTO_TYPES}, settings=settings, profile=profile, http=None).drain()  # type: ignore[arg-type]
    return go


def read(db, run: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    return (db.execute("SELECT * FROM auto_runs WHERE id = %s", (run,)).fetchone(),
            db.execute("""SELECT r.state, r.reason, r.ats, r.email_note, a.status, a.id AS app FROM auto_run_jobs r
                          LEFT JOIN applications a ON a.id = r.application_id WHERE run_id = %s ORDER BY position""", (run,)).fetchall())


def answer(db, settings, ai, run: str, position: int, skills: dict[str, tuple[bool, str | None]]) -> None:
    """What the API does when the person answers a job's questions on the site."""
    for skill, (has, detail) in skills.items():
        db.execute("INSERT INTO confirmed_skills (person, skill_key, skill, has, detail) VALUES ('asha.rao@example.com', %s, %s, %s, %s)",
                   (key(skill), skill, has, detail))
    settings.run_llm_path.write_text(json.dumps({"runId": run, "provider": "openai", "baseUrl": ai.base_url, "model": "stub-model"}))
    db.execute("UPDATE auto_runs SET status = 'running', finished_at = NULL WHERE id = %s", (run,))
    db.execute("UPDATE auto_run_jobs SET state = 'waiting', round = round + 1 WHERE run_id = %s AND position = %s", (run, position))
    queue_job(db, run, position)


def test_a_run_prepares_each_job_in_order_and_never_submits(db, settings, ai, work):
    run = start(db, settings, ai, [job("Apex Developer", 1), job("LWC Developer", 3)])
    work()
    row, jobs = read(db, run)
    assert row["status"] == "done" and row["message"] == "Every job has been checked."
    assert [(j["state"], j["status"], j["ats"]["score"]) for j in jobs] == [("prepared", "filling", 99)] * 2
    assert row["applicant"]["name"] == "Asha Rao" and row["applicant"]["email"] == "asha.rao@example.com"
    # The resume is read once, then the job's keywords and as many rounds as the resume needs: one here.
    assert ai.asked == ["resume", "keywords", "tailor", "keywords", "tailor"]
    assert (row["tokens_used"], row["ai_calls"], row["tokens_estimated"]) == (5000, 5, False)
    # Every status step is in the audit trail, in the order the state machine allows.
    trail = [e["to_status"] for e in db.execute("SELECT to_status FROM application_events WHERE application_id = %s ORDER BY id", (jobs[0]["app"],))]
    assert trail == ["approved", "tailoring", "resume_review", "ready_to_apply", "filling"]
    for kind in ("apply.fill", "outreach.draft"):
        queued = db.execute("SELECT payload FROM tasks WHERE type = %s", (kind,)).fetchall()
        assert {q["payload"]["application_id"] for q in queued} == {str(j["app"]) for j in jobs}
    assert not settings.run_llm_path.exists()  # the key is gone when the run ends


def test_the_resume_is_refined_again_until_it_scores_98(db, settings, ai, work):
    """Round 1 drops the bullet that shows Apex in real work. The AI is told so, and round 2 brings it back."""
    ai.tailored_bullets = lambda prompt: GOOD_BULLETS if "Your previous draft:" in prompt else ["Built Goal Seek for quotes."]
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    jobs = read(db, run)[1]
    assert ai.asked.count("tailor") == 2 and "refined to 99 of 100 in 2 rounds" in jobs[0]["reason"]
    assert "only lists them as skills" in ai.requests[-1]["messages"][1]["content"]


def test_a_job_that_wants_an_unknown_skill_asks_first_and_other_jobs_go_on(db, settings, ai, work):
    ai.keywords = [("Apex", True), ("Kafka", True)]
    run = start(db, settings, ai, [job("Apex Developer", 1, description="We use Apex and Kafka."), job("LWC Developer", 2)])
    work()
    row, jobs = read(db, run)
    assert [j["state"] for j in jobs] == ["asking", "prepared"] and row["status"] == "done"
    assert jobs[0]["ats"]["ask"] == [{"skill": "Kafka", "key": "kafka"}] and jobs[0]["ats"]["score"] < 98 and jobs[0]["app"] is None

    answer(db, settings, ai, run, 1, {"Kafka": (True, "Used Kafka to stream order events at Acme.")})
    work()
    row, jobs = read(db, run)
    assert row["status"] == "done" and jobs[0]["state"] == "prepared" and jobs[0]["ats"]["score"] == 99
    content = db.execute("SELECT content FROM resume_versions WHERE application_id = %s", (jobs[0]["app"],)).fetchone()["content"]
    assert content["additional"] == ["Used Kafka to stream order events at Acme."]
    assert ai.asked.count("keywords") == 2  # the job's keywords were kept: one per job, not one per round


def test_a_skill_you_do_not_have_is_never_added_and_never_asked_again(db, settings, ai, work):
    ai.keywords = [("Apex", True), ("Kafka", True)]
    run = start(db, settings, ai, [job("Apex Developer", 1, description="We use Apex and Kafka.")])
    work()
    answer(db, settings, ai, run, 1, {"Kafka": (False, None)})
    work()
    jobs = read(db, run)[1]
    assert jobs[0]["state"] == "prepared" and jobs[0]["ats"]["score"] < 98
    assert "as high as it can honestly go: you have not used Kafka" in jobs[0]["reason"]
    assert "Kafka" not in json.dumps(db.execute("SELECT content FROM resume_versions").fetchone()["content"])

    run = start(db, settings, ai, [job("Apex Lead", 2, description="We use Apex and Kafka.")])
    work()
    assert read(db, run)[1][0]["state"] == "prepared"


def test_senior_jobs_are_not_dropped(db, settings, ai, work):
    run = start(db, settings, ai, [job("Senior Apex Developer", 1, description="9+ years of experience with Apex.")], years=1.0)
    work()
    assert read(db, run)[1][0]["state"] == "prepared"


def test_a_skill_you_checked_on_the_site_counts_as_yours(db, settings, ai, work):
    ai.keywords = [("Apex", True), ("k8s", True)]
    run = start(db, settings, ai, [job("Apex Developer", 1, description="We use Apex and k8s.", skills=["Apex", "Kubernetes"], wording={"Kubernetes": ["k8s"]})])
    db.execute("UPDATE auto_runs SET profile = jsonb_set(profile, '{skills}', '[\"Apex\", \"Kubernetes\"]')")
    work()
    jobs = read(db, run)[1]
    assert jobs[0]["state"] == "prepared" and jobs[0]["ats"]["score"] == 99


def test_no_name_email_or_phone_reaches_the_ai(db, settings, ai, work):
    start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    sent = json.dumps(ai.requests)
    for secret in ("Asha Rao", "asha.rao@example.com", "98765", "linkedin.com"):
        assert secret not in sent


def test_the_run_stops_at_the_job_limit(db, settings, ai, work):
    run = start(db, settings, ai, [job(f"Apex Developer {n}", n) for n in range(1, 5)], max_jobs=2)
    work()
    row, jobs = read(db, run)
    assert [j["state"] for j in jobs] == ["prepared", "prepared", "skipped", "skipped"]
    assert "limit" in row["message"]


def test_the_token_budget_stops_the_next_call_not_the_one_after(db, settings, ai, work):
    run = start(db, settings, ai, [job(f"Apex Developer {n}", n) for n in range(1, 5)], max_tokens=2600)
    work()
    row, jobs = read(db, run)
    assert row["status"] == "done" and "budget is used up" in row["message"]
    assert row["tokens_used"] == 2000
    # The money ran out while job 1's resume was being refined: it goes out with the resume as it is.
    assert jobs[0]["state"] == "prepared" and "budget is used up" in jobs[0]["reason"]
    assert [j["state"] for j in jobs[1:]] == ["skipped"] * 3


def test_tokens_are_estimated_when_the_server_does_not_count(db, settings, ai, work):
    ai.tokens = 0
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    row, _ = read(db, run)
    assert row["tokens_estimated"] and row["tokens_used"] > 500


def test_the_time_limit_ends_the_run_before_any_ai_call(db, settings, ai, work):
    run = start(db, settings, ai, [job("Apex Developer", 1)], minutes=0)
    work()
    row, _ = read(db, run)
    assert row["message"] == "The time limit is up." and ai.asked == []


def test_stop_during_an_ai_answer_leaves_no_half_made_application(db, settings, ai, work, database_url):
    import psycopg

    def stop(kind: str) -> None:
        if kind == "tailor":
            with psycopg.connect(database_url, autocommit=True) as other:
                other.execute("UPDATE auto_runs SET status = 'stopped', message = 'You stopped the run.'")
    ai.on_ask = stop
    run = start(db, settings, ai, [job("Apex Developer", 1), job("LWC Developer", 2)])
    work()
    row, jobs = read(db, run)
    assert row["status"] == "stopped" and [j["state"] for j in jobs] == ["skipped", "skipped"]
    assert db.execute("SELECT count(*) AS n FROM applications").fetchone()["n"] == 0
    assert db.execute("SELECT count(*) AS n FROM tasks WHERE type = 'apply.fill'").fetchone()["n"] == 0


def mails(db, settings, profile) -> None:
    types = ("auto.start", "auto.job", "auto.finish", "outreach.draft")
    Worker(db, {t: HANDLERS[t] for t in types}, settings=settings, profile=profile, http=None).drain()  # type: ignore[arg-type]


def test_each_job_gets_an_email_draft_even_without_an_address(db, settings, ai, profile):
    run = start(db, settings, ai, [job("Apex Developer", 1), job("Apex Lead", 2, description="We use Apex. Send your CV to jobs@acme.com.")])
    mails(db, settings, profile)
    row, jobs = read(db, run)
    drafts = db.execute("SELECT to_email, body, model, status FROM outreach_emails ORDER BY to_email").fetchall()
    assert [(d["to_email"], d["model"], d["status"]) for d in drafts] == [("", "stub-model", "draft"), ("jobs@acme.com", "stub-model", "draft")]
    assert "Asha Rao" in drafts[0]["body"] and row["status"] == "done"  # the run waited for its emails, so they could use the AI
    assert "none was found" in jobs[0]["email_note"] and "jobs@acme.com" in jobs[1]["email_note"]


def test_a_hunter_problem_is_told_and_the_draft_is_still_written(db, settings, ai, profile, monkeypatch):
    def refuse(key: str, company: str):
        assert (key, company) == ("hunter-key", "Acme")
        raise HunterError("Hunter.io refused the key.")
    monkeypatch.setattr("nana_agents.harness.handlers.find_hr_contact", refuse)
    run = start(db, settings, ai, [job("Apex Developer", 1)], hunter="hunter-key")
    mails(db, settings, profile)
    assert "refused the key" in read(db, run)[1][0]["email_note"]
    assert db.execute("SELECT count(*) AS n FROM outreach_emails").fetchone()["n"] == 1


def test_an_email_that_claims_too_much_becomes_the_plain_template(db, settings, ai, profile):
    ai.email["body"] = "Hello, I am a Kubernetes expert."
    start(db, settings, ai, [job("Apex Developer", 1)])
    mails(db, settings, profile)
    draft = db.execute("SELECT body, model FROM outreach_emails").fetchone()
    assert draft["model"] == "template" and "Kubernetes" not in draft["body"]


def test_a_form_still_waiting_when_you_stop_is_not_opened(db, settings, ai, work, profile):
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    db.execute("UPDATE auto_runs SET status = 'stopped' WHERE id = %s", (run,))
    Worker(db, {"apply.fill": HANDLERS["apply.fill"]}, settings=settings, profile=profile, http=None).drain()  # type: ignore[arg-type]
    assert read(db, run)[1][0]["status"] == "manual_required"
    assert "stopped" in db.execute("SELECT report FROM fill_runs").fetchone()["report"]["reason"]


def test_a_job_already_handled_costs_no_tokens(db, settings, ai, work):
    first = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    db.execute("UPDATE applications SET status = 'submitted'")
    ai.asked.clear()
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    assert read(db, run)[1][0]["reason"] == "You already applied to this job."
    assert ai.asked == []  # and the same resume was not read twice
    assert read(db, first)[1][0]["status"] == "submitted"


def test_a_weak_model_sends_the_original_pdf_unchanged(db, settings, ai, work):
    ai.resume = _raw(["Invented bullet that is not in the resume."])
    run = start(db, settings, ai, [job("Apex Developer", 1)], pdf=b"%PDF-1.4 the real file")
    work()
    _, jobs = read(db, run)
    version = db.execute("SELECT * FROM resume_versions WHERE application_id = %s", (jobs[0]["app"],)).fetchone()
    assert open(version["pdf_path"], "rb").read() == b"%PDF-1.4 the real file"
    assert version["status"] == "approved" and "as it is" in jobs[0]["reason"] and "tailor" not in ai.asked


def test_a_weak_model_and_no_pdf_stops_with_what_to_do(db, settings, ai, work):
    ai.resume = _raw(["Invented bullet that is not in the resume."])
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    row, _ = read(db, run)
    assert row["status"] == "failed" and "Choose your resume as a PDF" in row["message"]


def test_a_tailored_resume_with_an_invented_skill_is_never_used(db, settings, ai, work):
    ai.tailored_bullets = [GOOD_BULLETS[0] + " Used Kafka.", GOOD_BULLETS[1]]
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    _, jobs = read(db, run)
    content = db.execute("SELECT content FROM resume_versions").fetchone()["content"]
    assert "truth checks" in jobs[0]["reason"] and "Kafka" not in json.dumps(content)


def test_the_truth_checker_learns_the_jobs_own_skills(profile):
    facts = FactStore(contact={"name": "Asha Rao"}, summary="Apex developer.", skill_groups=[], entries=[])
    claim = "Expert in Zustand."
    assert unsupported_claims("summary", claim, facts, profile) == []  # an unknown word to the standard list
    posting = SitePosting.model_validate(job("Developer", 1, skills=["Zustand"]))
    assert unsupported_claims("summary", claim, facts, with_job_skills(profile, posting)) != []


@pytest.mark.parametrize(("status", "message", "says"), [
    (401, "bad key made-up-key", "refused the API key"), (404, "no such model", "does not know that model"),
])
def test_a_problem_only_you_can_fix_ends_the_run_in_plain_words(db, settings, ai, work, status, message, says):
    ai.fail_with = (status, message)
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    row, _ = read(db, run)
    assert row["status"] == "failed" and says in row["message"] and "made-up-key" not in row["message"]


def test_a_silent_model_is_told_in_plain_words_and_gemini_is_not_given_ten_minutes(settings):
    run = SimpleNamespace(id=uuid4())
    waits = {}
    for url in ("https://generativelanguage.googleapis.com/v1beta/openai", "https://api.openai.com/v1", "http://127.0.0.1:8080/v1"):
        settings.run_llm_path.write_text(json.dumps({"runId": str(run.id), "provider": "openai", "baseUrl": url, "model": "m", "apiKey": "made-up-key"}))
        waits[url] = run_client(None, settings, run)[0]._client.timeout  # type: ignore[arg-type]
    assert list(waits.values()) == [120.0, 600.0, 600.0]
    says = ai_problem(openai.APITimeoutError(request=httpx.Request("POST", "https://x.example")))
    assert "did not answer in time" in says and "another or a faster model" in says


def test_a_usage_limit_waits_and_tries_again(db, settings, ai, work):
    ai.fail_with = (429, "slow down")
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    row, _ = read(db, run)
    assert row["status"] == "running" and "slow down" in row["message"]
    ai.fail_with = None
    db.execute("UPDATE tasks SET run_after = now()")  # the pause is over
    work()
    row, jobs = read(db, run)
    assert row["status"] == "done" and jobs[0]["state"] == "prepared"


def test_a_server_that_refuses_json_schema_is_asked_in_a_simpler_way(db, settings, ai, work):
    ai.refuse_formats = {"json_schema", "json_object"}
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    assert read(db, run)[1][0]["state"] == "prepared"


def test_a_small_local_model_is_never_sent_more_than_it_can_hold(db, settings, ai, work):
    run = start(db, settings, ai, [job("Apex Developer", 1, description="Apex. " * 5000)], pdf=b"%PDF-1.4 x", context=4096)
    work()
    _, jobs = read(db, run)
    assert jobs[0]["state"] == "prepared", jobs[0]["reason"]
    for request in ai.requests:
        assert len(json.dumps(request["messages"])) / 3.5 < 4096


def test_claude_is_called_through_its_own_api(db, settings, ai, work):
    run = start(db, settings, ai, [job("Apex Developer", 1)], provider="claude", max_tokens=20000)
    work()
    row, jobs = read(db, run)
    assert jobs[0]["state"] == "prepared" and row["tokens_used"] == 3000
    request = ai.requests[0]
    assert request["path"] == "/v1/messages" and ai.headers[0]["authorization"] == "Bearer made-up-key"
    assert "temperature" not in request and request["output_config"]["format"]["type"] == "json_schema"
    assert request["max_tokens"] <= 20000  # an answer can never cost more than what is left


def test_a_claude_refusal_leaves_the_resume_as_it_is_and_is_still_counted(db, settings, ai, work):
    def refuse(kind: str) -> None:
        ai.stop_reason = "refusal" if kind == "tailor" else "end_turn"
    ai.on_ask = refuse
    run = start(db, settings, ai, [job("Apex Developer", 1)], provider="claude")
    work()
    row, jobs = read(db, run)
    assert jobs[0]["state"] == "prepared" and "as it is" in jobs[0]["reason"] and "declined" in jobs[0]["reason"] and row["tokens_used"] == 3000


def test_a_resume_whose_first_line_is_not_a_name_stops_the_run(db, settings, ai, work):
    run = start(db, settings, ai, [job("Apex Developer", 1)], text="CURRICULUM VITAE\n" + PDF)
    work()
    assert "could not read your name" in read(db, run)[0]["message"]


@pytest.mark.parametrize(("line", "is_name"), [
    ("Asha Rao", True), ("ASHA RAO", True), ("José O'Neil-Márquez", True), ("A. P. J. Rao", True), ("Resume", False),
    ("Salesforce Developer", False), ("Asha Rao | asha@example.com", False), ("+91 98765 43210", False),
])
def test_names(line, is_name):
    assert looks_like_a_name(line) is is_name


def test_profile_summary_has_only_what_was_checked_on_the_site():
    summary = RunProfile.model_validate({"headline": "Dev", "targetRoles": ["Dev"], "skills": ["Apex"], "totalYears": 2}).summary()
    assert summary == "Headline: Dev\nTarget roles: Dev\nSkills: Apex\nYears of experience: 2.0"
