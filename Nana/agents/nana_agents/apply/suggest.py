"""Suggested answers for the questions a form asks and Nana does not know yet.

Suggestions only: each one waits on the site for the person to check, change and confirm. Two sources, in order:
1. an answer you gave before to nearly the same question (plain code, nothing leaves this computer);
2. the AI, for questions your resume can answer. Sensitive questions (salary, visa, notice, health...) and
   questions about your past with that employer are never sent to it, and an answer that claims something your resume does not show is thrown away.
"""
from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from dataclasses import replace

import psycopg
from pydantic import BaseModel, Field

from nana_agents.apply.answers import FormField, Resolution, clean_label, match_choice, traits
from nana_agents.profile import SearchProfile
from nana_agents.tailoring.facts import FactStore, JsonLLM
from nana_agents.tailoring.tailor import unsupported_claims

log = logging.getLogger(__name__)

Ask = tuple[FormField, Resolution]
Suggest = Callable[[list[Ask]], list[Ask]]
MAX_ANSWER_CHARS = 1200
SIMILAR = 0.6
_SMALL_WORDS = frozenset("a an and are at be can could did do does for from have how i if in is it of on or our please the this to us was we what "
                         "when where which who will with would you your".split())
# Your history with this employer, and people you know there: a resume can never answer these, so the AI is not asked.
_ONLY_YOU = re.compile(r"\b(ever|previously|before|past|former(ly)?)\b.*\b(work(ed|ing)?|employed|employee|appl(y|ied)|interviewed|consulted|contract(ed|or))\b"
                       r"|\b(worked|employed|applied|interviewed) (at|by|for|to|with)\b.*\b(before|previously|past)\b"
                       r"|\brelated to\b|\brelatives?\b|\bfamily member|\bknow (any(one|body)|someone)\b|\breferr(ed|al)\b|\bhow did you hear\b", re.I)


class _Answer(BaseModel):
    number: int
    answer: str | None = Field(description="null when FACTS does not hold the answer")


class _Answers(BaseModel):
    answers: list[_Answer]


SYSTEM_PROMPT = """You help a job seeker answer questions on an application form.
- Use only FACTS. When FACTS does not hold the answer, return null: the person will answer. Never guess.
- When a question lists options, answer with one of them, copied exactly.
- Open questions ("Why do you want to work here?"): 2 to 4 plain sentences in the first person, built on FACTS and the JOB text.
- No contact details, links or placeholders."""


def _meaning(question: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", clean_label(question).lower()) if w not in _SMALL_WORDS}


def similar_answer(question: str, known: list[tuple[str, str]]) -> tuple[str, str] | None:
    """(earlier question, answer) for the closest earlier question, when most of the meaningful words are shared."""
    words = _meaning(question)
    best, found = SIMILAR, None
    for earlier, answer in known:
        other = _meaning(earlier)
        overlap = len(words & other) / len(words | other) if words and other else 0.0
        if overlap >= best:
            best, found = overlap, (earlier, answer)
    return found


def suggest_answers(conn: psycopg.Connection, asks: list[Ask], *, company: str, title: str, description: str,
                    facts: FactStore, profile: SearchProfile, llm: JsonLLM | None) -> list[Ask]:
    known = [(r["question_text"], r["answer"]) for r in conn.execute(
        "SELECT question_text, answer FROM answers WHERE scope_company IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY updated_at DESC")]
    result = list(asks)
    for i, (field, decision) in enumerate(asks):
        earlier = similar_answer(field.label, known) if not decision.suggestion else None
        value = match_choice(field, earlier[1]) if earlier else None
        if earlier and value:
            result[i] = (field, replace(decision, suggestion=value, reason=f"You answered \"{earlier[0][:120]}\" like this before. Check it."))
    open_ones = [i for i, (field, decision) in enumerate(result) if not decision.suggestion
                 and not traits(field.label, company).sensitive and not _ONLY_YOU.search(field.label)]
    if llm is None or not open_ones:
        return result
    questions = "\n".join(f"{n}. {result[i][0].label}" + (f"\n   Options: {' | '.join(result[i][0].options)}" if result[i][0].options else "")
                          for n, i in enumerate(open_ones, 1))
    reply = llm.complete_json(SYSTEM_PROMPT, f"JOB: {title} at {company}\n{description[:2500]}\n\nFACTS (JSON):\n"
                              f"{json.dumps(facts.for_llm(), ensure_ascii=False)}\n\nQUESTIONS:\n{questions}", _Answers)
    for item in reply.answers:
        if not (item.answer and item.answer.strip() and 1 <= item.number <= len(open_ones)):
            continue
        i = open_ones[item.number - 1]
        field, decision = result[i]
        text = item.answer.strip()
        problems = unsupported_claims("the answer", text, facts, profile, allowed_text=f"{title} {company} {field.label} {' '.join(field.options)}")
        value = match_choice(field, text)
        if problems or value is None or len(text) > MAX_ANSWER_CHARS or re.search(r"\[[^\]]+\]|https?://|@", text):
            log.info("suggest: dropped an answer to %r: %s", field.label, problems or "does not fit the question")
            continue
        result[i] = (field, replace(decision, suggestion=value, reason="Written by your AI from your resume. Check it before you confirm."))
    return result
