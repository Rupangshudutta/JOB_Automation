"""Refine one resume for one job, again and again, until it scores 98 or nothing true is left to improve.

Each round the AI writes a draft, code checks it for anything your facts do not support (tailor.validate), code
scores it (ats.score_resume), and the AI is told exactly what is still weak. The best draft so far is always kept,
so a bad round never makes the resume worse.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from nana_agents.errors import LLMOutputError
from nana_agents.profile import SearchProfile
from nana_agents.tailoring.ats import TARGET, AtsReport, JobKeyword, Matcher, add_wording, fact_lines, score_resume
from nana_agents.tailoring.facts import FactStore, JsonLLM
from nana_agents.tailoring.tailor import SYSTEM_PROMPT, TailorDraft, _job_prompt, build_content, validate

log = logging.getLogger(__name__)

# A round costs money, and one that brings nothing new says the next will not either.
MAX_ROUNDS = 8
STALE_ROUNDS = 2


@dataclass
class Refined:
    content: dict[str, Any] | None  # None when no draft passed the truth checks
    report: AtsReport
    rounds: int
    problems: list[str]
    note: str = ""


def refine(llm: JsonLLM, facts: FactStore, profile: SearchProfile, matcher: Matcher, keywords: list[JobKeyword], start: dict[str, Any], *,
           title: str, company: str, description: str, on_round: Callable[[int, int], None] = lambda _round, _score: None,
           stop_on: type[Exception] | tuple[type[Exception], ...] = ()) -> Refined:
    """`start` is the resume as it is: its score is the one to beat. `stop_on` errors end the loop and keep the best draft."""
    lines = fact_lines(facts)
    supported = [k.term for k in keywords if matcher.supports(k.term, lines)]
    unsupported = [k.term for k in keywords if k.term not in supported]
    base = _job_prompt(facts, title, company, description) + (
        "\n\nWords from the job that FACTS supports. Use them, in this wording, where they are true: " + (", ".join(supported) or "none")
        + "\nWords from the job that FACTS does not support. Never use them: " + (", ".join(unsupported) or "none"))
    best = Refined(None, score_resume(start, facts, keywords, title, matcher), 0, [])
    user, stale = base, 0
    for number in range(1, MAX_ROUNDS + 1):
        try:
            draft = llm.complete_json(SYSTEM_PROMPT, user, TailorDraft)
        except LLMOutputError as exc:
            best.note = str(exc)
            break
        except stop_on as exc:  # the budget or the time is used up
            if getattr(exc, "stopped", False):
                raise  # the person pressed Stop
            best.note = str(exc)
            break
        best.rounds = number
        problems = validate(draft, facts, profile)
        if problems:
            best.problems, stale = problems, stale + 1
            user = base + "\n\nYour previous draft was rejected by the checker:\n- " + "\n- ".join(problems[:20])
        else:
            content = add_wording(build_content(draft, facts), facts, keywords, title, matcher)
            report = score_resume(content, facts, keywords, title, matcher)
            stale = 0 if best.content is None or report.score > best.report.score else stale + 1
            if best.content is None or report.score > best.report.score:
                best.content, best.report, best.problems = content, report, []
            on_round(number, best.report.score)
            if best.report.score >= TARGET or not report.only_listed:
                break  # done, or everything your facts can say is already in: only you can add more
            user = base + "\n\nYour previous draft:\n" + draft.model_dump_json() + (
                f"\n\nIt scored {report.score} of 100. FACTS shows these in real work, but the draft only lists them as skills. Reword or bring back "
                "the bullets that are about them, or the summary, so that they are named there: " + ", ".join(report.only_listed))
        if stale >= STALE_ROUNDS:
            break
    log.info("refine: %s at %s: %d of 100 after %d round(s)", title, company, best.report.score, best.rounds)
    return best
