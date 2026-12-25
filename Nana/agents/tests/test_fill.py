"""A whole fill run against a real database and a headless Edge showing a trimmed Greenhouse form."""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path

import pytest

from nana_agents.apply.answers import question_hash
from nana_agents.apply.fill import UNSUPPORTED, fill_application
from tests.conftest import make_settings
from tests.test_answers import FACTS

FORMS = Path(__file__).parent / "fixtures" / "forms"
FORM_URL = "https://job-boards.greenhouse.io/acme/jobs/123"
VISA = "Will you now or in the future require sponsorship for a visa?"
WORKED_HERE = "Have you previously worked at or consulted for Acme?"


@pytest.fixture(scope="module")
def browser():
    sync_api = pytest.importorskip("playwright.sync_api")
    with sync_api.sync_playwright() as p:
        try:
            instance = p.chromium.launch(channel="msedge", headless=True)
        except Exception as exc:  # noqa: BLE001
            pytest.skip(f"Edge is not available for browser tests: {exc}")
        yield instance
        instance.close()


@pytest.fixture()
def opener(browser):
    """Stands in for Nana's browser window: every request gets the fixture form; nothing leaves the machine."""
    opened = []

    @contextmanager
    def open_page(_settings):
        page = browser.new_page()
        page.route("**/*", lambda route: route.fulfill(body=(FORMS / "greenhouse.html").read_text(encoding="utf-8"),
                                                       content_type="text/html"))
        opened.append(page)
        yield page

    open_page.opened = opened  # type: ignore[attr-defined]
    return open_page


@pytest.fixture()
def settings(tmp_path: Path):
    return make_settings(output_dir=tmp_path / "output")


def _application(db, tmp_path: Path, *, url: str = FORM_URL, status: str = "filling") -> str:
    job = db.execute(
        """INSERT INTO jobs (company_name, source, canonical_url, url_hash, dedupe_key, title, raw)
           VALUES ('Acme', 'test', %s, md5(%s), md5(%s), 'Salesforce Developer', '{}') RETURNING id""",
        (url, url, url),
    ).fetchone()["id"]
    app = db.execute("INSERT INTO applications (job_id, status) VALUES (%s, %s) RETURNING id", (job, status)).fetchone()["id"]
    pdf = tmp_path / "resume.pdf"
    pdf.write_bytes(b"%PDF-1.4\n%test\n")
    db.execute("""INSERT INTO resume_versions (application_id, version, status, content, report, pdf_path, model)
                  VALUES (%s, 1, 'approved', '{}', '{}', %s, 'test')""", (app, str(pdf)))
    return app


def _status(db, app) -> str:
    return db.execute("SELECT status FROM applications WHERE id = %s", (app,)).fetchone()["status"]


def test_new_required_questions_are_asked_before_anything_is_filled(db, tmp_path, settings, opener):
    app = _application(db, tmp_path)
    assert fill_application(db, settings, FACTS, app, open_page=opener) == "needs_input"
    assert _status(db, app) == "needs_input"
    asks = {r["question_text"]: r for r in db.execute("SELECT * FROM question_asks WHERE application_id = %s", (app,))}
    assert set(asks) == {VISA, WORKED_HERE}
    assert asks[VISA]["sensitivity"] == "high" and asks[VISA]["options"] == ["No", "Yes"]
    assert asks[WORKED_HERE]["suggested_scope"] == "company" and asks[WORKED_HERE]["company_key"] == "acme"
    assert opener.opened[0].is_closed()  # nothing half-filled is left open
    run = db.execute("SELECT outcome, report FROM fill_runs WHERE application_id = %s", (app,)).fetchone()
    assert run["outcome"] == "needs_input" and run["report"]["counts"]["ask"] == 2


def test_after_you_answer_the_form_is_filled_and_left_open_for_you_to_submit(db, tmp_path, settings, opener):
    app = _application(db, tmp_path)
    fill_application(db, settings, FACTS, app, open_page=opener)
    db.execute("UPDATE question_asks SET status = 'answered', answer = 'No', answered_at = now() WHERE application_id = %s", (app,))
    db.execute("UPDATE applications SET status = 'filling' WHERE id = %s", (app,))

    assert fill_application(db, settings, FACTS, app, open_page=opener) == "ready_to_submit"
    page = opener.opened[-1]
    assert not page.is_closed()
    assert page.locator("#first_name").input_value() == "Asha" and page.locator("#email").input_value() == "asha@example.com"
    assert page.locator("#question_4").input_value() == "No"
    assert page.locator("#resume").evaluate("el => el.files.length") == 1
    assert page.locator("#cover_letter").evaluate("el => el.files.length") == 0
    assert page.locator("body").get_attribute("data-submitted") is None  # Nana never submits
    run = db.execute("SELECT report, screenshot_path FROM fill_runs WHERE application_id = %s ORDER BY created_at DESC LIMIT 1",
                     (app,)).fetchone()
    assert Path(run["screenshot_path"]).exists()
    rows = {r["label"]: r for r in run["report"]["fields"]}
    assert rows["What is your current country of residence?"]["value"] == "India"
    assert rows["Gender"]["value"] == "Decline To Self Identify"
    assert rows["Cover Letter"]["action"] == "blank"
    assert run["report"]["counts"]["problems"] == 0
    assert _status(db, app) == "ready_to_submit"


def test_saved_answers_mean_fewer_questions(db, tmp_path, settings, opener):
    db.execute("INSERT INTO answers (question_text, question_hash, answer, scope_company) VALUES (%s, %s, 'No', 'acme')",
               (WORKED_HERE, question_hash(WORKED_HERE)))
    app = _application(db, tmp_path)
    fill_application(db, settings, FACTS, app, open_page=opener)
    asked = [r["question_text"] for r in db.execute("SELECT question_text FROM question_asks WHERE application_id = %s", (app,))]
    assert asked == [VISA]


def test_unsupported_sites_go_to_manual_without_opening_a_browser(db, tmp_path, settings, opener):
    app = _application(db, tmp_path, url="https://himalayas.app/companies/acme/jobs/salesforce-developer")
    assert fill_application(db, settings, FACTS, app, open_page=opener) == "manual_required"
    assert opener.opened == []
    run = db.execute("SELECT report FROM fill_runs WHERE application_id = %s", (app,)).fetchone()
    assert run["report"]["reason"] == UNSUPPORTED


def test_an_application_you_moved_on_from_is_left_alone(db, tmp_path, settings, opener):
    app = _application(db, tmp_path, status="submitted")
    assert fill_application(db, settings, FACTS, app, open_page=opener).startswith("skipped")
    assert opener.opened == []


def test_suggestions_are_shown_with_the_questions_but_never_typed_into_the_form(db, tmp_path, settings, opener):
    from dataclasses import replace
    app = _application(db, tmp_path)
    outcome = fill_application(db, settings, FACTS, app, open_page=opener, suggest=lambda asks: [(f, replace(d, suggestion="No", reason="Check it.")) for f, d in asks])
    assert outcome == "needs_input"
    asks = db.execute("SELECT suggestion, status, answer FROM question_asks WHERE application_id = %s", (app,)).fetchall()
    assert asks and all((a["suggestion"], a["status"], a["answer"]) == ("No", "open", None) for a in asks)
