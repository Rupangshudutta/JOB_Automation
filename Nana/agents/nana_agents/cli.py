"""Command line: `uv run nana <command>`. Run `uv run nana --help` for the list."""
from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

from nana_agents.config import get_settings
from nana_agents.db import connect
from nana_agents.harness.handlers import HANDLERS, check_contract
from nana_agents.harness.worker import Worker
from nana_agents.llm.client import make_client
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.pipeline.store import prepare, rescore_jobs, store_postings
from nana_agents.profile import load_profile
from nana_agents.scouts import ats, feeds
from nana_agents.scouts.base import PoliteClient, ScoutResult


def _http(settings) -> PoliteClient:
    return PoliteClient(settings.http_user_agent, min_interval_s=settings.http_min_interval_s)


def cmd_llm_check(_args: argparse.Namespace) -> int:
    settings = get_settings()
    print(f"Checking {settings.llm_base_url} (model setting: {settings.llm_model})")
    steps = make_client(settings).check()
    for step in steps:
        print(f"  [{'PASS' if step.ok else 'FAIL'}] {step.name}: {step.detail}")
    return 0 if steps and steps[0].ok and any(s.ok for s in steps if s.name.startswith("JSON")) else 1


def cmd_worker(args: argparse.Namespace) -> int:
    settings = get_settings()
    check_contract(settings.contract_path)
    handlers = {name: fn for name, fn in HANDLERS.items() if not args.types or name in args.types}
    with connect(settings.database_url) as conn, _http(settings) as http:
        worker = Worker(conn, handlers, settings=settings, profile=load_profile(settings.search_profile_path), http=http)
        if args.until_empty:
            print(f"ran {worker.drain()} task(s); queue is empty")
        else:
            worker.run_forever()
    return 0


def _scout_result(args: argparse.Namespace, http: PoliteClient, profile) -> ScoutResult:
    if args.source == "himalayas":
        return feeds.fetch_himalayas_feed(http, high_water=None, max_pages=args.pages)
    if args.source == "himalayas_search":
        return feeds.fetch_himalayas_search(http, profile.search_queries, pages_per_query=args.pages)
    if args.source == "remoteok":
        return feeds.fetch_remoteok(http)
    if args.source == "wwr":
        return feeds.fetch_wwr(http)
    if args.source == "remotive":
        return feeds.fetch_remotive(http)
    ats_type, slug = ats.detect_ats(args.board_url)
    return ats.fetch_board(http, ats_type, slug, args.company or slug)


def cmd_scout(args: argparse.Namespace) -> int:
    """Run one scout directly, outside the queue: handy for learning and debugging an adapter."""
    settings = get_settings()
    profile = load_profile(settings.search_profile_path)
    scorer = KeywordScorer(profile)
    with _http(settings) as http:
        result = _scout_result(args, http, profile)
    print(f"{len(result.postings)} postings, {result.skipped} skipped, {result.pages} page(s)")
    if args.dry_run:
        for posting in result.postings[: args.show]:
            job = prepare(posting, profile)
            score = scorer.score(posting.title, job.description_md).score
            status = job.filtered_out or f"{job.location_eligibility}, keyword score {score}"
            print(f"- {posting.title} @ {posting.company_name} [{posting.location or '-'}] -> {status}")
        return 0
    with connect(settings.database_url) as conn:
        stats = store_postings(
            conn, result.postings, profile=profile, scorer=scorer,
            llm_enabled=settings.llm_enabled, llm_min_keyword_score=settings.llm_min_keyword_score,
        )
    print(stats.summary())
    return 0


def cmd_rescore(args: argparse.Namespace) -> int:
    """Re-apply config/search_profile.json to every stored job, e.g. after adding skills or a threshold."""
    settings = get_settings()
    profile = load_profile(settings.search_profile_path)
    with connect(settings.database_url) as conn:
        stats = rescore_jobs(
            conn, profile=profile, scorer=KeywordScorer(profile), dry_run=args.dry_run,
            llm_enabled=settings.llm_enabled, llm_min_keyword_score=settings.llm_min_keyword_score,
        )
    for heading, examples in (("Newly filtered out:", stats.examples_filtered), ("Newly shown for review:", stats.examples_shown)):
        if examples:
            print(heading)
            for line in examples[: args.show]:
                print(f"  {line}")
            if len(examples) > args.show:
                print(f"  ... and {len(examples) - args.show} more")
    print(("[dry run, nothing saved] " if args.dry_run else "") + stats.summary())
    return 0


def cmd_resume_import(args: argparse.Namespace) -> int:
    """Turn the resume PDF into the verified fact store (cv/resume_master.json) that tailoring uses."""
    from nana_agents.tailoring.facts import import_resume, pdf_text, save_facts

    settings = get_settings()
    pdf = args.pdf or settings.resume_pdf_path
    facts = import_resume(make_client(settings), pdf_text(pdf))
    save_facts(facts, settings.resume_master_path)
    bullets = facts.bullets()
    print(f"Read {pdf.name}: {len(facts.entries)} entries, {len(bullets)} bullets, {len(facts.skills())} skills.")
    for entry in facts.entries:
        print(f"  [{entry.id}] {entry.title}{' @ ' + entry.organization if entry.organization else ''}: "
              f"{sum(len(g.bullets) for g in entry.groups)} bullets")
    print(f"Every bullet and skill was checked word for word against the PDF. Saved to {settings.resume_master_path}")
    print("Open that file and check it once: tailoring can only use what is in it.")
    return 0


