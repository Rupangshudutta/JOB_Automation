"""Go with AI, from the site's request to a queued form, with a stand-in AI server and a made-up resume.

The API's part (writing the run, the resume and the AI settings) is done here by `start`, in the same shape.
"""
from __future__ import annotations

import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from uuid import uuid4

import pytest
from psycopg.types.json import Jsonb

from nana_agents.auto.resume import looks_like_a_name
from nana_agents.auto.run import RunProfile
from nana_agents.auto.steps import with_job_skills
from nana_agents.harness.worker import Worker
from nana_agents.harness.handlers import HANDLERS
from nana_agents.tailoring.facts import FactStore
from nana_agents.tailoring.tailor import unsupported_claims
from tests.conftest import make_settings
from tests.test_facts import GOOD_BULLETS, PDF, _raw

FORM = "https://job-boards.greenhouse.io/acme/jobs/{}"
AUTO_TYPES = ("auto.start", "auto.job")


class StubAI:
    """Answers both protocols. It knows which question it got from the instructions, as a real model would."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.requests: list[dict[str, Any]] = []
        self.headers: list[dict[str, str]] = []
        self.fit: dict[str, int] = {}  # by job title; 85 unless set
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
        elif system.startswith("You score how well"):
            title = user.split("JOB:\nTitle: ")[1].split("\n")[0]
            kind = f"fit {title}"
            reply = json.dumps({"score": self.fit.get(title, 85), "role_family": "salesforce_dev", "seniority_fit": "fit", "matched_skills": ["Apex"],
                                "missing_must_haves": ["Kafka"], "reasons": ["Apex matches"], "red_flags": []})
        else:
            kind = "tailor"
            reply = json.dumps({"summary": "Salesforce Developer with one year of experience.", "skills_first": ["Apex"], "entries": [
                {"entry_id": "j1", "bullets": [{"source_id": f"j1g1b{i}", "text": t} for i, t in enumerate(self.tailored_bullets, 1)]}]})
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
            "description": f"{title}. We use Apex and Kafka.", "skills": ["Apex", "Kafka"], "postedAt": "2026-12-20T00:00:00Z", **more}


def start(db, settings, ai, jobs, *, text: str = PDF, pdf: bytes | None = None, max_jobs=5, max_tokens=60000, minutes=60, years=2.0,
          provider="openai", context=None) -> str:
    key, run = hashlib.sha256(text.encode()).hexdigest(), str(uuid4())
    settings.site_resume_dir.mkdir(exist_ok=True)
    (settings.site_resume_dir / f"{key}.txt").write_text(text, encoding="utf-8")
    if pdf:
        (settings.site_resume_dir / f"{key}.pdf").write_bytes(pdf)
    settings.run_llm_path.write_text(json.dumps({"runId": run, "provider": provider, "baseUrl": ai.base_url, "model": "stub-model",
                                                 "apiKey": "made-up-key", "contextTokens": context}))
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
            db.execute("""SELECT r.state, r.reason, r.fit_score, a.status, a.id AS app FROM auto_run_jobs r
                          LEFT JOIN applications a ON a.id = r.application_id WHERE run_id = %s ORDER BY position""", (run,)).fetchall())


def test_a_run_prepares_good_jobs_skips_poor_ones_and_never_submits(db, settings, ai, work):
    ai.fit = {"Kafka Engineer": 30}
    run = start(db, settings, ai, [job("Apex Developer", 1), job("Kafka Engineer", 2), job("LWC Developer", 3)])
    work()
    row, jobs = read(db, run)
    assert row["status"] == "done" and row["message"] == "Every job has been checked."
    assert [j["state"] for j in jobs] == ["prepared", "skipped", "prepared"]
    assert "30 of 100" in jobs[1]["reason"] and "Kafka" in jobs[1]["reason"]
    assert [jobs[0]["status"], jobs[2]["status"]] == ["filling", "filling"]
    assert row["applicant"]["name"] == "Asha Rao" and row["applicant"]["email"] == "asha.rao@example.com"
    # The resume is read once, then one fit check per job and one tailoring per job worth applying to.
    assert ai.asked == ["resume", "fit Apex Developer", "tailor", "fit Kafka Engineer", "fit LWC Developer", "tailor"]
    assert (row["tokens_used"], row["ai_calls"], row["tokens_estimated"]) == (6000, 6, False)
    # Every status step is in the audit trail, in the order the state machine allows.
    trail = [e["to_status"] for e in db.execute("SELECT to_status FROM application_events WHERE application_id = %s ORDER BY id", (jobs[0]["app"],))]
    assert trail == ["approved", "tailoring", "resume_review", "ready_to_apply", "filling"]
    fills = db.execute("SELECT payload FROM tasks WHERE type = 'apply.fill'").fetchall()
    assert {f["payload"]["application_id"] for f in fills} == {str(jobs[0]["app"]), str(jobs[2]["app"])}
    assert not settings.run_llm_path.exists()  # the key is gone when the run ends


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
    # Job 1 passed its fit check, then the money ran out: it goes out with the resume as it is.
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


def test_a_form_still_waiting_when_you_stop_is_not_opened(db, settings, ai, work, profile):
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    db.execute("UPDATE auto_runs SET status = 'stopped' WHERE id = %s", (run,))
    Worker(db, {"apply.fill": HANDLERS["apply.fill"]}, settings=settings, profile=profile, http=None).drain()  # type: ignore[arg-type]
    assert read(db, run)[1][0]["status"] == "manual_required"
    assert "stopped" in db.execute("SELECT report FROM fill_runs").fetchone()["report"]["reason"]


def test_jobs_already_handled_and_jobs_asking_for_too_much_experience_cost_no_tokens(db, settings, ai, work):
    first = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    db.execute("UPDATE applications SET status = 'submitted'")
    ai.asked.clear()
    run = start(db, settings, ai, [job("Apex Developer", 1), job("Apex Lead", 2, description="7+ years of experience with Apex.")])
    work()
    jobs = read(db, run)[1]
    assert jobs[0]["reason"] == "You already applied to this job."
    assert "7+ years" in jobs[1]["reason"]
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
    assert unsupported_claims("summary", claim, facts, with_job_skills(profile, ["Zustand"])) != []


@pytest.mark.parametrize(("status", "message", "says"), [
    (401, "bad key made-up-key", "refused the API key"), (404, "no such model", "does not know that model"),
])
def test_a_problem_only_you_can_fix_ends_the_run_in_plain_words(db, settings, ai, work, status, message, says):
    ai.fail_with = (status, message)
    run = start(db, settings, ai, [job("Apex Developer", 1)])
    work()
    row, _ = read(db, run)
    assert row["status"] == "failed" and says in row["message"] and "made-up-key" not in row["message"]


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


def test_a_claude_refusal_skips_the_job_and_is_still_counted(db, settings, ai, work):
    def refuse(kind: str) -> None:
        ai.stop_reason = "refusal" if kind.startswith("fit") else "end_turn"
    ai.on_ask = refuse
    run = start(db, settings, ai, [job("Apex Developer", 1)], provider="claude")
    work()
    row, jobs = read(db, run)
    assert jobs[0]["state"] == "skipped" and "declined" in jobs[0]["reason"] and row["tokens_used"] == 2000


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
