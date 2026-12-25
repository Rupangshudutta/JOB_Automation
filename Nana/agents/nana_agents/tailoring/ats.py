"""How well one resume matches one job posting, as a number from 0 to 100, worked out by code.

Employers' tracking systems (ATS) are all different and none of them publishes a score, so this is Nana's own
measure of what they are known to look at: the posting's keywords in the resume, in its wording; the job title;
the standard sections; and contact details. The same resume and posting always give the same score.

A keyword counts as yours only when your resume, or an answer you gave, shows it. Nana may then use the
posting's wording for it. Anything else is listed as missing, and Nana asks you instead of adding it.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, Field

from nana_agents.profile import SearchProfile
from nana_agents.tailoring.facts import FactStore, JsonLLM

TARGET = 98
MAX_KEYWORDS = 24
POINTS = {"keywords": 65, "used in your experience": 10, "job title": 10, "sections": 10, "contact": 5}


class JobKeyword(BaseModel):
    term: str = Field(description="1 to 4 words, copied exactly from the job description")
    must: bool = Field(description="true when the job requires it, false when it is only nice to have")


class _FoundKeywords(BaseModel):
    keywords: list[JobKeyword]


KEYWORD_PROMPT = """You list what an applicant tracking system would look for in a resume for one job.
- Copy each term exactly as the job description writes it, 1 to 4 words: tools, languages, platforms, methods, standards and domain terms.
- At most 20 terms, the most important first.
- Leave out soft skills, years of experience, degrees, benefits, places, and names of companies."""

_SOFT = re.compile(
    r"communicat|collaborat|team ?(?:work|player)|leadership|passion|motivat|self.?start|problem.?solv|detail|ownership|fast.?paced|"
    r"interpersonal|analytical|curio|proactive|english|degree|bachelor|years?|salary|benefit|insurance|remote|hybrid", re.I)
# Words that carry no skill of their own: "Apex development" is about Apex.
_FILLER = frozenset("a an and or of the with in to for on using based related experience development developer engineering engineer skills skill "
                    "tools tool services service systems system methodologies methodology practices practice processes process design designing "
                    "knowledge principles concepts technologies technology frameworks framework platforms platform solutions solution "
                    "applications application best strong modern advanced software".split())


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9][a-z0-9+#.]*(?<!\.)", text.lower())


def _stem(word: str) -> str:
    for ending in ("ful", "ing", "ies", "ed", "es", "s"):
        if word.endswith(ending) and len(word) - len(ending) >= 3:
            word = word[: -len(ending)] + ("y" if ending == "ies" else "")
            break
    return word[:-1] if len(word) > 4 and word.endswith("e") else word  # pipelines, pipeline


def key(term: str) -> str:
    """The same skill however it is written: used to ask about each one only once."""
    return " ".join(_stem(w) for w in _words(term) if w not in _FILLER) or " ".join(_words(term))


class Matcher:
    """Finds a term in a text. Known tools have their other spellings (LWC, Lightning Web Components); the rest match as written."""

    def __init__(self, profile: SearchProfile) -> None:
        self._known = [(t.name, re.compile(r"(?<!\w)(?:" + "|".join(t.patterns) + r")(?!\w)", re.I)) for t in profile.terms]

    def pattern(self, term: str) -> re.Pattern[str]:
        for name, rx in self._known:
            if name.lower() == term.lower() or rx.fullmatch(term.strip()):
                return rx
        parts = [re.escape(p) for p in re.split(r"[\s/-]+", term.strip()) if p]
        return re.compile(r"(?<!\w)" + r"[\s/-]*".join(parts) + r"(?!\w)", re.I)

    def is_known(self, term: str) -> bool:
        return any(name.lower() == term.lower() or rx.fullmatch(term.strip()) for name, rx in self._known)

    def canonical(self, term: str) -> str:
        return next((name.lower() for name, rx in self._known if name.lower() == term.lower() or rx.fullmatch(term.strip())), key(term))

    def shows(self, term: str, text: str) -> bool:
        return self.pattern(term).search(text) is not None

    def supports(self, term: str, lines: list[str]) -> bool:
        """True when one line of your own facts says the same thing. A named tool must be named; for a phrase, every
        word that carries meaning must be in the same line ("RESTful services" is supported by "Built REST APIs")."""
        if any(self.shows(term, line) for line in lines):
            return True
        wanted = {_stem(w) for w in _words(term) if w not in _FILLER}
        if self.is_known(term) or not wanted:
            return False
        return any(wanted <= {_stem(w) for w in _words(line)} for line in lines)


def find_keywords(llm: JsonLLM, matcher: Matcher, *, title: str, description: str, listed: list[str], max_chars: int) -> list[JobKeyword]:
    """The job's keywords: the ones the site found by code, plus the ones the AI found, kept only if the posting really has them."""
    text = f"{title}\n{description}"
    found = llm.complete_json(KEYWORD_PROMPT, f"JOB:\nTitle: {title}\nDescription:\n{description[:max_chars]}", _FoundKeywords).keywords
    must = {matcher.canonical(k.term): k.must for k in found}
    result: dict[str, JobKeyword] = {}
    for item in [*found, *(JobKeyword(term=t, must=True) for t in listed)]:
        term = " ".join(item.term.split()).strip(" .,;:")
        name = matcher.canonical(term)
        if not term or name in result or len(term.split()) > 5 or not key(term) or _SOFT.search(term) or not matcher.shows(term, text):
            continue
        if not matcher.is_known(term) and all(w in _FILLER for w in _words(term)):
            continue
        result[name] = JobKeyword(term=term, must=must.get(name, item.must))
    return list(result.values())[:MAX_KEYWORDS]


