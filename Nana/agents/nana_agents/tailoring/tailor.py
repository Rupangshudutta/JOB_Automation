"""Tailor the resume to one job, then check the draft with code (design sections 7.2 and 7.3).

The LLM may choose, order and reword bullets, order skills and write a summary line.
The validator below (plain code, it cannot hallucinate) rejects any draft that points at a
bullet that does not exist, changes a number, names a skill or tool you never listed, or
claims Salesforce CPQ (SBQQ) package experience. A rejected draft is regenerated once with
the problems listed; if it fails again you see it marked failed, never silently used.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from pydantic import BaseModel, Field

from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.profile import SearchProfile
from nana_agents.tailoring.facts import FactStore, JsonLLM

MAX_JD_CHARS = 6000
MAX_SUMMARY_CHARS = 450
MAX_BULLET_CHARS = 330

# Tools and claims a tailored resume must not mention unless your own resume does.
# Each is (label, regex). The search profile's skill terms are added to this list at runtime.
COMMON_TECH: tuple[tuple[str, str], ...] = (
    ("Salesforce CPQ (SBQQ) package", r"sbqq|steelbrick|salesforce cpq (?:managed )?package|cpq managed package"),
    ("a Salesforce certification", r"salesforce certified|certified (?:platform |salesforce )?(?:developer|administrator|admin|consultant)|pd ?(?:1|i|ii|2)\b"),
    ("Java", r"java(?!\s*script)"), ("C#", r"c#"), (".NET", r"\.net\b"), ("PHP", r"php"), ("Ruby", r"ruby"),
    ("Kotlin", r"kotlin"), ("Swift", r"swift"), ("Scala", r"scala"), ("Go", r"golang"),
    ("AWS", r"aws|amazon web services"), ("Azure", r"azure"), ("GCP", r"gcp|google cloud platform"),
    ("Kubernetes", r"kubernetes|k8s"), ("Terraform", r"terraform"), ("Jenkins", r"jenkins"),
    ("MuleSoft", r"mulesoft"), ("OmniStudio", r"omnistudio|omniscript"), ("Vlocity", r"vlocity"),
    ("Heroku", r"heroku"), ("Marketing Cloud", r"marketing cloud"), ("Commerce Cloud", r"commerce cloud"),
    ("Field Service", r"field service lightning|salesforce field service"), ("Tableau", r"tableau"),
    ("Copado", r"copado"), ("Gearset", r"gearset"), ("SAP", r"\bsap\b"), ("NetSuite", r"netsuite"),
    ("Vue", r"vue(?:\.js)?"), ("Svelte", r"svelte"), ("Django", r"django"), ("Flask", r"flask"),
    ("Spring", r"spring boot|spring framework"), ("Kafka", r"kafka"), ("Redis", r"redis"),
    ("MongoDB", r"mongo(?:db)?"), ("MySQL", r"mysql"), ("GraphQL", r"graphql"), ("Firebase", r"firebase"),
)


class _TailoredBullet(BaseModel):
    source_id: str = Field(description="id of the fact-store bullet this one is based on")
    text: str = Field(description="the bullet, possibly reworded with the job's terms for the same thing")


class _TailoredEntry(BaseModel):
    entry_id: str
    bullets: list[_TailoredBullet] = Field(description="most relevant first; drop bullets that do not help")


class TailorDraft(BaseModel):
    summary: str = Field(description="2 or 3 sentences for this role, using only the facts given")
    entries: list[_TailoredEntry]
    skills_first: list[str] = Field(description="skills from the fact store most relevant to this job, best first")


SYSTEM_PROMPT = """You tailor a resume to one job. Rules you must follow:
- Use only facts in FACTS. Never add a skill, tool, employer, certification, number or claim that FACTS does not contain.
- Each output bullet is based on exactly one FACTS bullet (source_id). You may reword it with the job's terms
  only when they mean the same thing, shorten it, or drop it. Keep every number exactly as written.
