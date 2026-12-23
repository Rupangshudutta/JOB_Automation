"""Application status changes made by agents (actor 'agent' in application_events).

The allowed moves are the table in apps/api/src/jobs/state-machine.ts. Each call names the
statuses it may move *from*, so the UPDATE is a guard: if you rejected the job a moment ago,
or another run already moved it, nothing changes and the caller sees False.
"""
from __future__ import annotations

from typing import Any
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb


def move_application(
    conn: psycopg.Connection, application_id: UUID | str, from_statuses: tuple[str, ...], to: str,
    detail: dict[str, Any] | None = None,
) -> bool:
    with conn.transaction():
        row = conn.execute(
            """
            WITH old AS (SELECT id, status FROM applications WHERE id = %(id)s AND status = ANY(%(from)s) FOR UPDATE)
            UPDATE applications a SET status = %(to)s, updated_at = now()
            FROM old WHERE a.id = old.id
            RETURNING old.status AS from_status
            """,
            {"id": application_id, "from": list(from_statuses), "to": to},
        ).fetchone()
        if row is None:
            return False
        conn.execute(
            """INSERT INTO application_events (application_id, from_status, to_status, actor, detail)
               VALUES (%s, %s, %s, 'agent', %s)""",
            (application_id, row["from_status"], to, Jsonb(detail) if detail else None),
        )
    return True
