"""Database connection helper."""
from __future__ import annotations

import psycopg
from psycopg.rows import dict_row


def connect(database_url: str) -> psycopg.Connection:
    """Open an autocommit connection that returns rows as dicts.

    Autocommit means each statement commits on its own. Code that must write
    several rows atomically wraps them in `with conn.transaction():`.
    """
    return psycopg.connect(database_url, autocommit=True, row_factory=dict_row)