- The CPQ work is Selegic CPQ, a Salesforce-native product, not the Salesforce CPQ (SBQQ) managed package. Never imply SBQQ.
- Keep every job entry (at least 3 bullets for the main job); projects may be dropped if irrelevant.
- skills_first lists skills copied exactly from FACTS."""


@dataclass
class ValidationReport:
    problems: list[str] = field(default_factory=list)
    job_keywords: list[str] = field(default_factory=list)  # your profile's skills that the job mentions
    covered_before: list[str] = field(default_factory=list)  # ...that your master resume shows
    covered_after: list[str] = field(default_factory=list)  # ...that the tailored resume shows
    attempts: int = 0

    @property
    def ok(self) -> bool:
        return not self.problems

    def as_dict(self) -> dict[str, Any]:
        missing = [k for k in self.job_keywords if k not in self.covered_before]
        return {"ok": self.ok, "problems": self.problems, "attempts": self.attempts,
                "job_keywords": self.job_keywords, "covered_before": self.covered_before,
                "covered_after": self.covered_after, "not_in_resume": missing}


NUMBER = re.compile(r"\d+(?:[.,]\d+)?")
YEARS_CLAIM = re.compile(r"(\d+)\s*\+?\s*(?:years?|yrs?)\b", re.I)


def _numbers(text: str) -> set[str]:
    return {n.replace(",", "") for n in NUMBER.findall(text)}


def _vocabulary(profile: SearchProfile) -> list[tuple[str, re.Pattern[str]]]:
    terms = [(t.name, "|".join(t.patterns)) for t in profile.terms] + list(COMMON_TECH)
    return [(name, re.compile(r"(?<![\w.])(?:" + pattern + r")(?!\w)", re.I)) for name, pattern in terms]


def _experience_years(facts: FactStore, today: date) -> int:
    starts = [e.start for e in facts.entries if e.kind == "job" and e.start and re.fullmatch(r"\d{4}-\d{2}", e.start)]
    if not starts:
        return 0
    year, month = map(int, min(starts).split("-"))
    return max((today.year - year) * 12 + today.month - month, 0) // 12


def unsupported_claims(where: str, text: str, facts: FactStore, profile: SearchProfile, *,
                       today: date | None = None, allowed_text: str = "") -> list[str]:
    """Free text (a summary, an email) may only name tools, numbers and years your resume supports.

    allowed_text is extra text the writer may quote, e.g. the job title and company in an email.
    """
    known_text = facts.all_text() + "\n" + allowed_text
    problems = [f"{where} mentions {name}, which is not in your resume"
                for name, rx in _vocabulary(profile) if not rx.search(known_text) and rx.search(text)]
    problems += [f"{where} has the number {n}, which is not in your resume" for n in sorted(_numbers(text) - _numbers(known_text))]
    max_years = max(_experience_years(facts, today or date.today()), 1)
    problems += [f"{where} claims {claim} years of experience; your resume shows about {max_years}"
                 for claim in YEARS_CLAIM.findall(text) if int(claim) > max_years]
    return problems


def validate(draft: TailorDraft, facts: FactStore, profile: SearchProfile, *, today: date | None = None) -> list[str]:
    """Every rule from design section 7.2 that code can check. Returns the problems; empty means valid."""
    problems: list[str] = []
    sources = facts.bullets()
    entries = {e.id: e for e in facts.entries}
    unknown_terms = [(name, rx) for name, rx in _vocabulary(profile) if not rx.search(facts.all_text())]

    def check_terms(where: str, text: str) -> None:
        for name, rx in unknown_terms:
            if rx.search(text):
                problems.append(f"{where} mentions {name}, which is not in your resume")

    if len(draft.summary) > MAX_SUMMARY_CHARS:
        problems.append(f"summary is longer than {MAX_SUMMARY_CHARS} characters")
    problems += unsupported_claims("summary", draft.summary, facts, profile, today=today)

    seen: set[str] = set()
    for tailored in draft.entries:
        if tailored.entry_id not in entries:
            problems.append(f"entry {tailored.entry_id!r} does not exist in your resume")
            continue
        for bullet in tailored.bullets:
            where = f"bullet {bullet.source_id}"
            source = sources.get(bullet.source_id)
            if source is None or source[0].id != tailored.entry_id:
                problems.append(f"{where} does not point at a bullet of entry {tailored.entry_id}")
                continue
            if bullet.source_id in seen:
                problems.append(f"{where} is used twice")
            seen.add(bullet.source_id)
            if len(bullet.text) > MAX_BULLET_CHARS:
                problems.append(f"{where} is longer than {MAX_BULLET_CHARS} characters")
            changed = _numbers(bullet.text) - _numbers(source[2].text)
            if changed:
                problems.append(f"{where} has number(s) {sorted(changed)} that its source bullet does not have")
            check_terms(where, bullet.text)

    kept = {t.entry_id: len(t.bullets) for t in draft.entries}
    for entry in facts.entries:
        if entry.kind == "job" and kept.get(entry.id, 0) == 0:
            problems.append(f"the job {entry.title!r} at {entry.organization!r} was left out; jobs cannot be hidden")

    skill_names = {s.lower() for s in facts.skills()}
    for skill in draft.skills_first:
        if skill.lower() not in skill_names:
            problems.append(f"skill {skill!r} is not in your skills list")
    return problems


def _job_prompt(facts: FactStore, title: str, company: str, description_md: str) -> str:
    import json

    return (
        f"JOB:\nTitle: {title}\nCompany: {company}\nDescription:\n{description_md[:MAX_JD_CHARS]}\n\n"
        f"FACTS (JSON):\n{json.dumps(facts.for_llm(), ensure_ascii=False)}"
    )


def build_content(draft: TailorDraft, facts: FactStore) -> dict[str, Any]:
    """The renderable resume: every bullet keeps its source text so the UI can show the diff."""
    sources = facts.bullets()
    by_entry = {t.entry_id: t for t in draft.entries}
    entries: list[dict[str, Any]] = []
    for entry in facts.entries:  # always in your resume's order, never the LLM's
        tailored = by_entry.get(entry.id)
        if tailored is None:
            continue
        groups: dict[str, dict[str, Any]] = {}
        for bullet in tailored.bullets:
            _, group, source = sources[bullet.source_id]
            block = groups.setdefault(group.id, {"name": group.name, "subtitle": group.subtitle, "bullets": []})
            text = " ".join(bullet.text.split())
            block["bullets"].append({"source_id": source.id, "text": text, "source_text": source.text,
                                     "changed": text != source.text})
        order = [g.id for g in entry.groups]
        entries.append({
            "entry_id": entry.id, "kind": entry.kind, "title": entry.title, "organization": entry.organization,
            "location": entry.location, "dates": entry.dates,
            "groups": [groups[g] for g in order if g in groups],
        })

    first = {s.lower(): i for i, s in enumerate(draft.skills_first)}
    skill_groups = [
        {"category": g.category, "skills": sorted(g.skills, key=lambda s: first.get(s.lower(), len(first)))}
        for g in facts.skill_groups
    ]
    confirmed = [c for c in facts.confirmed if c.has]
    if confirmed:
        skill_groups.append({"category": "Additional", "skills": [c.skill for c in confirmed]})
    return {
        "headline": facts.headline, "summary": " ".join(draft.summary.split()), "master_summary": facts.summary,
        "skill_groups": skill_groups, "entries": entries,
        "education": [e.model_dump() for e in facts.education], "certifications": facts.certifications,
        # In your own words: the AI never rewrites these.
        "additional": [c.detail if c.skill.lower() in c.detail.lower() else f"{c.skill}: {c.detail}" for c in confirmed if c.detail],
    }


def tailor(
    llm: JsonLLM, facts: FactStore, profile: SearchProfile, *, title: str, company: str, description_md: str,
    attempts: int = 2,
) -> tuple[dict[str, Any] | None, ValidationReport]:
    """Draft, validate, and regenerate once with the problems. Returns (content or None, report)."""
    scorer = KeywordScorer(profile)
    job_keywords = scorer.score(title, description_md).matched
    master_terms = set(scorer.score("", facts.all_text()).matched)
    report = ValidationReport(job_keywords=job_keywords, covered_before=[k for k in job_keywords if k in master_terms])
    user = _job_prompt(facts, title, company, description_md)
    draft: TailorDraft | None = None
    for attempt in range(1, attempts + 1):
        report.attempts = attempt
        draft = llm.complete_json(SYSTEM_PROMPT, user, TailorDraft)
        report.problems = validate(draft, facts, profile)
        if report.ok:
            break
        user = _job_prompt(facts, title, company, description_md) + (
            "\n\nYour previous draft was rejected by the checker:\n- " + "\n- ".join(report.problems[:20])
        )
    if draft is None or not report.ok:
        return None, report
    content = build_content(draft, facts)
    tailored_text = " ".join([content["summary"], *(b["text"] for e in content["entries"] for g in e["groups"] for b in g["bullets"]),
                              *(s for g in content["skill_groups"] for s in g["skills"])])
    tailored_terms = set(scorer.score("", tailored_text).matched)
    report.covered_after = [k for k in job_keywords if k in tailored_terms]
    return content, report
