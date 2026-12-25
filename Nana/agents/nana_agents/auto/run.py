"""One Go with AI run: its limits, its AI settings and how it ends.

The run row in auto_runs is the single source of truth. Every AI call asks it first, so pressing Stop
on the site, using up the tokens or running out of time all take effect before the next call is made.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import psycopg
from pydantic import BaseModel, Field, ValidationError

from nana_agents.config import Settings
from nana_agents.errors import PermanentError
from nana_agents.llm.client import LLMClient, is_gemini, make_client

log = logging.getLogger(__name__)

# A small model on a laptop's processor can need minutes for one answer.
AI_TIMEOUT_S = 600.0
# Gemini answers in seconds or, when Google is overloaded, not at all: no use waiting ten minutes, twice.
GEMINI_TIMEOUT_S = 120.0
# Do not pay for a question when the budget has no room left for even a short answer.
SMALLEST_ANSWER = 500


class RunOver(Exception):
    """The run must not make another AI call. `stopped` is True when the person pressed Stop."""

    def __init__(self, message: str, *, stopped: bool = False) -> None:
        super().__init__(message)
        self.stopped = stopped


class RunFailed(PermanentError):
    """Nothing more in this run can work, for a reason the person has to fix (a wrong key, a model that is off)."""


class RunProfile(BaseModel):
    """What the person checked on the site. No name, email or phone."""

    headline: str | None = None
    target_roles: list[str] = Field(default_factory=list, alias="targetRoles")
    skills: list[str] = Field(default_factory=list)
    total_years: float | None = Field(default=None, alias="totalYears")

    def summary(self) -> str:
        return "\n".join([
            f"Headline: {self.headline or 'not stated'}",
            f"Target roles: {', '.join(self.target_roles) or 'not stated'}",
            f"Skills: {', '.join(self.skills) or 'none listed'}",
            f"Years of experience: {self.total_years if self.total_years is not None else 'not stated'}",
        ])


@dataclass(frozen=True)
class Run:
    id: UUID
    status: str
    resume_key: str
    profile: RunProfile
    max_jobs: int
    max_tokens: int
    tokens_used: int
    deadline_at: datetime


class RunLlm(BaseModel):
    """The AI settings the site sent, kept in a git-ignored file for as long as the run works."""

    run_id: UUID = Field(alias="runId")
    provider: str
    base_url: str = Field(alias="baseUrl")
    model: str
    api_key: str = Field(default="", alias="apiKey", repr=False)
    context_tokens: int | None = Field(default=None, alias="contextTokens")
    # The person's own Hunter.io key, when they typed one: used only to look up a hiring contact.
    hunter_key: str = Field(default="", alias="hunterKey", repr=False)


def load_run(conn: psycopg.Connection, run_id: UUID | str) -> Run | None:
    row = conn.execute(
        """SELECT id, status, resume_key, profile, max_jobs, max_tokens, tokens_used, deadline_at
           FROM auto_runs WHERE id = %s""", (run_id,)
    ).fetchone()
    return Run(**{**row, "profile": RunProfile.model_validate(row["profile"])}) if row else None


def check_open(conn: psycopg.Connection, run_id: UUID, next_call_tokens: int = 0) -> int:
    """Raise RunOver unless the run may go on (and may spend `next_call_tokens` more). Returns the tokens left."""
    run = load_run(conn, run_id)
    if run is None or run.status != "running":
        raise RunOver("You stopped the run.", stopped=True)
    if datetime.now(UTC) >= run.deadline_at:
        raise RunOver("The time limit is up.")
    if next_call_tokens and run.tokens_used + next_call_tokens > run.max_tokens:
        raise RunOver(f"The AI budget is used up ({run.tokens_used:,} of {run.max_tokens:,} tokens).")
    return run.max_tokens - run.tokens_used


class RunMeter:
    """Counts what a run's AI calls cost, in the run's own row, so the site can show it while it works."""

    def __init__(self, conn: psycopg.Connection, run_id: UUID) -> None:
        self._conn = conn
        self._run_id = run_id

    def before(self, prompt_tokens: int) -> int:
        return check_open(self._conn, self._run_id, prompt_tokens + SMALLEST_ANSWER) - prompt_tokens

    def after(self, tokens: int, *, estimated: bool) -> None:
        self._conn.execute(
            """UPDATE auto_runs SET tokens_used = tokens_used + %s, ai_calls = ai_calls + 1,
                                    tokens_estimated = tokens_estimated OR %s WHERE id = %s""",
            (tokens, estimated, self._run_id),
        )


def run_settings(settings: Settings, run: Run) -> RunLlm:
    try:
        llm = RunLlm.model_validate_json(settings.run_llm_path.read_text(encoding="utf-8"))
    except (OSError, ValidationError, json.JSONDecodeError) as exc:
        raise RunFailed("Nana no longer has this run's AI settings. Press Go with AI again.") from exc
    if llm.run_id != run.id:
        raise RunFailed("Nana has the AI settings of another run. Press Go with AI again.")
    return llm


def run_client(conn: psycopg.Connection, settings: Settings, run: Run) -> tuple[LLMClient, int | None]:
    """The AI this run uses, and how many tokens it can hold (None: more than we ever send)."""
    llm = run_settings(settings, run)
    own = settings.model_copy(update={
        "llm_provider": "claude" if llm.provider == "claude" else "openai", "llm_base_url": llm.base_url,
        "llm_model": llm.model, "llm_api_key": llm.api_key, "llm_response_format": "auto", "llm_timeout_s": GEMINI_TIMEOUT_S if is_gemini(llm.base_url) else AI_TIMEOUT_S,
    })
    return make_client(own, meter=RunMeter(conn, run.id), context_tokens=llm.context_tokens), llm.context_tokens


def end_run(conn: psycopg.Connection, settings: Settings, run_id: UUID, status: str, message: str | None) -> None:
    """Close the run and forget its API key. A run the person already stopped stays stopped."""
    conn.execute(
        """UPDATE auto_runs SET status = CASE WHEN status = 'running' THEN %(status)s ELSE status END,
                                message = CASE WHEN status = 'running' THEN %(message)s ELSE message END,
                                finished_at = COALESCE(finished_at, now()) WHERE id = %(id)s""",
        {"status": status, "message": message, "id": run_id},
    )
    forget_key(settings, run_id)
    log.info("go with AI: run %s ended (%s) %s", run_id, status, message or "")


def forget_key(settings: Settings, run_id: UUID) -> None:
    """Delete the settings file, unless a newer run has already written its own."""
    try:
        stored: dict[str, Any] = json.loads(settings.run_llm_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        stored = {}
    if stored.get("runId") in (None, str(run_id)):
        settings.run_llm_path.unlink(missing_ok=True)
