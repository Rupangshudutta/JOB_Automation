"""The fact store: your resume as structured, verified data (design section 7.1).

`nana resume import` turns cv/Resume.pdf into cv/resume_master.json once. The LLM only
structures the text; code then checks that every bullet, skill and heading it returned is
really in the PDF, word for word. Contact details are read by code and never sent to the LLM.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Literal, Protocol, TypeVar

from pydantic import BaseModel, Field

T = TypeVar("T", bound=BaseModel)


class JsonLLM(Protocol):
    def complete_json(self, system: str, user: str, schema: type[T]) -> T: ...


# ---- The stored shape -------------------------------------------------------------------------

class Bullet(BaseModel):
    id: str
    text: str


class Group(BaseModel):
    """A block of bullets under one entry, e.g. one product at a job, or a whole project."""

    id: str
    name: str | None = None
    subtitle: str | None = None
    bullets: list[Bullet]


class Entry(BaseModel):
    id: str
    kind: Literal["job", "project"]
    title: str
    organization: str | None = None
    location: str | None = None
    dates: str | None = None
    start: str | None = Field(default=None, description="YYYY-MM of the start, jobs only")
    groups: list[Group]


class SkillGroup(BaseModel):
    category: str
    skills: list[str]


class Education(BaseModel):
    degree: str
    institution: str
    location: str | None = None
    dates: str | None = None


class Contact(BaseModel):
    """Read from the PDF by code. Used only when the PDF is rendered on your laptop."""

    name: str
    location: str | None = None
    phone: str | None = None
    email: str | None = None
    links: list[str] = []


class ConfirmedSkill(BaseModel):
    """Something the resume does not show, answered by you: has=False means "I have not used this"."""

    skill: str
    has: bool
    detail: str | None = None


class FactStore(BaseModel):
    contact: Contact
    headline: str | None = None
    summary: str
    skill_groups: list[SkillGroup]
    entries: list[Entry]
    education: list[Education] = []
    certifications: list[str] = []
    confirmed: list[ConfirmedSkill] = []

    def bullets(self) -> dict[str, tuple[Entry, Group, Bullet]]:
        return {b.id: (e, g, b) for e in self.entries for g in e.groups for b in g.bullets}

    def skills(self) -> list[str]:
        return [s for group in self.skill_groups for s in group.skills] + [c.skill for c in self.confirmed if c.has]

    def all_text(self) -> str:
        """Everything you have written about yourself, for "is this fact in my resume?" checks."""
        parts = [self.headline or "", self.summary, *self.skills(), *self.certifications]
        for entry in self.entries:
            parts += [entry.title, entry.organization or ""]
            for group in entry.groups:
                parts += [group.name or "", group.subtitle or "", *(b.text for b in group.bullets)]
        parts += [f"{e.degree} {e.institution}" for e in self.education]
        parts += [c.detail for c in self.confirmed if c.has and c.detail]
        return "\n".join(parts)

    def for_llm(self) -> dict[str, object]:
        """The facts the LLM may see: no name, phone, email or links."""
        facts = self.model_dump(exclude={"contact", "confirmed"})
        confirmed = [c.model_dump(exclude={"has"}) for c in self.confirmed if c.has]
        return {**facts, "also_confirmed": confirmed} if confirmed else facts


def load_facts(path: Path) -> FactStore:
    return FactStore.model_validate_json(path.read_text(encoding="utf-8"))


def save_facts(facts: FactStore, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(facts.model_dump(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


# ---- Reading the PDF --------------------------------------------------------------------------

EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_PHONE_LIKE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
URL = re.compile(r"(?:https?://|www\.)\S+")


def _phones(text: str) -> list[str]:
    """Phone numbers have 10+ digits; this keeps date ranges like '2021 - 2025' out."""
    return [m.group(0) for m in _PHONE_LIKE.finditer(text) if sum(c.isdigit() for c in m.group(0)) >= 10]


def pdf_text(path: Path) -> str:
    from pypdf import PdfReader  # imported here so the rest of Nana does not need it

    return "\n".join(page.extract_text() or "" for page in PdfReader(path).pages)


def normalize(text: str) -> str:
    """Lowercase letters and digits only, single spaces: survives PDF line breaks, bullets and dashes."""
    return " ".join(re.sub(r"[^a-z0-9]+", " ", text.lower()).split())


def parse_contact(text: str) -> Contact:
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if not lines:
        raise ValueError("the resume PDF has no text (is it a scanned image?)")
    email = EMAIL.search(text)
    phones = _phones(text)
    phone = phones[0] if phones else None
    location = None
    for line in lines[:6]:
        if (email and email.group(0) in line) or (phone and phone in line):
            location = line.split("|")[0].strip() or None
            break
    return Contact(
        name=lines[0],
        location=location,
        phone=" ".join(phone.split()) if phone else None,
        email=email.group(0) if email else None,
        links=list(dict.fromkeys(URL.findall(text))),
    )


def redact(text: str, contact: Contact) -> str:
    """Remove the name, email, phone and links before the text goes to the LLM."""
    text = EMAIL.sub("[email]", text)
    for phone in _phones(text):
        text = text.replace(phone, "[phone]")
    text = URL.sub("[link]", text)
    return text.replace(contact.name, "[name]")


# ---- LLM extraction, then a word-for-word check -----------------------------------------------

class _RawBulletGroup(BaseModel):
    name: str | None = Field(default=None, description="product or sub-heading, if the entry has several")
    subtitle: str | None = Field(default=None, description="the line under the name, e.g. tech stack")
    bullets: list[str] = Field(description="each bullet copied exactly, joined across line breaks")


class _RawEntry(BaseModel):
    kind: Literal["job", "project"]
    title: str = Field(description="job title, or project name")
    organization: str | None = Field(default=None, description="employer for jobs, tagline for projects")
    location: str | None = None
    dates: str | None = Field(default=None, description="exactly as written, e.g. 'Sept 2025 - Present'")
    start: str | None = Field(default=None, description="start as YYYY-MM, jobs only")
    groups: list[_RawBulletGroup]


class _RawResume(BaseModel):
    headline: str | None = Field(default=None, description="the line under the name")
    summary: str
    skill_groups: list[SkillGroup]
    entries: list[_RawEntry]
    education: list[Education]
    certifications: list[str]


EXTRACT_PROMPT = """You convert a resume into JSON. Copy text exactly as written: do not fix, shorten,
merge, summarize or add anything. A bullet that wraps over several lines is one bullet.
Every bullet in the resume must appear exactly once. Contact details are already removed."""


def check_against_pdf(raw: _RawResume, text: str) -> list[str]:
    """Every piece the LLM returned must be in the PDF; every PDF bullet must be in the result."""
    source = normalize(text)
    problems: list[str] = []

    def must_exist(label: str, value: str | None) -> None:
        if value and normalize(value) and normalize(value) not in source:
            problems.append(f"{label} is not in the PDF word for word: {value[:80]!r}")

    must_exist("headline", raw.headline)
    must_exist("summary", raw.summary)
    for group in raw.skill_groups:
        for skill in group.skills:
            must_exist("skill", skill)
    extracted: list[str] = []
    for entry in raw.entries:
        must_exist("entry title", entry.title)
        must_exist("organization", entry.organization)
        for group in entry.groups:
            must_exist("group name", group.name)
            for bullet in group.bullets:
                must_exist("bullet", bullet)
                extracted.append(normalize(bullet))
    for cert in raw.certifications:
        must_exist("certification", cert)
        extracted.append(normalize(cert))

    # Completeness: each bullet line in the PDF must be the start of some extracted bullet or certification.
    joined = "\n".join(extracted)
    for line in text.splitlines():
        stripped = line.strip()
        if stripped[:1] in {"•", "•", "", "-", "*", "▪"} and len(stripped) > 3:
            start = normalize(stripped[1:])[:40]
            if start and start not in joined:
                problems.append(f"bullet missing from the result: {stripped[1:60].strip()!r}")
    return problems


def _assign_ids(raw: _RawResume, contact: Contact) -> FactStore:
    entries = []
    for e_index, entry in enumerate(raw.entries, start=1):
        prefix = f"{'j' if entry.kind == 'job' else 'p'}{e_index}"
        groups = [
            Group(
                id=f"{prefix}g{g_index}", name=group.name, subtitle=group.subtitle,
                bullets=[Bullet(id=f"{prefix}g{g_index}b{b_index}", text=" ".join(text.split()))
                         for b_index, text in enumerate(group.bullets, start=1)],
            )
            for g_index, group in enumerate(entry.groups, start=1)
        ]
        entries.append(Entry(id=prefix, kind=entry.kind, title=entry.title, organization=entry.organization,
                             location=entry.location, dates=entry.dates, start=entry.start, groups=groups))
    return FactStore(
        contact=contact, headline=raw.headline, summary=" ".join(raw.summary.split()),
        skill_groups=raw.skill_groups, entries=entries, education=raw.education, certifications=raw.certifications,
    )


def import_resume(llm: JsonLLM, text: str, *, attempts: int = 2) -> FactStore:
    """Structure the resume with the LLM, then verify it with code; retry once with the problems listed."""
    contact = parse_contact(text)
    redacted = redact(text, contact)
    user = f"RESUME:\n{redacted}"
    problems: list[str] = []
    for _ in range(attempts):
        raw = llm.complete_json(EXTRACT_PROMPT, user, _RawResume)
        problems = check_against_pdf(raw, text)
        if not problems:
            return _assign_ids(raw, contact)
        user = f"RESUME:\n{redacted}\n\nYour previous answer was wrong:\n- " + "\n- ".join(problems[:20])
    raise ValueError("the resume could not be extracted word for word:\n- " + "\n- ".join(problems[:20]))