def cmd_company_add(args: argparse.Namespace) -> int:
    ats_type, slug = ats.detect_ats(args.careers_url)
    settings = get_settings()
    with connect(settings.database_url) as conn:
        row = conn.execute(
            """
            INSERT INTO companies (name, ats_type, ats_slug, careers_url, size_band)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (ats_type, ats_slug) DO UPDATE SET active = true, careers_url = EXCLUDED.careers_url
            RETURNING id, name
            """,
            (args.name or slug, ats_type, slug, args.careers_url, args.size),
        ).fetchone()
    print(f"{row['name']} ({ats_type}/{slug}) saved as company {row['id']}. The scheduler will pick it up.")
    return 0


def cmd_jobs(args: argparse.Namespace) -> int:
    """Print the review queue: the best-scoring jobs you have not decided on yet."""
    settings = get_settings()
    with connect(settings.database_url) as conn:
        rows = conn.execute(
            """
            SELECT j.title, j.company_name, j.location, j.source, j.canonical_url, s.score
            FROM jobs j
            JOIN LATERAL (
                SELECT max(score) FILTER (WHERE scorer LIKE 'llm:%%') AS llm, max(score) FILTER (WHERE scorer = 'keyword-v1') AS kw
                FROM job_matches m WHERE m.job_id = j.id
            ) m ON true
            CROSS JOIN LATERAL (SELECT COALESCE(m.llm, m.kw, 0) AS score) s
            LEFT JOIN applications a ON a.job_id = j.id
            WHERE j.filtered_out IS NULL AND j.duplicate_of IS NULL
              AND (a.status IS NULL OR a.status = 'pending_review')
              AND s.score >= %s
            ORDER BY s.score DESC, j.first_seen_at DESC
            LIMIT %s
            """,
            (args.min_score, args.limit),
        ).fetchall()
    for row in rows:
        print(f"{row['score']:>3}  {row['title']} @ {row['company_name']} [{row['location'] or '-'}] ({row['source']})\n     {row['canonical_url']}")
    print(f"{len(rows)} job(s) waiting for review")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="nana", description="Nana job search: Python workers")
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("llm-check", help="test the LLM server in .env").set_defaults(func=cmd_llm_check)

    worker = commands.add_parser("worker", help="run tasks from the queue")
    worker.add_argument("--until-empty", action="store_true", help="stop when no task is ready (default: run forever)")
    worker.add_argument("--types", nargs="*", help="only these task types")
    worker.set_defaults(func=cmd_worker)

    scout = commands.add_parser("scout", help="run one job finder now, outside the queue")
    scout.add_argument("source", choices=["himalayas", "himalayas_search", "remoteok", "wwr", "remotive", "board"])
    scout.add_argument("--board-url", help="careers URL for source 'board' (Greenhouse, Lever or Ashby)")
    scout.add_argument("--company", help="company name for source 'board'")
    scout.add_argument("--pages", type=int, default=2, help="pages to fetch for Himalayas")
    scout.add_argument("--dry-run", action="store_true", help="print what would be stored, store nothing")
    scout.add_argument("--show", type=int, default=20, help="postings to print with --dry-run")
    scout.set_defaults(func=cmd_scout)

    company = commands.add_parser("company", help="manage watched companies")
    company_commands = company.add_subparsers(dest="company_command", required=True)
    add = company_commands.add_parser("add", help="watch a company's Greenhouse, Lever or Ashby board")
    add.add_argument("careers_url")
    add.add_argument("--name")
    add.add_argument("--size", choices=["large", "mid", "small", "unknown"], default="unknown")
    add.set_defaults(func=cmd_company_add)

    rescore = commands.add_parser("rescore", help="re-apply the search profile to every stored job")
    rescore.add_argument("--dry-run", action="store_true", help="print what would change, save nothing")
    rescore.add_argument("--show", type=int, default=15, help="examples to print per change")
    rescore.set_defaults(func=cmd_rescore)

    resume = commands.add_parser("resume", help="your resume fact store (Phase 2)")
    resume_commands = resume.add_subparsers(dest="resume_command", required=True)
    resume_import = resume_commands.add_parser("import", help="read cv/Resume.pdf into cv/resume_master.json")
    resume_import.add_argument("--pdf", type=Path, help="a different resume PDF")
    resume_import.set_defaults(func=cmd_resume_import)

    jobs = commands.add_parser("jobs", help="show the review queue")
    jobs.add_argument("--limit", type=int, default=20)
    jobs.add_argument("--min-score", type=int, default=0)
    jobs.set_defaults(func=cmd_jobs)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    # Job titles hold any character; the Windows console's default code page would crash on them.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    if args.command == "scout" and args.source == "board" and not args.board_url:
        print("scout board needs --board-url", file=sys.stderr)
        return 2
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
