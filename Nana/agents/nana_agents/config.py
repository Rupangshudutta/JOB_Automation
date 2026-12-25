"""Settings from environment variables and Nana/.env (the same file the Node API reads)."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

NANA_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=NANA_ROOT / ".env",
        env_prefix="NANA_",
        extra="ignore",
    )

    database_url: str = Field(validation_alias="DATABASE_URL")

    llm_enabled: bool = False
    # "openai" is any OpenAI-compatible server. An https://api.anthropic.com address always means Claude.
    llm_provider: Literal["openai", "claude"] = "openai"
    llm_base_url: str = "http://127.0.0.1:8080/v1"
    llm_model: str = "local-model"
    llm_api_key: str = ""
    llm_timeout_s: float = 120.0
    llm_response_format: Literal["auto", "json_schema", "json_object", "none"] = "json_schema"
    llm_min_keyword_score: int = 40

    http_user_agent: str = "Nana/0.1 (personal job search assistant)"
    http_min_interval_s: float = 2.0

    worker_poll_interval_s: float = 2.0
    task_lock_timeout_s: int = 900
    himalayas_max_pages: int = 5

    search_profile_path: Path = NANA_ROOT / "config" / "search_profile.json"
    profile_summary_path: Path = NANA_ROOT / "config" / "profile_summary.md"
    contract_path: Path = NANA_ROOT / "contracts" / "task-types.json"

    # Phase 2: truthful tailoring. cv/ and output/ are git-ignored (personal data).
    resume_pdf_path: Path = NANA_ROOT / "cv" / "Resume.pdf"
    resume_master_path: Path = NANA_ROOT / "cv" / "resume_master.json"
    output_dir: Path = NANA_ROOT / "output"
    # Go with AI: resumes given on the Job Finder site, and the AI settings of the run that is working now.
    # Both are git-ignored. The settings file holds the API key and is deleted when the run ends.
    site_resume_dir: Path = NANA_ROOT / "cv" / "site"
    run_llm_path: Path = NANA_ROOT / ".run-llm.json"
    resume_render_pdf: bool = True

    # Phase 3: the form filler's own browser window (never your everyday profile). Git-ignored.
    browser_path: Path | None = None
    browser_profile_dir: Path = NANA_ROOT / "browser-profile"
    browser_debug_port: int = 9333


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # database_url comes from the environment
