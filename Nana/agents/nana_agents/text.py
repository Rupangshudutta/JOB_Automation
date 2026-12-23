"""Text helpers: URL canonicalization, dedupe keys, HTML to Markdown."""
from __future__ import annotations

import hashlib
import re
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from markdownify import markdownify

_TRACKING_PARAMS = {"ref", "source", "src", "gh_src", "trk", "refid", "trackingid", "lever-source", "lever-origin"}
_SCRIPT_OR_STYLE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
_BLANK_LINES = re.compile(r"\n{3,}")
_NON_WORD = re.compile(r"[^\w]+")


def _is_tracking(param: str) -> bool:
    name = param.lower()
    return name.startswith("utm_") or name in _TRACKING_PARAMS


def canonical_url(url: str) -> str:
    """One spelling per job page, so the same job never gets two rows.

    Lowercases scheme and host, drops tracking parameters and the #fragment,
    sorts the remaining query parameters, and removes a trailing slash.
    The path keeps its case, because some sites treat /Job/ and /job/ differently.
    """
    parts = urlsplit(url.strip())
    scheme = (parts.scheme or "https").lower()
    host = (parts.hostname or "").lower()
    if parts.port and parts.port not in (80, 443):
        host = f"{host}:{parts.port}"
    path = re.sub(r"/{2,}", "/", parts.path).rstrip("/") or "/"
    query = urlencode(sorted((k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if not _is_tracking(k)))
    return urlunsplit((scheme, host, path, query, ""))


def url_hash(canonical: str) -> str:
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def normalize_words(value: str | None) -> str:
    return " ".join(_NON_WORD.sub(" ", (value or "").lower()).split())


def dedupe_key(company: str, title: str, location: str | None) -> str:
    """Catches the same job listed by two sources under different URLs."""
    return "|".join((normalize_words(company), normalize_words(title), normalize_words(location)))


def html_to_markdown(html: str | None) -> str:
    """Job descriptions arrive as HTML; store them as readable Markdown.

    Links survive as [text](href), which keeps mailto: addresses visible to the
    Phase 4 email finder (design section 9).
    """
    if not html:
        return ""
    cleaned = _SCRIPT_OR_STYLE.sub("", html)
    markdown = markdownify(cleaned, heading_style="ATX", bullets="-")
    return _BLANK_LINES.sub("\n\n", markdown).strip()
