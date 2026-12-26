"""The LLM client against a stub OpenAI-compatible server on 127.0.0.1, so no real model is needed.

These tests prove the protocol handling (JSON modes, repair retry, fallbacks).
They say nothing about how well your local model scores jobs; `uv run nana llm-check` checks the real server.
"""
from __future__ import annotations

import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import httpx
import pytest
from pydantic import BaseModel

from conftest import make_settings
from nana_agents.errors import LLMOutputError
from nana_agents.harness.handlers import handle_score_llm
from nana_agents.harness.worker import Worker
from nana_agents.llm.client import LLMClient
from nana_agents.llm.fit import score_job
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.pipeline.store import store_postings
from nana_agents.scouts.base import JobPosting, PoliteClient

FIT_REPLY = json.dumps(
    {
        "score": 82,
        "role_family": "salesforce_dev",
        "seniority_fit": "fit",
        "matched_skills": ["Apex", "LWC"],
        "missing_must_haves": [],
        "reasons": ["Core Salesforce skills match"],
        "red_flags": [],
    }
)


class Answer(BaseModel):
    ok: bool
    word: str


class StubLLM:
    """Answers /v1/models and /v1/chat/completions with scripted replies and records every request."""

    def __init__(self) -> None:
        self.replies: list[str] = []
        self.reject_json_schema = False
        self.requests: list[dict[str, Any]] = []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: object) -> None:  # keep test output quiet
                return None

            def do_GET(self) -> None:
                self._send(200, {"object": "list", "data": [{"id": "stub-model", "object": "model", "created": 0, "owned_by": "test"}]})

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                stub.requests.append(body)
                if stub.reject_json_schema and body.get("response_format", {}).get("type") == "json_schema":
                    self._send(400, {"error": {"message": "json_schema is not supported", "type": "invalid_request_error"}})
                    return
                content = stub.replies.pop(0) if stub.replies else "ready"
                self._send(
                    200,
                    {
                        "id": "chatcmpl-test",
                        "object": "chat.completion",
                        "created": 0,
                        "model": body["model"],
                        "choices": [{"index": 0, "message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
                    },
                )

            def _send(self, status: int, payload: dict[str, Any]) -> None:
                data = json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self._server.server_port}/v1"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture()
def stub():
    server = StubLLM()
    yield server
    server.close()


def _settings(base_url: str, **overrides: object):
    return make_settings(llm_base_url=base_url, llm_model="stub-model", llm_timeout_s=5, **overrides)


def test_valid_json_is_parsed_into_the_schema(stub):
    stub.replies = ['{"ok": true, "word": "nana"}']
    assert LLMClient(_settings(stub.base_url)).complete_json("system", "user", Answer) == Answer(ok=True, word="nana")
    assert stub.requests[0]["response_format"]["type"] == "json_schema"
    assert stub.requests[0]["temperature"] == 0


def test_bad_reply_gets_one_repair_attempt_that_names_the_error(stub):
    stub.replies = ["Sure! Here is the JSON you asked for", '```json\n{"ok": true, "word": "fixed"}\n```']
    assert LLMClient(_settings(stub.base_url)).complete_json("system", "user", Answer).word == "fixed"
    assert "was not valid" in stub.requests[1]["messages"][-1]["content"]


def test_two_bad_replies_raise_instead_of_guessing(stub):
    stub.replies = ["no", '{"ok": "maybe"}']
    with pytest.raises(LLMOutputError):
        LLMClient(_settings(stub.base_url)).complete_json("system", "user", Answer)
    assert len(stub.requests) == 2


def test_json_object_mode_puts_the_schema_in_the_prompt(stub):
    stub.replies = ['{"ok": true, "word": "x"}']
    LLMClient(_settings(stub.base_url, llm_response_format="json_object")).complete_json("system", "user", Answer)
    assert stub.requests[0]["response_format"] == {"type": "json_object"}
    assert "JSON Schema" in stub.requests[0]["messages"][0]["content"]


def test_check_falls_back_when_the_server_rejects_json_schema(stub):
    stub.reject_json_schema = True
    stub.replies = ["ready", '{"ok": true, "word": "nana"}']
    steps = LLMClient(_settings(stub.base_url)).check()
    assert [(step.name, step.ok) for step in steps] == [
        ("server reachable", True),
        ("plain chat", True),
        ("JSON output (json_schema)", False),
        ("JSON output (json_object)", True),
    ]


def test_check_reports_an_unreachable_server_and_stops():
    with socket.socket() as sock:  # find a free port, then close it so nothing listens there
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    steps = LLMClient(_settings(f"http://127.0.0.1:{port}/v1")).check()
    assert len(steps) == 1
    assert not steps[0].ok and "cannot connect" in steps[0].detail


def test_long_descriptions_are_cut_before_reaching_the_model(stub):
    stub.replies = [FIT_REPLY]
    score_job(LLMClient(_settings(stub.base_url)), "profile", title="Dev", company="Acme", location=None, description_md="x" * 10_000)
    user_message = stub.requests[0]["messages"][1]["content"]
    assert "Description (truncated)" in user_message
    assert "x" * 6000 in user_message and "x" * 6001 not in user_message


def test_score_task_saves_the_llm_score_next_to_the_keyword_score(db, stub, profile):
    settings = _settings(stub.base_url, llm_enabled=True)
    posting = JobPosting(
        source="test",
        url="https://example.com/jobs/1",
        title="Salesforce Developer",
        company_name="Acme",
        location="India",
        description_html="<p>Apex, LWC and SOQL.</p>",
    )
    stats = store_postings(db, [posting], profile=profile, scorer=KeywordScorer(profile), llm_enabled=True, llm_min_keyword_score=40)
    assert stats.llm_enqueued == 1

    stub.replies = [FIT_REPLY]
    no_network = PoliteClient(
        "Nana-test", min_interval_s=0, transport=httpx.MockTransport(lambda _r: httpx.Response(500)), sleep=lambda _s: None
    )
    worker = Worker(db, {"score.llm": handle_score_llm}, settings=settings, profile=profile, http=no_network)
    assert worker.drain() == 1

    scores = {row["scorer"]: row["score"] for row in db.execute("SELECT scorer, score FROM job_matches")}
    assert scores == {"keyword-v1": 62, "llm:stub-model": 82}
    assert db.execute("SELECT status FROM tasks").fetchone()["status"] == "done"


@pytest.mark.parametrize("fmt", ["auto", "json_schema"])
def test_gemini_is_asked_to_think_little_and_gets_no_temperature(stub, monkeypatch, fmt):
    monkeypatch.setattr("nana_agents.llm.client._LOOPBACK", set())
    monkeypatch.setattr("nana_agents.llm.client._GEMINI_HOST", "127.0.0.1")
    stub.replies = ['{"ok": true, "word": "nana"}'] * 2
    client = LLMClient(_settings(stub.base_url, llm_response_format=fmt))
    client.complete_json("system", "user", Answer)
    client.complete_json("system", "user", Answer)  # the second call remembers what worked
    client.check()
    assert len(stub.requests) >= 4
    assert all(request["reasoning_effort"] == "low" and "temperature" not in request for request in stub.requests)


def test_other_cloud_providers_are_asked_as_before(stub, monkeypatch):
    monkeypatch.setattr("nana_agents.llm.client._LOOPBACK", set())
    stub.replies = ['{"ok": true, "word": "nana"}']
    LLMClient(_settings(stub.base_url, llm_response_format="auto")).complete_json("system", "user", Answer)
    assert stub.requests[0]["temperature"] == 0
    assert not {"reasoning_effort", "reasoning_budget_tokens"} & stub.requests[0].keys()
