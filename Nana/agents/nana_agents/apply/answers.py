"""Answer memory and the rules that decide, field by field, what Nana may fill on its own (design 8.3).

Everything here is plain code with no browser and no LLM, so each rule is easy to test:
- your contact details come from the fact store (cv/resume_master.json), read on your laptop;
- other answers come from answers you gave before, matched by the exact normalized question;
- sensitive (salary, notice, visa, EEO...) and stale answers are proposed, never used silently;
- a select is only ever set to one of its own options; consent boxes are always left for you.
"""
from __future__ import annotations

import hashlib
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from nana_agents.tailoring.facts import FactStore

Kind = Literal["text", "textarea", "select", "radio", "checkboxes", "checkbox", "yesno", "combobox", "autocomplete", "file"]
CHOICE_KINDS: frozenset[str] = frozenset({"select", "radio", "checkboxes", "yesno", "combobox"})
EXPIRES_DAYS = 30


@dataclass(frozen=True)
class FormField:
    """One question on an application form, as read from the page."""

    index: int
    label: str
    kind: Kind
    required: bool
    options: tuple[str, ...] = ()
    input_type: str = "text"


# ---- Normalizing questions ----------------------------------------------------------------------

def clean_label(label: str) -> str:
    """The question as a person reads it: no required-markers, one line."""
    text = unicodedata.normalize("NFKC", label).replace("✱", " ").replace("\xa0", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return re.sub(r"\s*\*+\s*$", "", text).strip()


def normalize_question(label: str) -> str:
    """Lowercased, punctuation and whitespace stripped (design 8.3, step 1)."""
    return re.sub(r"[^a-z0-9]", "", clean_label(label).casefold())


def question_hash(label: str) -> str:
    return hashlib.sha256(normalize_question(label).encode("utf-8")).hexdigest()


def company_key(company_name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", company_name.casefold())


# ---- What kind of question is it? -------------------------------------------------------------------

_SENSITIVE = re.compile(
    r"salary|\bctc\b|compensation|\bpay\b|expected|notice|visa|sponsor|work (permit|authori[sz])|authori[sz]ed to work|"
    r"relocat|disab|gender|\brace\b|ethnic|hispanic|latin|veteran|sexual|transgender|pronoun|date of birth|\bage\b|"
    r"criminal|convict|background check",
    re.I,
)
_STALE = re.compile(
    r"current (ctc|salary|compensation)|notice period|serving (your )?notice|currently employed|"
    r"start date|available to start|availability|last working day|earliest",
    re.I,
)
_EEO = re.compile(r"gender|\brace\b|ethnic|hispanic|latin|veteran|disab|sexual orientation|transgender", re.I)
_WHY_US = re.compile(r"\bwhy\b.*\b(us|join|company|work (here|at|for)|interest|role|position|apply)|cover letter", re.I)
_DECLINE = re.compile(
    r"decline|prefer not|rather not|don.?t wish|do not wish|not wish to|choose not|not to (say|answer|disclose|self)|"
    r"wish not",
    re.I,
)


@dataclass(frozen=True)
class Traits:
    sensitive: bool
    expires_days: int | None
    company_scoped: bool
    eeo: bool


def traits(label: str, company_name: str) -> Traits:
    text = clean_label(label)
    names_company = bool(company_key(company_name)) and company_key(company_name) in normalize_question(text)
    return Traits(
        sensitive=bool(_SENSITIVE.search(text)),
        expires_days=EXPIRES_DAYS if _STALE.search(text) else None,
        company_scoped=names_company or bool(_WHY_US.search(text)),
        eeo=bool(_EEO.search(text)),
    )


# ---- Your profile (from the fact store, never from the LLM) ------------------------------------------

_PROFILE_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("first_name", re.compile(r"^(legal )?(first|given) name$", re.I)),
    ("last_name", re.compile(r"^(legal )?(last|family|sur) ?name$", re.I)),
    ("full_name", re.compile(r"^(your |full |legal |candidate )*name$", re.I)),
    ("email", re.compile(r"^(your )?e-?mail( address)?$", re.I)),
    ("phone", re.compile(r"^(your )?(phone|mobile|telephone|contact)( number| no\.?)?$", re.I)),
    ("linkedin", re.compile(r"linkedin", re.I)),
    ("github", re.compile(r"github", re.I)),
    ("website", re.compile(r"^(personal )?(website|portfolio|blog)( url| link)?$|^other website$", re.I)),
    ("location", re.compile(r"^(current )?(location|city)( \(city\))?$|^where are you (currently )?(located|based)\??$", re.I)),
    ("country", re.compile(r"^country( of residence)?$|country (of|in which you are|where you) (residence|located|live|reside)|"
                           r"current country of residence", re.I)),
    ("current_company", re.compile(r"^(current|present|most recent) (company|employer|organi[sz]ation)$", re.I)),
    ("current_title", re.compile(r"^(current|present) (job )?(title|role|position)$", re.I)),
)
_RESUME_FILE = re.compile(r"resume|\bcv\b|curriculum", re.I)


def profile_values(facts: FactStore) -> dict[str, str]:
    contact = facts.contact
    values: dict[str, str] = {"full_name": contact.name}
    parts = contact.name.split()
    if len(parts) >= 2:
        values["first_name"], values["last_name"] = " ".join(parts[:-1]), parts[-1]
    if contact.email:
        values["email"] = contact.email
    if contact.phone:
        values["phone"] = contact.phone
    if contact.location:
        values["location"] = contact.location
        if "," in contact.location:
            values["country"] = contact.location.rsplit(",", 1)[1].strip()
    for link in contact.links:
        host = link.lower()
        if "linkedin.com" in host:
            values.setdefault("linkedin", link)
        elif "github.com" in host:
            values.setdefault("github", link)
        else:
            values.setdefault("website", link)
    current = next((e for e in facts.entries if e.kind == "job"), None)
    if current and current.organization and current.dates and re.search(r"present|current|now", current.dates, re.I):
        values["current_company"] = current.organization
        values["current_title"] = current.title
    return values


def profile_key(label: str) -> str | None:
    text = clean_label(label).rstrip("?:").strip()
    if "prefer" in text.lower():  # "the name you'd prefer us to use" is a question, not your legal name
        return None
    for key, rule in _PROFILE_RULES:
        if rule.search(text):
            return key
    return None


# ---- Choosing among a form's own options -------------------------------------------------------

def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKC", text).casefold())


def match_option(answer: str, options: tuple[str, ...]) -> str | None:
    """The form's own option that says the same as `answer`, or None. Never a near guess."""
    wanted = _norm(answer)
    hits = [option for option in options if _norm(option) == wanted]
    return hits[0] if len(hits) == 1 else None


def match_choice(field: FormField, answer: str) -> str | None:
    """The value to put in this field, or None if the answer does not fit its options."""
    if field.kind not in CHOICE_KINDS or not field.options:
        return answer
    if field.kind == "checkboxes":
        picked = [match_option(part, field.options) for part in answer.split("\n") if part.strip()]
        return "\n".join(p for p in picked if p) if picked and all(picked) else None
    return match_option(answer, field.options)


# ---- The decision for one field -----------------------------------------------------------------

@dataclass(frozen=True)
class Stored:
    id: str
    answer: str
    sensitivity: str
    scope_company: str | None
    expires_at: datetime | None


@dataclass(frozen=True)
class Resolution:
    action: Literal["fill", "ask", "blank", "leave"]
    value: str | None = None
    source: str = ""
    reason: str = ""
    suggestion: str | None = None
    answer_id: str | None = None


def resolve(
    field: FormField,
    *,
    profile: dict[str, str],
    confirmed: str | None,
    stored: list[Stored],
    company: str,
    trait: Traits,
    now: datetime,
) -> Resolution:
    """Decide what to do with one field. `confirmed` is your answer to this question for this application."""
    if field.kind == "file":
        if _RESUME_FILE.search(field.label):
            return Resolution("fill", "resume", "your approved resume PDF")
        return _nothing(field, "Nana has no file for this. Attach one yourself if you want to.", leave=True)
    if field.kind == "checkbox":
        return Resolution("leave", reason="A tick box (usually consent). Nana never ticks these; tick it yourself if you agree.")

    if confirmed is not None:
        value = match_choice(field, confirmed)
        if value is not None:
            return Resolution("fill", value, "your answer for this job")
        return _ask(field, f"Your answer \"{confirmed}\" is not one of this form's options.", suggestion=None)

    key = profile_key(field.label)
    if key and key in profile:
        value = match_choice(field, profile[key])
        if value is not None:
            return Resolution("fill", value, f"your profile ({key.replace('_', ' ')})")

    if trait.eeo and field.kind in CHOICE_KINDS:
        decline = [option for option in field.options if _DECLINE.search(option)]
        if len(decline) >= 1:
            return Resolution("fill", decline[0], "voluntary question: prefer not to say (the default)")

    best = _best_stored(stored, company_key(company))
    if best is not None:
        if best.expires_at is not None and best.expires_at < now:
            return _ask(field, "Your saved answer may be out of date. Confirm it or change it.", suggestion=best.answer)
        if trait.sensitive or best.sensitivity == "high":
            return _ask(field, "Sensitive question: Nana asks before reusing your saved answer.", suggestion=best.answer)
        value = match_choice(field, best.answer)
        if value is None:
            return _ask(field, f"Your saved answer \"{best.answer}\" is not one of this form's options.", suggestion=None)
        return Resolution("fill", value, "your saved answer", answer_id=best.id)

    if key and key not in profile:
        return _nothing(field, f"Your resume has no {key.replace('_', ' ')}.")
    return _nothing(field, "New question.")


def _best_stored(stored: list[Stored], company: str) -> Stored | None:
    scoped = [s for s in stored if s.scope_company == company]
    general = [s for s in stored if s.scope_company is None]
    return (scoped or general or [None])[0]


def _ask(field: FormField, reason: str, *, suggestion: str | None) -> Resolution:
    return Resolution("ask", reason=reason, suggestion=suggestion)


def _nothing(field: FormField, reason: str, *, leave: bool = False) -> Resolution:
    if field.required:
        return Resolution("leave", reason=reason) if leave else Resolution("ask", reason=reason)
    return Resolution("blank", reason=f"Optional. {reason}")
