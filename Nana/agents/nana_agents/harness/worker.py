"""The worker loop: claim a task, run its handler, record the outcome."""
from __future__ import annotations

import logging
import os
import socket
import time
from collections.abc import Mapping

import psycopg

from nana_agents.config import Settings
from nana_agents.errors import PermanentError
from nana_agents.harness import queue
from nana_agents.harness.handlers import Handler, TaskContext
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.profile import SearchProfile
from nana_agents.scouts.base import PoliteClient

log = logging.getLogger(__name__)

REAP_EVERY_S = 60


class Worker:
    def __init__(
        self,
        conn: psycopg.Connection,
        handlers: Mapping[str, Handler],
        *,
        settings: Settings,
        profile: SearchProfile,
        http: PoliteClient,
        worker_id: str | None = None,
    ) -> None:
        self._conn = conn
        self._handlers = dict(handlers)
        self._settings = settings
        self._profile = profile
        self._scorer = KeywordScorer(profile)
        self._http = http
        self.worker_id = worker_id or f"{socket.gethostname()}:{os.getpid()}"

    def run_once(self) -> bool:
        """Run at most one task. Returns False when nothing was ready."""
        task = queue.claim(self._conn, self.worker_id, list(self._handlers))
        if task is None:
            return False
        log.info("task %s (%s) started, attempt %d/%d", task.id, task.type, task.attempts, task.max_attempts)
        ctx = TaskContext(
            conn=self._conn, task=task, settings=self._settings, profile=self._profile, scorer=self._scorer, http=self._http
        )
        try:
            self._handlers[task.type](ctx)
        except PermanentError as exc:
            queue.fail(self._conn, task, _describe(exc), permanent=True)
            log.warning("task %s (%s) is dead, will not retry: %s", task.id, task.type, exc)
        except Exception as exc:  # noqa: BLE001  every failure is recorded on the task, never swallowed
            status = queue.fail(self._conn, task, _describe(exc))
            log.exception("task %s (%s) failed; now %s", task.id, task.type, status)
        else:
            queue.complete(self._conn, task.id)
        return True

    def drain(self) -> int:
        """Run tasks until none are ready. Returns how many ran."""
        ran = 0
        while self.run_once():
            ran += 1
        return ran

    def run_forever(self) -> None:
        log.info("worker %s waiting for tasks: %s", self.worker_id, ", ".join(sorted(self._handlers)))
        last_reap = 0.0
        while True:
            if time.monotonic() - last_reap > REAP_EVERY_S:
                if reaped := queue.reap_stuck(self._conn, self._settings.task_lock_timeout_s):
                    log.warning("requeued %d task(s) whose worker stopped responding", reaped)
                last_reap = time.monotonic()
            if not self.run_once():
                time.sleep(self._settings.worker_poll_interval_s)


def _describe(exc: BaseException) -> str:
    return f"{type(exc).__name__}: {exc}"
