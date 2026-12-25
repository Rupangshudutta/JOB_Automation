"""The resume a run uses: the one the person gave on the Job Finder site, not an older import.

The site sends the resume's text (and the PDF itself when the page still has it) straight to Nana on this
computer. Files live in cv/site/, which is git-ignored, under a key made from the text, so the same resume
is read by the AI only once:
  <key>.txt   the text      <key>.pdf   the file as uploaded, if it was a PDF      <key>.json   the checked facts
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from pathlib import Path

from nana_agents.auto.run import RunFailed, RunProfile
from nana_agents.config import Settings
from nana_agents.errors import LLMOutputError
from nana_agents.tailoring.facts import FactStore, JsonLLM, SkillGroup, import_resume, load_facts, normalize, parse_contact, pdf_text, save_facts

log = logging.getLogger(__name__)

_NOT_A_NAME = re.compile(
    r"\b(resume|curriculum|vitae|cv|profile|summary|developer|engineer|manager|consultant|analyst|designer|architect|contact)\b", re.I)


@dataclass(frozen=True)
class SiteResume:
    facts: FactStore
    original_pdf: Path | None
    # False when the AI could not turn the text into checked facts: the original file is used, unchanged.
    can_tailor: bool


def _paths(settings: Settings, key: str) -> tuple[Path, Path, Path]:
    if not re.fullmatch(r"[0-9a-f]{64}", key):
        raise RunFailed("The run names a resume Nana does not recognise.")
    return tuple(settings.site_resume_dir / f"{key}.{kind}" for kind in ("txt", "pdf", "json"))  # type: ignore[return-value]


def looks_like_a_name(line: str) -> bool:
    words = line.split()
    return 2 <= len(words) <= 5 and all(re.fullmatch(r"[^\W\d_][^\W\d_.'’-]*[.'’\w-]*", w) for w in words) and not _NOT_A_NAME.search(line)


def load_site_resume(settings: Settings, key: str) -> SiteResume:
    """The facts made earlier in this run (see make_site_resume)."""
    _, pdf, stored = _paths(settings, key)
    if not stored.exists():
        raise RunFailed("Nana has not read this resume yet. Press Go with AI again.")
    facts = load_facts(stored)
    return SiteResume(facts, pdf if pdf.exists() else None, can_tailor=bool(facts.entries))


def make_site_resume(settings: Settings, key: str, profile: RunProfile, llm: JsonLLM) -> SiteResume:
    """Turn the resume's text into checked facts once, then reuse them.

    Only a word-for-word copy of the resume counts as facts (import_resume checks it). When the model cannot
    manage that, the person's own PDF goes out unchanged. With neither, the run stops and says what to do.
    """
    text_path, pdf, stored = _paths(settings, key)
    if stored.exists() and load_facts(stored).entries:
        return load_site_resume(settings, key)
    if not text_path.exists():
        raise RunFailed("Nana did not get your resume. Choose the file again on the site, then press Go with AI.")
    text = text_path.read_text(encoding="utf-8")
    contact = parse_contact(text)
    if not looks_like_a_name(contact.name):
        raise RunFailed(f"Nana could not read your name: the first line of the resume says \"{contact.name[:60]}\". "
                        "Put your full name on the first line, choose the file again, and press Go with AI.")
    if not contact.email:
        raise RunFailed("Nana found no email address in the resume, and every application needs one. Add it and choose the file again.")

    facts = _own_import(settings, text)
    if facts is None:
        try:
            facts = import_resume(llm, text)
        except (ValueError, LLMOutputError) as exc:  # RunOver and connection errors pass through to the caller
            log.warning("go with AI: the resume could not be read word for word: %s", str(exc)[:500])
            if not pdf.exists():
                raise RunFailed("This AI model could not copy your resume word for word, so Nana cannot make a tailored one. "
                                "Choose your resume as a PDF on the site and Nana will send that file unchanged, or pick a stronger model.") from exc
            facts = FactStore(contact=contact, headline=profile.headline, summary="",
                              skill_groups=[SkillGroup(category="Skills", skills=profile.skills)] if profile.skills else [], entries=[])
    save_facts(facts, stored)
    return load_site_resume(settings, key)


def _own_import(settings: Settings, text: str) -> FactStore | None:
    """If this is the same resume you imported into Nana before, use those facts: you may have corrected them by hand."""
    if not (settings.resume_master_path.exists() and settings.resume_pdf_path.exists()):
        return None
    try:
        same = normalize(pdf_text(settings.resume_pdf_path)) == normalize(text)
        return load_facts(settings.resume_master_path) if same else None
    except Exception as exc:  # noqa: BLE001  a broken old file must not stop a run that does not need it
        log.warning("go with AI: could not compare with cv/Resume.pdf: %s", exc)
        return None
