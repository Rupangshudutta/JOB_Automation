"""LLM fit score for one job (design section 6.5)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from nana_agents.llm.client import LLMClient

MAX_JD_CHARS = 6000


class FitScore(BaseModel):
    score: int = Field(ge=0, le=100, description="0 = no fit, 100 = ideal fit")
    role_family: Literal["salesforce_dev", "salesforce_cpq", "fullstack_ts", "other"]
    seniority_fit: Literal["under", "fit", "over"]
    matched_skills: list[str]
    missing_must_haves: list[str]
    reasons: list[str]
    red_flags: list[str]


SYSTEM_PROMPT = """You score how well one job fits one candidate.
Use only the facts in the candidate profile and the job description. Never assume skills the profile does not list.
Scoring guide: 80-100 strong fit (core skills match, seniority fits); 60-79 worth applying; 40-59 stretch; below 40 poor fit.
seniority_fit is 'over' when the job needs clearly more experience than the candidate has.
Location has already been checked; do not score it."""


def score_job(llm: LLMClient, profile_summary: str, *, title: str, company: str, location: str | None, description_md: str,
              max_jd_chars: int = MAX_JD_CHARS) -> FitScore:
    description = description_md[:max_jd_chars]
    truncated = " (truncated)" if len(description_md) > max_jd_chars else ""
    user = (
        f"CANDIDATE PROFILE:\n{profile_summary}\n\n"
        f"JOB:\nTitle: {title}\nCompany: {company}\nLocation: {location or 'not stated'}\n"
        f"Description{truncated}:\n{description}"
    )
    return llm.complete_json(SYSTEM_PROMPT, user, FitScore)
