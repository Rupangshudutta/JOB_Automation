"""The task queue on PostgreSQL (design section 5).

Node enqueues; Python workers claim, run and finish tasks. Delivery is
at-least-once: a task can run twice if a worker dies after doing the work but
before marking it done, so every handler must be safe to repeat (idempotent).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

CLAIM_SQL = """
UPDATE tasks
SET    status = 'running',
       locked_by = %(worker)s,
       locked_at = now(),
       attempts = attempts + 1
WHERE  id = (
    SELECT id
    FROM   tasks
    WHERE  status = 'queued'
      AND  run_after <= now()
      AND  type = ANY(%(types)s)
    ORDER  BY priority DESC, run_after
    LIMIT  1
    FOR UPDATE SKIP LOCKED
)
RETURNING id, type, payload, attempts, max_attempts
"""


@dataclass(frozen=True)
class Task:
    id: UUID
    type: str
    payload: dict[str, Any]
    attempts: int
    max_attempts: int


def enqueue(
    conn: psycopg.Connection,
    task_type: str,
    payload: dict[str, Any] | None = None,
    *,
    idempotency_key: str | None = None,
    priority: int = 0,
    delay_s: float = 0,
) -> bool:
    """Add a task. Returns False if a task with the same idempotency_key already exists."""
    row = conn.execute(
        """
        INSERT INTO tasks (type, payload, idempotency_key, priority, run_after)
        VALUES (%s, %s, %s, %s, now() + make_interval(secs => %s))
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id
        """,
        (task_type, Jsonb(payload or {}), idempotency_key, priority, delay_s),
    ).fetchone()
    return row is not None


def claim(conn: psycopg.Connection, worker_id: str, task_types: list[str]) -> Task | None:
    row = conn.execute(CLAIM_SQL, {"worker": worker_id, "types": task_types}).fetchone()
    return Task(**row) if row else None


def complete(conn: psycopg.Connection, task_id: UUID) -> None:
    conn.execute(
        """
        UPDATE tasks
        SET status = 'done', finished_at = now(), locked_by = NULL, locked_at = NULL, last_error = NULL
        WHERE id = %s AND status = 'running'
        """,
        (task_id,),
    )


def retry_delay_s(attempts: int) -> int:
    """30 s, 60 s, 120 s, ... capped at one hour."""
    return min(30 * 2 ** max(attempts - 1, 0), 3600)


def fail(conn: psycopg.Connection, task: Task, error: str, *, permanent: bool = False) -> str:
    """Record a failure. Returns the new status: 'queued' (will retry later) or 'dead'."""
    row = conn.execute(
        """
        UPDATE tasks
        SET status      = CASE WHEN %(permanent)s OR attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
            finished_at = CASE WHEN %(permanent)s OR attempts >= max_attempts THEN now() END,
            run_after   = now() + make_interval(secs => %(delay)s),
            locked_by   = NULL,
            locked_at   = NULL,
            last_error  = %(error)s
        WHERE id = %(id)s
        RETURNING status
        """,
        {"permanent": permanent, "delay": retry_delay_s(task.attempts), "error": error[:2000], "id": task.id},
    ).fetchone()
    return row["status"] if row else "missing"


def reap_stuck(conn: psycopg.Connection, lock_timeout_s: int) -> int:
    """Requeue tasks whose worker vanished (crash, laptop sleep). Returns how many."""
    cursor = conn.execute(
        """
        UPDATE tasks
        SET status      = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
            finished_at = CASE WHEN attempts >= max_attempts THEN now() END,
            locked_by   = NULL,
            locked_at   = NULL,
            last_error  = 'worker stopped responding before finishing (lock timed out)'
        WHERE status = 'running' AND locked_at < now() - make_interval(secs => %s)
        """,
        (lock_timeout_s,),
    )
    return cursor.rowcount
