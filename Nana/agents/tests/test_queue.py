"""The task queue and worker against a real PostgreSQL (needs NANA_TEST_DATABASE_URL, see conftest.py)."""
from __future__ import annotations

import httpx

from conftest import make_settings
from nana_agents.db import connect
from nana_agents.errors import PermanentError
from nana_agents.harness import queue
from nana_agents.harness.worker import Worker
from nana_agents.scouts.base import PoliteClient


def _row(db, task_id):
    return db.execute(
        "SELECT status, attempts, last_error, run_after > now() AS backing_off FROM tasks WHERE id = %s", (task_id,)
    ).fetchone()


def test_retry_delay_doubles_and_is_capped_at_one_hour():
    assert [queue.retry_delay_s(n) for n in (1, 2, 3, 4)] == [30, 60, 120, 240]
    assert queue.retry_delay_s(20) == 3600


def test_enqueue_with_the_same_key_adds_one_task(db):
    key = "discover.remoteok:2026-11-06T10:00"
    assert queue.enqueue(db, "discover.remoteok", idempotency_key=key) is True
    assert queue.enqueue(db, "discover.remoteok", idempotency_key=key) is False
    assert db.execute("SELECT count(*) AS n FROM tasks").fetchone()["n"] == 1


def test_claim_takes_the_highest_priority_task_that_is_due(db):
    queue.enqueue(db, "t", {"name": "low"})
    queue.enqueue(db, "t", {"name": "high"}, priority=10)
    queue.enqueue(db, "t", {"name": "later"}, priority=99, delay_s=3600)
    assert queue.claim(db, "w", ["t"]).payload == {"name": "high"}
    assert queue.claim(db, "w", ["t"]).payload == {"name": "low"}
    assert queue.claim(db, "w", ["t"]) is None  # "later" is not due for an hour


def test_claim_ignores_task_types_the_worker_does_not_handle(db):
    queue.enqueue(db, "score.llm")
    assert queue.claim(db, "w", ["discover.remoteok"]) is None


def test_two_workers_never_claim_the_same_task(db, database_url):
    queue.enqueue(db, "t", {"n": 1})
    queue.enqueue(db, "t", {"n": 2})
    with connect(database_url) as other:
        # Without SKIP LOCKED, worker B would wait for worker A's row lock and fail after 2 s.
        other.execute("SET lock_timeout = '2s'")
        with db.transaction():  # worker A has claimed a task but not committed yet
            first = queue.claim(db, "worker-a", ["t"])
            second = queue.claim(other, "worker-b", ["t"])
    assert first is not None and second is not None
    assert first.id != second.id


def test_failed_task_backs_off_then_dies_after_max_attempts(db):
    queue.enqueue(db, "t")
    db.execute("UPDATE tasks SET max_attempts = 2")

    task = queue.claim(db, "w", ["t"])
    assert queue.fail(db, task, "SourceError: timed out") == "queued"
    row = _row(db, task.id)
    assert row["backing_off"] and row["last_error"] == "SourceError: timed out"
    assert queue.claim(db, "w", ["t"]) is None  # still waiting out the 30 s back-off

    db.execute("UPDATE tasks SET run_after = now()")  # skip the wait
    task = queue.claim(db, "w", ["t"])
    assert task.attempts == 2
    assert queue.fail(db, task, "SourceError: timed out again") == "dead"


def test_permanent_failure_is_not_retried(db):
    queue.enqueue(db, "t")
    task = queue.claim(db, "w", ["t"])
    assert queue.fail(db, task, "SourceGone: 404", permanent=True) == "dead"
    assert _row(db, task.id)["attempts"] == 1


def test_reaper_requeues_only_tasks_whose_worker_went_quiet(db):
    queue.enqueue(db, "t", {"n": 1})
    queue.enqueue(db, "t", {"n": 2})
    stuck = queue.claim(db, "crashed-worker", ["t"])
    busy = queue.claim(db, "busy-worker", ["t"])
    db.execute("UPDATE tasks SET locked_at = now() - interval '1 hour' WHERE id = %s", (stuck.id,))

    assert queue.reap_stuck(db, lock_timeout_s=900) == 1
    assert _row(db, stuck.id)["status"] == "queued"
    assert "lock timed out" in _row(db, stuck.id)["last_error"]
    assert _row(db, busy.id)["status"] == "running"  # still inside its lock time: left alone


def test_worker_records_success_retryable_failure_and_permanent_failure(db, profile):
    def succeeds(_ctx) -> None:
        return None

    def times_out(_ctx) -> None:
        raise TimeoutError("source took too long")

    def gone(_ctx) -> None:
        raise PermanentError("company not found")

    for task_type in ("succeeds", "times_out", "gone"):
        queue.enqueue(db, task_type)
    no_network = PoliteClient(
        "Nana-test", min_interval_s=0, transport=httpx.MockTransport(lambda _r: httpx.Response(500)), sleep=lambda _s: None
    )
    worker = Worker(
        db,
        {"succeeds": succeeds, "times_out": times_out, "gone": gone},
        settings=make_settings(),
        profile=profile,
        http=no_network,
        worker_id="test-worker",
    )

    assert worker.drain() == 3  # the failed task is back in the queue, but not due for 30 s
    rows = {row["type"]: row for row in db.execute("SELECT type, status, last_error FROM tasks")}
    assert rows["succeeds"]["status"] == "done"
    assert rows["times_out"]["status"] == "queued"
    assert rows["times_out"]["last_error"] == "TimeoutError: source took too long"
    assert rows["gone"]["status"] == "dead"
