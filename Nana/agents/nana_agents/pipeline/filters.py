"""Hard filters: cheap, deterministic checks that run before any scoring.

A job that fails a filter is still stored, with the reason in jobs.filtered_out,
so you can always audit what was hidden and why.
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from functools import lru_cache

_YEARS_BEFORE = re.compile(
    r"(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*)?\+?\s*(?:years?|yrs?)\b"
    r"(?:\s+of)?(?:\s+[\w/+.#-]+){0,4}?\s+experience",
    re.IGNORECASE,
)
_YEARS_AFTER = re.compile(
    r"experience\s*(?:of|:|-|–)?\s*(\d{1,2})\s*\+?\s*(?:(?:-|–|to)\s*(\d{1,2}))?\s*\+?\s*(?:years?|yrs?)\b",
    re.IGNORECASE,
)
_REMOTE_WORDS = re.compile(r"\b(?:fully\s+remote|remote|work\s+from\s+home|wfh|hybrid|on-?site)\b", re.IGNORECASE)
_PLACE_PUNCTUATION = " ,;-–/()|."


@lru_cache(maxsize=32)
def _word_pattern(words: tuple[str, ...]) -> re.Pattern[str]:
    alternatives = "|".join(re.escape(word).replace(r"\ ", r"\s+") for word in sorted(words, key=len, reverse=True))
    return re.compile(rf"\b(?:{alternatives})\b", re.IGNORECASE)


def title_exclusion(title: str, excluded_words: Sequence[str]) -> str | None:
    """Return a reason if the title contains an excluded word (whole words only)."""
    if not excluded_words:
        return None
    match = _word_pattern(tuple(excluded_words)).search(title)
    return f"title: '{match.group(0)}'" if match else None


def parse_experience(text: str) -> tuple[int | None, int | None]:
    """Find required years of experience, e.g. '3+ years of experience' or 'Experience: 2-4 years'.

    Returns (min, max). When the JD states several requirements, the strictest
    minimum wins, because that is the one a recruiter will hold you to.
    """
    minimums: list[int] = []
    maximums: list[int] = []
    for pattern in (_YEARS_BEFORE, _YEARS_AFTER):
        for match in pattern.finditer(text):
            low = int(match.group(1))
            high = int(match.group(2)) if match.group(2) else None
            if low > 30 or (high is not None and (high > 40 or high < low)):
                continue  # "founded 100 years ago" style noise
            minimums.append(low)
            if high is not None:
                maximums.append(high)
    return (max(minimums) if minimums else None, max(maximums) if maximums else None)


def location_eligibility(location: str | None, restrictions: Sequence[str], eligible_terms: Sequence[str]) -> str:
    """Can someone in India take this job? Returns 'eligible', 'ineligible' or 'unknown'.

    Rules, in order:
    1. Any location text names an eligible place (India, an Indian city, Worldwide, APAC...) -> eligible.
    2. The source listed explicit restrictions and none matched -> ineligible.
    3. The location names some other place ("Remote - Germany", "Boston") -> ineligible.
    4. Only "Remote" or nothing at all -> unknown. Unknown jobs are kept, never hidden.
    """
    texts = [text for text in (*restrictions, location or "") if text and text.strip()]
    if not texts:
        return "unknown"
    if any(_word_pattern(tuple(eligible_terms)).search(text) for text in texts):
        return "eligible"
    if restrictions:
        return "ineligible"
    leftover = _REMOTE_WORDS.sub("", location or "").strip(_PLACE_PUNCTUATION)
    return "ineligible" if leftover else "unknown"
