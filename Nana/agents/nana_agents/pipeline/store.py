"""From scout output to database rows: normalize, filter, dedupe, score, save."""
from __future__ import annotations

import logging
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from nana_agents.harness.queue import enqueue
from nana_agents.pipeline.filters import location_eligibility, parse_experience, title_exclusion
from nana_agents.pipeline.keyword_score import SCORER_NAME, KeywordScorer
from nana_agents.profile import SearchProfile
from nana_agents.scouts.base import JobPosting
from nana_agents.text import canonical_url, dedupe_key, html_to_markdown, url_hash

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class PreparedJob:
    """A posting turned into exactly the values the jobs table stores."""

    posting: JobPosting
    canonical_url: str
    url_hash: str
    dedupe_key: str
    description_md: str
    location_eligibility: str
    experience_min: int | None
    experience_max: int | None
    filtered_out: str | None


@dataclass
class StoreStats:
    received: int = 0
    new: int = 0
    seen_again: int = 0
    filtered: int = 0
    duplicates: int = 0
    llm_enqueued: int = 0

    def summary(self) -> str:
        return (
            f"{self.received} received, {self.new} new ({self.filtered} filtered out, "
            f"{self.duplicates} cross-source duplicates), {self.seen_again} already known, "
            f"{self.llm_enqueued} sent to LLM scoring"
        )


@dataclass
class RescoreStats:
    checked: int = 0
    newly_filtered: int = 0
    newly_shown: int = 0
    llm_enqueued: int = 0
    examples_filtered: list[str] = field(default_factory=list)
    examples_shown: list[str] = field(default_factory=list)

    def summary(self) -> str:
        return (
            f"{self.checked} jobs checked: {self.newly_filtered} newly filtered out, "
            f"{self.newly_shown} newly shown for review, {self.llm_enqueued} sent to LLM scoring"
        )


def filter_reason(title: str, eligibility: str, location_label: str, years_min: int | None, profile: SearchProfile) -> str | None:
    """Title, location and experience filters, in that order. The first that fails names the reason."""
    reason = title_exclusion(title, profile.title_exclude)
    if reason is None and eligibility == "ineligible":
        reason = f"location: not open to India ({location_label})"
    if reason is None and years_min is not None and years_min > profile.max_required_years:
        reason = f"experience: asks for {years_min}+ years"
    return reason


def relevance_reason(keyword_score: int, profile: SearchProfile) -> str | None:
    """Jobs that match too few of your skills are kept, but out of the review list."""
    if keyword_score < profile.min_keyword_score:
        return f"relevance: keyword score {keyword_score} is below {profile.min_keyword_score}"
    return None


def prepare(posting: JobPosting, profile: SearchProfile) -> PreparedJob:
    """Pure function: no database, no network. Easy to test."""
    canonical = canonical_url(posting.url)
    description_md = html_to_markdown(posting.description_html)
    eligibility = location_eligibility(posting.location, posting.location_restrictions, profile.eligible_location_terms)
    years_min, years_max = parse_experience(description_md)
    location_label = posting.location or ", ".join(posting.location_restrictions)
    reason = filter_reason(posting.title, eligibility, location_label, years_min, profile)

    return PreparedJob(
        posting=posting,
        canonical_url=canonical,
        url_hash=url_hash(canonical),
        dedupe_key=dedupe_key(posting.company_name, posting.title, posting.location),
        description_md=description_md,
        location_eligibility=eligibility,
        experience_min=years_min,
        experience_max=years_max,
        filtered_out=reason,
    )


def store_postings(
    conn: psycopg.Connection,
    postings: list[JobPosting],
    *,
    profile: SearchProfile,
    scorer: KeywordScorer,
    llm_enabled: bool,
    llm_min_keyword_score: int,
    company_id: UUID | None = None,
) -> StoreStats:
    stats = StoreStats(received=len(postings))
    for posting in postings:
        job = prepare(posting, profile)
        keyword = scorer.score(posting.title, job.description_md)
        if job.filtered_out is None:
            job = replace(job, filtered_out=relevance_reason(keyword.score, profile))
        with conn.transaction():  # one posting = one transaction: a bad row cannot undo the good ones
            inserted = _insert_job(conn, job, company_id)
            if inserted is None:
                conn.execute("UPDATE jobs SET last_seen_at = now() WHERE url_hash = %s", (job.url_hash,))
                stats.seen_again += 1
                continue

            job_id, duplicate_of = inserted
            stats.new += 1
            if duplicate_of is not None:
                stats.duplicates += 1
            if job.filtered_out is not None:
                stats.filtered += 1

            save_match(conn, job_id, profile.profile_version, SCORER_NAME, keyword.score, keyword.as_result())

            wants_llm = llm_enabled and job.filtered_out is None and duplicate_of is None
            if wants_llm and keyword.score >= llm_min_keyword_score and _enqueue_llm(conn, job_id, profile):
                stats.llm_enqueued += 1
    return stats


