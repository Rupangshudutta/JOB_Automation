"""The fact store import: contact details stay local, and nothing the LLM returns is trusted unchecked."""
from __future__ import annotations

import pytest

from nana_agents.tailoring.facts import (
    _RawBulletGroup,
    _RawEntry,
    _RawResume,
    check_against_pdf,
    import_resume,
    normalize,
    parse_contact,
    redact,
)

PDF = """Asha Rao
Salesforce Developer | Apex, LWC
Kolkata, India | +91 98765 43210 | asha.rao@example.com
https://www.linkedin.com/in/asha-rao/
PROFESSIONAL SUMMARY
Salesforce Developer with one year of experience.
TECHNICAL SKILLS
Salesforce: Apex, SOQL
PROFESSIONAL EXPERIENCE
Salesforce Developer Sept 2025 – Present
Acme Pvt Ltd, Kolkata, India
• Built Goal Seek, which back-solves a target quote total through
discount or custom price (Apex).
• Cut PDF generation from about 12 s to 1 s.
EDUCATION
B.Tech Computer Science 2021 – 2025
"""


def _raw(bullets: list[str], summary: str = "Salesforce Developer with one year of experience.") -> _RawResume:
    return _RawResume(
        headline="Salesforce Developer | Apex, LWC",
        summary=summary,
        skill_groups=[{"category": "Salesforce", "skills": ["Apex", "SOQL"]}],
        entries=[_RawEntry(kind="job", title="Salesforce Developer", organization="Acme Pvt Ltd",
                           dates="Sept 2025 – Present", start="2025-09", groups=[_RawBulletGroup(bullets=bullets)])],
        education=[],
        certifications=[],
    )


GOOD_BULLETS = [
    "Built Goal Seek, which back-solves a target quote total through discount or custom price (Apex).",
    "Cut PDF generation from about 12 s to 1 s.",
]


class StubLLM:
    def __init__(self, *replies: _RawResume) -> None:
        self.replies = list(replies)
        self.prompts: list[str] = []

    def complete_json(self, system, user, schema):
        self.prompts.append(user)
        return self.replies.pop(0)


def test_contact_details_are_read_by_code_and_removed_before_the_llm():
    contact = parse_contact(PDF)
    assert (contact.name, contact.location, contact.email) == ("Asha Rao", "Kolkata, India", "asha.rao@example.com")
    assert contact.phone == "+91 98765 43210"
    assert contact.links == ["https://www.linkedin.com/in/asha-rao/"]
    cleaned = redact(PDF, contact)
    for secret in ("Asha Rao", "asha.rao@example.com", "98765", "linkedin"):
        assert secret not in cleaned
    assert "2021 – 2025" in cleaned  # a date range is not a phone number


def test_a_faithful_extraction_passes_the_check():
    assert check_against_pdf(_raw(GOOD_BULLETS), PDF) == []


def test_an_invented_or_reworded_bullet_is_caught():
    problems = check_against_pdf(_raw([GOOD_BULLETS[0], "Cut PDF generation from about 12 s to 0.5 s."]), PDF)
    assert any("not in the PDF" in p and "0.5" in p for p in problems)


def test_a_dropped_bullet_is_caught():
    problems = check_against_pdf(_raw(GOOD_BULLETS[:1]), PDF)
    assert any("missing from the result" in p and "Cut PDF" in p for p in problems)


def test_import_retries_once_with_the_problems_then_assigns_stable_ids():
    llm = StubLLM(_raw(GOOD_BULLETS[:1]), _raw(GOOD_BULLETS))
    facts = import_resume(llm, PDF)
    assert "missing from the result" in llm.prompts[1]
    assert all("asha.rao@example.com" not in prompt for prompt in llm.prompts)
    assert [b.id for b in facts.entries[0].groups[0].bullets] == ["j1g1b1", "j1g1b2"]
    assert "contact" not in facts.for_llm()


def test_import_gives_up_after_two_wrong_answers():
    with pytest.raises(ValueError, match="word for word"):
        import_resume(StubLLM(_raw(GOOD_BULLETS[:1]), _raw(GOOD_BULLETS[:1])), PDF)


def test_normalize_survives_line_breaks_bullets_and_dashes():
    assert normalize("through\ndiscount – (Apex).") == "through discount apex"
