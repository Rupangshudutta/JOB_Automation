"""Keyword pre-score: instant, explainable, no LLM needed.

Every job gets this score. Only jobs above NANA_LLM_MIN_KEYWORD_SCORE are sent
to the slow local LLM, so the model's time goes to the promising ones.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass

from nana_agents.profile import SearchProfile

SCORER_NAME = "keyword-v1"


@dataclass(frozen=True)
class KeywordScore:
    score: int
    points: int
    matched: list[str]
    title_matched: list[str]

    def as_result(self) -> dict[str, object]:
        return asdict(self)


class KeywordScorer:
    def __init__(self, profile: SearchProfile) -> None:
        self._target = profile.score_target_points
        self._terms = [
            (term.name, term.weight, re.compile(r"(?<!\w)(?:" + "|".join(term.patterns) + r")(?!\w)", re.IGNORECASE))
            for term in profile.terms
        ]

    def score(self, title: str, description: str) -> KeywordScore:
        """Each matched skill earns its weight; a match in the title earns double.

        The total is capped at score_target_points and scaled to 0-100, so a JD
        that hits every core skill scores 100 and one that hits none scores 0.
        """
        points = 0
        matched: list[str] = []
        title_matched: list[str] = []
        for name, weight, pattern in self._terms:
            in_title = pattern.search(title) is not None
            if in_title or pattern.search(description):
                matched.append(name)
                points += weight * (2 if in_title else 1)
                if in_title:
                    title_matched.append(name)
        score = round(100 * min(points, self._target) / self._target)
        return KeywordScore(score=score, points=points, matched=matched, title_matched=title_matched)