@dataclass
class AtsReport:
    score: int
    parts: dict[str, float]
    covered: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    # Covered, and your facts show it in real work, but the resume only names it in the skills list.
    only_listed: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {"score": self.score, "parts": {k: round(v, 1) for k, v in self.parts.items()}, "covered": self.covered, "missing": self.missing}


def fact_lines(facts: FactStore) -> list[str]:
    return [line for line in facts.all_text().split("\n") if line.strip()]


def work_lines(facts: FactStore) -> list[str]:
    """Where a skill is shown in use, not only listed."""
    return [facts.summary, *(b.text for _, _, b in facts.bullets().values()), *(c.detail for c in facts.confirmed if c.has and c.detail)]


def _experience_text(content: dict[str, Any]) -> str:
    groups = [g for e in content["entries"] for g in e["groups"]]
    return "\n".join([content.get("summary") or "", *(b["text"] for g in groups for b in g["bullets"]), *content.get("additional", []),
                      *(x for g in groups for x in (g.get("name"), g.get("subtitle")) if x)])


def resume_text(content: dict[str, Any]) -> str:
    """Everything a tracking system reads in the finished PDF, apart from the contact lines."""
    return "\n".join([
        content.get("headline") or "", content.get("target_role") or "", _experience_text(content),
        *(", ".join(g["skills"]) for g in content["skill_groups"]), *(f"{e['title']} {e.get('organization') or ''}" for e in content["entries"]),
        *(f"{e['degree']} {e['institution']}" for e in content.get("education", [])), *content.get("certifications", []),
    ])


def score_resume(content: dict[str, Any], facts: FactStore, keywords: list[JobKeyword], title: str, matcher: Matcher) -> AtsReport:
    text, experience, work = resume_text(content), _experience_text(content), work_lines(facts)
    weight = {k.term: 2 if k.must else 1 for k in keywords}
    covered = [k.term for k in keywords if matcher.shows(k.term, text)]
    could_show = [t for t in covered if matcher.supports(t, work)]
    only_listed = [t for t in could_show if not matcher.shows(t, experience)]
    title_words = {w for w in _words(title) if len(w) > 1}
    contact = facts.contact

    def share(part: float, whole: float) -> float:
        return part / whole if whole else 1.0

    parts = {
        "keywords": POINTS["keywords"] * share(sum(weight[t] for t in covered), sum(weight.values())),
        "used in your experience": POINTS["used in your experience"] * share(len(could_show) - len(only_listed), len(could_show)),
        "job title": POINTS["job title"] * share(len(title_words & set(_words(text))), len(title_words)),
        "sections": 3.0 * bool(content.get("summary")) + 3.0 * any(g["skills"] for g in content["skill_groups"])
        + 3.0 * any(e["groups"] for e in content["entries"]) + 1.0 * bool(content.get("education") or content.get("certifications")),
        "contact": 3.0 * bool(contact.email) + 2.0 * bool(contact.phone),
    }
    # Rounded down: 98 is shown only when it was really reached.
    return AtsReport(score=int(sum(parts.values()) + 1e-9), parts=parts, covered=covered,
                     missing=[k.term for k in keywords if k.term not in covered], only_listed=only_listed)


def add_wording(content: dict[str, Any], facts: FactStore, keywords: list[JobKeyword], title: str, matcher: Matcher) -> dict[str, Any]:
    """What code can do without an AI: name the role applied for, and add the posting's wording for skills your facts support."""
    result = {**content, "target_role": title}
    text, lines = resume_text(result), fact_lines(facts)
    extra = [k.term for k in keywords if not matcher.shows(k.term, text) and matcher.supports(k.term, lines)]
    if extra:
        result["skill_groups"] = [*content["skill_groups"], {"category": "Related", "skills": extra}]
    return result
