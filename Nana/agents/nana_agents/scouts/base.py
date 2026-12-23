"""What every scout shares: the normalized posting and a polite HTTP client."""
from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

import httpx

from nana_agents.errors import SourceBlocked, SourceError, SourceGone

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class JobPosting:
    """One job as a source described it, before Nana's own processing.

    Adapters fill only what the source actually says. Unknown stays None or
    'unknown'; an adapter never guesses a location, a title or a date.
    """

    source: str
    url: str
    title: str
    company_name: str
    external_id: str | None = None
    location: str | None = None
    location_restrictions: tuple[str, ...] = ()
    remote_type: str = "unknown"
    description_html: str | None = None
    posted_at: datetime | None = None
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass
class ScoutResult:
    postings: list[JobPosting]
    skipped: int = 0
    pages: int = 0


def from_unix(seconds: float | int | None) -> datetime | None:
    if seconds in (None, ""):
        return None
    return datetime.fromtimestamp(float(seconds), tz=timezone.utc)


def from_iso(value: str | None) -> datetime | None:
    """Parse ISO 8601. A value without a timezone is assumed to be UTC."""
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


class PoliteClient:
    """An httpx client that behaves like a considerate visitor.

    - Sends an honest User-Agent that names Nana, not a disguised browser string.
    - Waits at least `min_interval_s` between two requests to the same host.
    - Retries timeouts, 5xx and 429 a few times with growing pauses, honouring Retry-After.
    - Turns 403 and persistent 429 into SourceBlocked, and 404/410 into SourceGone,
      so a blocked source is never mistaken for "no new jobs today".
    """

    RETRYABLE_STATUS = {429, 500, 502, 503, 504}

    def __init__(
        self,
        user_agent: str,
        *,
        min_interval_s: float = 2.0,
        timeout_s: float = 30.0,
        max_attempts: int = 3,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._client = httpx.Client(
            headers={"User-Agent": user_agent, "Accept": "application/json, application/rss+xml;q=0.9, */*;q=0.5"},
            timeout=timeout_s,
            follow_redirects=True,
            transport=transport,
        )
        self._min_interval_s = min_interval_s
        self._max_attempts = max_attempts
        self._sleep = sleep
        self._last_request_at: dict[str, float] = {}

    def get(self, url: str, params: dict[str, Any] | None = None) -> httpx.Response:
        host = urlsplit(url).hostname or url
        for attempt in range(1, self._max_attempts + 1):
            self._wait_for_turn(host)
            try:
                response = self._client.get(url, params=params)
            except httpx.TransportError as exc:
                if attempt == self._max_attempts:
                    raise SourceError(f"{host}: {type(exc).__name__}: {exc}") from exc
                self._back_off(attempt, None)
                continue

            status = response.status_code
            if status == 403:
                raise SourceBlocked(f"{host} answered 403 Forbidden")
            if status in (404, 410):
                raise SourceGone(f"{host} answered {status} for {response.url}")
            if status in self.RETRYABLE_STATUS:
                if attempt == self._max_attempts:
                    if status == 429:
                        raise SourceBlocked(f"{host} kept answering 429 Too Many Requests")
                    raise SourceError(f"{host} answered {status} after {attempt} attempts")
                self._back_off(attempt, response.headers.get("Retry-After"))
                continue
            if status >= 400:
                raise SourceError(f"{host} answered {status} for {response.url}")
            return response
        raise SourceError(f"{host}: no usable response")

    def get_json(self, url: str, params: dict[str, Any] | None = None) -> Any:
        response = self.get(url, params)
        try:
            return response.json()
        except ValueError as exc:
            raise SourceError(f"{response.url} did not return valid JSON") from exc

    def get_text(self, url: str, params: dict[str, Any] | None = None) -> str:
        return self.get(url, params).text

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> PoliteClient:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self.close()

    def _wait_for_turn(self, host: str) -> None:
        last = self._last_request_at.get(host)
        if last is not None:
            remaining = self._min_interval_s - (time.monotonic() - last)
            if remaining > 0:
                self._sleep(remaining)
        self._last_request_at[host] = time.monotonic()

    def _back_off(self, attempt: int, retry_after: str | None) -> None:
        delay = float(min(2**attempt, 60))
        if retry_after and retry_after.strip().isdigit():
            delay = float(min(int(retry_after), 300))
        log.info("waiting %.0fs before retrying (attempt %d)", delay, attempt)
        self._sleep(delay)
