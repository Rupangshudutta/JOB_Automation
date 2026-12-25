"""Shared test setup.

Database tests need a throwaway PostgreSQL database. Point NANA_TEST_DATABASE_URL
at one (never your real Nana database: the schema is wiped before the tests run).
Without it, database tests are skipped and the pure tests still run.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import psycopg
import pytest

from nana_agents.config import NANA_ROOT, Settings
from nana_agents.db import connect
from nana_agents.profile import SearchProfile, load_profile

FIXTURES = Path(__file__).parent / "fixtures"
MIGRATIONS = NANA_ROOT / "db" / "migrations"


def fixture_json(name: str):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def fixture_text(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def make_settings(**overrides: object) -> Settings:
    """Settings for tests. Ignores Nana/.env, so your local config cannot change test results."""
    database_url = overrides.pop("database_url", "postgresql://unused@127.0.0.1/unused")
    return Settings(_env_file=None, DATABASE_URL=database_url, **overrides)  # type: ignore[call-arg]


@pytest.fixture(scope="session")
def profile() -> SearchProfile:
    return load_profile(NANA_ROOT / "config" / "search_profile.json")


@pytest.fixture(scope="session")
def database_url() -> str:
    url = os.environ.get("NANA_TEST_DATABASE_URL")
    if not url:
        pytest.skip("NANA_TEST_DATABASE_URL is not set")
    with psycopg.connect(url, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            conn.execute(migration.read_text(encoding="utf-8"))
    return url


@pytest.fixture()
def db(database_url: str):
    with connect(database_url) as conn:
        conn.execute("TRUNCATE confirmed_skills, auto_run_jobs, auto_runs, tasks, fill_runs, question_asks, answers, outreach_emails, contacts, resume_versions, application_events, applications, job_matches, jobs, companies, source_state CASCADE")
        yield conn