def rescore_jobs(
    conn: psycopg.Connection,
    *,
    profile: SearchProfile,
    scorer: KeywordScorer,
    llm_enabled: bool,
    llm_min_keyword_score: int,
    dry_run: bool = False,
) -> RescoreStats:
    """Apply the current search profile to every stored job: filters, keyword score, LLM queue.

    Run it after editing config/search_profile.json. Your approve and reject decisions are untouched.
    """
    stats = RescoreStats()
    rows = conn.execute(
        """SELECT id, title, company_name, location, location_eligibility, experience_min,
                  description_md, filtered_out, duplicate_of
           FROM jobs"""
    ).fetchall()
    for row in rows:
        stats.checked += 1
        keyword = scorer.score(row["title"], row["description_md"] or "")
        old = row["filtered_out"]
        # The stored location text may not list every restriction the source sent, so keep the old wording.
        location_label = old.removeprefix("location: not open to India (").removesuffix(")") if old and old.startswith("location:") else (row["location"] or "unknown")
        reason = filter_reason(row["title"], row["location_eligibility"], location_label, row["experience_min"], profile)
        reason = reason or relevance_reason(keyword.score, profile)

        label = f"{keyword.score:>3}  {row['title']} @ {row['company_name']}"
        if old is None and reason is not None:
            stats.newly_filtered += 1
            stats.examples_filtered.append(f"{label}  ({reason})")
        elif old is not None and reason is None:
            stats.newly_shown += 1
            stats.examples_shown.append(label)

        wants_llm = llm_enabled and reason is None and row["duplicate_of"] is None and keyword.score >= llm_min_keyword_score
        if dry_run:
            continue
        with conn.transaction():
            if reason != old:
                conn.execute("UPDATE jobs SET filtered_out = %s WHERE id = %s", (reason, row["id"]))
            save_match(conn, row["id"], profile.profile_version, SCORER_NAME, keyword.score, keyword.as_result())
            if wants_llm and _enqueue_llm(conn, row["id"], profile):
                stats.llm_enqueued += 1
    return stats


def _enqueue_llm(conn: psycopg.Connection, job_id: UUID, profile: SearchProfile) -> bool:
    """Queue one LLM fit score; the idempotency key stops a second call for the same job and profile."""
    return enqueue(
        conn,
        "score.llm",
        {"job_id": str(job_id), "profile_version": profile.profile_version},
        idempotency_key=f"score.llm:{job_id}:{profile.profile_version}",
    )


def _insert_job(conn: psycopg.Connection, job: PreparedJob, company_id: UUID | None) -> tuple[UUID, UUID | None] | None:
    """Insert a new job; return None if this exact URL is already stored.

    duplicate_of points at the first job with the same company|title|location
    from any source, so the review queue shows each job once.
    """
    posting = job.posting
    row = conn.execute(
        """
        INSERT INTO jobs (
            company_id, company_name, source, external_id, canonical_url, url_hash, dedupe_key,
            duplicate_of, title, location, remote_type, location_eligibility,
            experience_min, experience_max, description_md, posted_at, filtered_out, raw)
        VALUES (
            %(company_id)s, %(company_name)s, %(source)s, %(external_id)s, %(canonical_url)s, %(url_hash)s,
            %(dedupe_key)s,
            (SELECT id FROM jobs WHERE dedupe_key = %(dedupe_key)s AND duplicate_of IS NULL
             ORDER BY first_seen_at LIMIT 1),
            %(title)s, %(location)s, %(remote_type)s, %(eligibility)s,
            %(experience_min)s, %(experience_max)s, %(description_md)s, %(posted_at)s, %(filtered_out)s, %(raw)s)
        ON CONFLICT (url_hash) DO NOTHING
        RETURNING id, duplicate_of
        """,
        {
            "company_id": company_id,
            "company_name": posting.company_name,
            "source": posting.source,
            "external_id": posting.external_id,
            "canonical_url": job.canonical_url,
            "url_hash": job.url_hash,
            "dedupe_key": job.dedupe_key,
            "title": posting.title,
            "location": posting.location,
            "remote_type": posting.remote_type,
            "eligibility": job.location_eligibility,
            "experience_min": job.experience_min,
            "experience_max": job.experience_max,
            "description_md": job.description_md,
            "posted_at": posting.posted_at,
            "filtered_out": job.filtered_out,
            "raw": Jsonb(posting.raw),
        },
    ).fetchone()
    return (row["id"], row["duplicate_of"]) if row else None


def save_match(conn: psycopg.Connection, job_id: UUID, profile_version: int, scorer: str, score: int, result: dict[str, Any]) -> None:
    conn.execute(
        """
        INSERT INTO job_matches (job_id, profile_version, scorer, score, result)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (job_id, profile_version, scorer)
        DO UPDATE SET score = EXCLUDED.score, result = EXCLUDED.result, created_at = now()
        """,
        (job_id, profile_version, scorer, score, Jsonb(result)),
    )


def record_source_state(
    conn: psycopg.Connection,
    source: str,
    *,
    status: str,
    item_count: int | None = None,
    error: str | None = None,
    high_water_at: datetime | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO source_state (source, last_run_at, last_status, last_error, last_item_count, high_water_at, updated_at)
        VALUES (%(source)s, now(), %(status)s, %(error)s, %(count)s, %(high_water)s, now())
        ON CONFLICT (source) DO UPDATE SET
            last_run_at     = now(),
            last_status     = EXCLUDED.last_status,
            last_error      = EXCLUDED.last_error,
            last_item_count = COALESCE(EXCLUDED.last_item_count, source_state.last_item_count),
            high_water_at   = GREATEST(source_state.high_water_at, EXCLUDED.high_water_at),
            updated_at      = now()
        """,
        {"source": source, "status": status, "error": error, "count": item_count, "high_water": high_water_at},
    )


def high_water(conn: psycopg.Connection, source: str) -> datetime | None:
    row = conn.execute("SELECT high_water_at FROM source_state WHERE source = %s", (source,)).fetchone()
    return row["high_water_at"] if row else None
