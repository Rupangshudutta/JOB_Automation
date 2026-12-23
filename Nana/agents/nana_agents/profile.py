"""The search profile: what Nana looks for (config/search_profile.json)."""
from __future__ import annotations

from pathlib import Path

from pydantic import BaseModel, Field


class Term(BaseModel):
    name: str
    patterns: list[str] = Field(min_length=1)
    weight: int = Field(ge=1, le=5)


class SearchProfile(BaseModel):
    profile_version: int = Field(ge=1)
    max_required_years: int = Field(ge=0)
    title_exclude: list[str]
    eligible_location_terms: list[str] = Field(min_length=1)
    search_queries: list[str]
    score_target_points: int = Field(gt=0)
    # Jobs whose keyword score is below this go to "Filtered out" as not relevant. 0 keeps every job.
    min_keyword_score: int = Field(default=0, ge=0, le=100)
    terms: list[Term] = Field(min_length=1)


def load_profile(path: Path) -> SearchProfile:
    return SearchProfile.model_validate_json(path.read_text(encoding="utf-8"))
