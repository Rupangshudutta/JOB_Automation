"""Answer memory rules: what Nana may fill on its own, and what it must ask you first."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from nana_agents.apply.answers import (
    FormField,
    Stored,
    clean_label,
    match_option,
    normalize_question,
    profile_key,
    profile_values,
    question_hash,
    resolve,
    traits,
)
from nana_agents.tailoring.facts import Bullet, Contact, Entry, FactStore, Group, SkillGroup

NOW = datetime(2026, 11, 9, tzinfo=UTC)
FACTS = FactStore(
    contact=Contact(name="Asha Rao", location="Kolkata, India", phone="+91 98765 43210", email="asha@example.com",
                    links=["https://www.linkedin.com/in/asha", "https://github.com/asha"]),
    summary="Salesforce Developer.",
    skill_groups=[SkillGroup(category="Salesforce", skills=["Apex"])],
    entries=[Entry(id="j1", kind="job", title="Salesforce Developer", organization="Acme India", dates="Sept 2025 - Present",
                   start="2025-09", groups=[Group(id="j1g1", bullets=[Bullet(id="j1g1b1", text="Built Apex triggers.")])])],
)
PROFILE = profile_values(FACTS)


def field(label: str, kind: str = "text", *, required: bool = True, options: tuple[str, ...] = ()) -> FormField:
    return FormField(index=0, label=label, kind=kind, required=required, options=options)  # type: ignore[arg-type]


def decide(f: FormField, *, stored: list[Stored] | None = None, confirmed: str | None = None, company: str = "GitLab"):
    return resolve(f, profile=PROFILE, confirmed=confirmed, stored=stored or [], company=company,
                   trait=traits(f.label, company), now=NOW)


def saved(answer: str, *, sensitivity: str = "normal", scope: str | None = None, expires: datetime | None = None) -> Stored:
    return Stored(id="a1", answer=answer, sensitivity=sensitivity, scope_company=scope, expires_at=expires)


def test_questions_match_regardless_of_case_punctuation_and_required_marks():
    assert clean_label("Notice period?*") == "Notice period?"
    assert normalize_question("Notice  period? ✱") == normalize_question("notice period") == "noticeperiod"
    assert question_hash("Notice period?*") == question_hash("NOTICE PERIOD")
    assert question_hash("Notice period?") != question_hash("Are you serving notice?")


@pytest.mark.parametrize(("label", "key"), [
    ("First Name*", "first_name"), ("Last Name", "last_name"), ("Legal Name", "full_name"), ("Full name ✱", "full_name"),
    ("Email", "email"), ("Phone", "phone"), ("LinkedIn Profile", "linkedin"), ("GitHub URL", "github"),
    ("Current location", "location"), ("Current company", "current_company"),
    ("What is your current country of residence?", "country"),
    ("Please choose the country in which you are located.", "country"),
    ("What's the name you'd prefer us to use throughout the interview process?", None),
    ("Why do you want to work at GitLab?", None),
])
def test_profile_fields_are_recognised_from_their_labels(label, key):
    assert profile_key(label) == key


def test_profile_values_come_from_the_fact_store():
    assert PROFILE["first_name"] == "Asha" and PROFILE["last_name"] == "Rao"
    assert PROFILE["country"] == "India" and PROFILE["linkedin"].endswith("/asha")
    assert PROFILE["current_company"] == "Acme India"


def test_contact_fields_are_filled_from_your_profile():
    result = decide(field("Email*"))
    assert (result.action, result.value) == ("fill", "asha@example.com")


def test_a_select_is_only_set_to_one_of_its_own_options():
    countries = ("Afghanistan", "India", "Indonesia")
    assert decide(field("What is your current country of residence?", "combobox", options=countries)).value == "India"
    result = decide(field("Country", "select", options=("United States", "Canada")))
    assert result.action == "ask"  # India is not offered: never pick something close


def test_option_matching_is_exact_after_normalizing():
    assert match_option("30 days", ("15 days", "30 Days", "60 days")) == "30 Days"
    assert match_option("30", ("15 days", "30 days")) is None


def test_the_resume_is_uploaded_and_other_files_are_left_for_you():
    assert decide(field("Resume/CV", "file")).action == "fill"
    assert decide(field("Cover Letter", "file", required=False)).action == "blank"
    assert decide(field("Writing sample", "file", required=True)).action == "leave"


def test_consent_tick_boxes_are_never_ticked():
    assert decide(field("I agree to the privacy policy", "checkbox")).action == "leave"


def test_new_required_questions_are_asked_and_optional_ones_left_blank():
    assert decide(field("How did you hear about us?")).action == "ask"
    assert decide(field("How did you hear about us?", required=False)).action == "blank"


def test_saved_answers_are_reused():
    result = decide(field("Are you subject to a non-compete?", "yesno", options=("Yes", "No")), stored=[saved("no")])
    assert (result.action, result.value, result.answer_id) == ("fill", "No", "a1")


def test_sensitive_answers_are_proposed_not_used():
    result = decide(field("Expected salary (INR)"), stored=[saved("12 LPA", sensitivity="high")])
    assert (result.action, result.suggestion) == ("ask", "12 LPA")


def test_stale_answers_are_reconfirmed():
    result = decide(field("Are you currently employed?", "yesno", options=("Yes", "No")),
                    stored=[saved("Yes", expires=NOW - timedelta(days=1))])
    assert (result.action, result.suggestion) == ("ask", "Yes")


def test_your_answer_for_this_job_is_used_even_for_sensitive_questions():
    result = decide(field("Expected salary (INR)"), stored=[saved("12 LPA", sensitivity="high")], confirmed="14 LPA")
    assert (result.action, result.value) == ("fill", "14 LPA")


def test_company_answers_are_never_used_for_another_company():
    stored = [saved("I love GitLab's handbook.", scope="gitlab")]
    assert decide(field("Why do you want to join us?"), stored=stored, company="GitLab").action == "fill"
    assert decide(field("Why do you want to join us?"), stored=stored, company="Ramp").action == "ask"


def test_voluntary_eeo_questions_default_to_prefer_not_to_say():
    options = ("Male", "Female", "Decline To Self Identify")
    result = decide(field("Gender", "combobox", required=False, options=options))
    assert (result.action, result.value) == ("fill", "Decline To Self Identify")


def test_traits_flag_sensitive_stale_and_company_questions():
    assert traits("Notice period", "Acme").sensitive and traits("Notice period", "Acme").expires_days == 30
    assert traits("Have you previously worked at or consulted for GitLab?", "GitLab").company_scoped
    assert traits("Why do you want to work here?", "Acme").company_scoped
    assert not traits("LinkedIn Profile", "Acme").sensitive
