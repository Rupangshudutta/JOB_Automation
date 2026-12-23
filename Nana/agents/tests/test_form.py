"""Reading and filling ATS forms in a real (headless) Edge. The fixtures are trimmed copies of live forms."""
from __future__ import annotations

from pathlib import Path

import pytest

from nana_agents.apply.form import Filler, detect_form, read_fields

FORMS = Path(__file__).parent / "fixtures" / "forms"


@pytest.fixture(scope="module")
def browser():
    sync_api = pytest.importorskip("playwright.sync_api")
    with sync_api.sync_playwright() as p:
        try:
            instance = p.chromium.launch(channel="msedge", headless=True)
        except Exception as exc:  # noqa: BLE001  no Edge on this machine: skip, do not fail
            pytest.skip(f"Edge is not available for browser tests: {exc}")
        yield instance
        instance.close()


@pytest.fixture()
def page(browser):
    page = browser.new_page()
    yield page
    page.close()


@pytest.fixture()
def resume(tmp_path: Path) -> Path:
    path = tmp_path / "Asha_Rao_Resume.pdf"
    path.write_bytes(b"%PDF-1.4\n%test\n")
    return path


def open_form(page, name: str):
    page.goto((FORMS / f"{name}.html").as_uri())
    return {f.label: f for f in read_fields(page, name)}


@pytest.mark.parametrize(("url", "expected"), [
    ("https://job-boards.greenhouse.io/gitlab/jobs/8638232002", ("greenhouse", "https://job-boards.greenhouse.io/gitlab/jobs/8638232002")),
    ("https://jobs.lever.co/palantir/6ed76ce8", ("lever", "https://jobs.lever.co/palantir/6ed76ce8/apply")),
    ("https://jobs.lever.co/palantir/6ed76ce8/apply", ("lever", "https://jobs.lever.co/palantir/6ed76ce8/apply")),
    ("https://jobs.ashbyhq.com/ramp/34413f8d", ("ashby", "https://jobs.ashbyhq.com/ramp/34413f8d/application")),
    ("https://himalayas.app/companies/egnyte/jobs/salesforce-administrator", None),
    ("https://job-boards.greenhouse.io/gitlab", None),
    ("javascript:alert(1)", None),
])
def test_only_greenhouse_lever_and_ashby_forms_are_supported(url, expected):
    assert detect_form(url) == expected


def test_greenhouse_fields_are_read_with_labels_kinds_and_options(page):
    fields = open_form(page, "greenhouse")
    assert fields["First Name"].kind == "text" and fields["First Name"].required
    assert fields["Phone"].kind == "text" and not fields["Phone"].required  # the tel box, not the country picker
    assert fields["Resume/CV"].kind == "file" and fields["Resume/CV"].required
    assert not fields["Cover Letter"].required
    visa = fields["Will you now or in the future require sponsorship for a visa?"]
    assert (visa.kind, visa.options, visa.required) == ("combobox", ("No", "Yes"), True)
    assert fields["Gender"].options == ("Male", "Female", "Decline To Self Identify")


def test_greenhouse_form_is_filled_and_never_submitted(page, resume):
    fields = open_form(page, "greenhouse")
    filler = Filler(page, resume)
    assert filler.fill(fields["First Name"], "Asha").ok
    assert filler.fill(fields["Resume/CV"], "resume").ok
    assert filler.fill(fields["What is your current country of residence?"], "India").ok
    assert filler.fill(fields["Gender"], "Decline To Self Identify").ok
    assert page.locator("#first_name").input_value() == "Asha"
    assert "India" in page.locator('[data-nana-box] .select__value').nth(1).inner_text()
    assert page.locator("body").get_attribute("data-submitted") is None


def test_a_choice_the_dropdown_does_not_offer_is_reported_not_forced(page, resume):
    fields = open_form(page, "greenhouse")
    outcome = Filler(page, resume).fill(fields["What is your current country of residence?"], "Iceland")
    assert not outcome.ok and "not offered" in outcome.detail


def test_lever_checkboxes_radios_location_and_selects(page, resume):
    fields = open_form(page, "lever")
    assert fields["Full name"].required and fields["Current location"].kind == "autocomplete"
    languages = fields["Language Skill(s) (Check all that apply)"]
    assert languages.kind == "checkboxes" and languages.options == ("English (ENG)", "Hindi (HIN)", "Bengali (BEN)")
    assert fields["I agree to receive updates about future jobs"].kind == "checkbox"
    filler = Filler(page, resume)
    assert filler.fill(languages, "English (ENG)\nBengali (BEN)").ok
    assert filler.fill(fields["What is your notice period?"], "30 days").ok
    assert filler.fill(fields["Current location"], "Kolkata, India").ok
    assert filler.fill(fields["Gender"], "Decline to self-identify").ok
    assert page.locator("#location-input").input_value() == "Kolkata, West Bengal, India"
    assert page.locator('input[value="Bengali (BEN)"]').is_checked() and not page.locator('input[value="Hindi (HIN)"]').is_checked()


def test_ashby_yes_no_buttons_files_and_required_marks(page, resume):
    fields = open_form(page, "ashby")
    assert fields["Phone"].kind == "text" and not fields["Phone"].required  # SMS consent radios are not the question
    question = fields["Do you have at least 1 year of Salesforce experience?"]
    assert (question.kind, question.options, question.required) == ("yesno", ("Yes", "No"), True)
    assert not fields["Anything else you want us to know?"].required
    filler = Filler(page, resume)
    assert filler.fill(question, "Yes").ok
    assert filler.fill(fields["Resume"], "resume").ok
    assert page.locator('[data-option="yes"]').get_attribute("aria-pressed") == "true"
    assert page.locator("body").get_attribute("data-submitted") is None
