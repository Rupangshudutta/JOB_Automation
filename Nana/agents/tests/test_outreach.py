"""Outreach drafts: To: from the posting only, one draft per address, 30-day rule, truthful bodies."""
from __future__ import annotations

from nana_agents.outreach.draft import EmailDraft, JobRef, check_email, draft_for_application
from nana_agents.tailoring.facts import Bullet, Contact, Entry, FactStore, Group, SkillGroup

FACTS = FactStore(
    contact=Contact(name="Asha Rao", phone="+91 98765 43210", email="asha@example.com", links=["https://linkedin.com/in/asha"]),
    summary="Salesforce Developer with over a year of experience in Apex and LWC.",
    skill_groups=[SkillGroup(category="Salesforce", skills=["Apex", "LWC"])],
    entries=[Entry(id="j1", kind="job", title="Salesforce Developer", organization="Acme", start="2025-09",
                   groups=[Group(id="j1g1", bullets=[Bullet(id="j1g1b1", text="Built Apex triggers and LWC pages.")])])],
)
GOOD = EmailDraft(subject="Application: Salesforce Developer",
                  body="Hello,\n\nI would like to apply for the Salesforce Developer role. My tailored resume is attached. "
                       "I build Apex triggers and LWC pages.\n\nThank you.")


class StubLLM:
    def __init__(self, *drafts: EmailDraft) -> None:
        self.drafts = list(drafts)
        self.prompts: list[str] = []

    def complete_json(self, system, user, schema):
        self.prompts.append(user)
        return self.drafts.pop(0)


def _job(db, n: int, description: str, status: str = "ready_to_apply"):
    job = db.execute(
        """INSERT INTO jobs (company_name, source, canonical_url, url_hash, dedupe_key, title, description_md, raw)
           VALUES ('Acme', 'test', %s, md5(%s), md5(%s), 'Salesforce Developer', %s, '{}') RETURNING id""",
        (f"https://acme.example/jobs/{n}", str(n), str(n), description),
    ).fetchone()["id"]
    return db.execute("INSERT INTO applications (job_id, status) VALUES (%s, %s) RETURNING id", (job, status)).fetchone()["id"]


POSTING = "We use Apex and LWC. Send your CV to jobs@acme.com. For accommodations, write to access@acme.com."


def test_a_posting_with_a_contact_gets_one_draft_with_your_signature(db, profile):
    app_id = _job(db, 1, POSTING)
    outcome = draft_for_application(db, StubLLM(GOOD), FACTS, profile, app_id, "stub")
    assert outcome.startswith("drafted an email to jobs@acme.com")
    row = db.execute("SELECT to_email, body, domain_verified, model FROM outreach_emails").fetchone()
    assert (row["to_email"], row["domain_verified"], row["model"]) == ("jobs@acme.com", True, "stub")
    assert "Asha Rao" in row["body"] and "https://acme.example/jobs/1" in row["body"]
    assert db.execute("SELECT email FROM contacts").fetchone()["email"] == "jobs@acme.com"


def test_no_contact_in_the_posting_means_no_email(db, profile):
    app_id = _job(db, 1, "We use Apex and LWC. Apply on our website.")
    llm = StubLLM()
    assert draft_for_application(db, llm, FACTS, profile, app_id, "stub").startswith("no contact email")
    assert llm.prompts == [] and db.execute("SELECT count(*) AS n FROM outreach_emails").fetchone()["n"] == 0


def test_two_jobs_at_one_address_share_one_email(db, profile):
    first, second = _job(db, 1, POSTING), _job(db, 2, POSTING)
    draft_for_application(db, StubLLM(GOOD), FACTS, profile, first, "stub")
    assert draft_for_application(db, StubLLM(GOOD), FACTS, profile, second, "stub").startswith("updated the draft")
    rows = db.execute("SELECT job_ids, body FROM outreach_emails").fetchall()
    assert len(rows) == 1 and len(rows[0]["job_ids"]) == 2 and "Postings:" in rows[0]["body"]


def test_an_address_emailed_in_the_last_30_days_is_not_drafted_again(db, profile):
    app_id = _job(db, 1, POSTING)
    db.execute("""INSERT INTO outreach_emails (to_email, subject, body, job_ids, domain_verified, status, sent_at)
                  VALUES ('jobs@acme.com', 's', 'b', '{}', true, 'sent', now() - interval '3 days')""")
    assert draft_for_application(db, StubLLM(), FACTS, profile, app_id, "stub").startswith("skipped: you emailed")


def test_untruthful_drafts_fall_back_to_the_template(db, profile):
    app_id = _job(db, 1, POSTING)
    bad = EmailDraft(subject="Application", body="I have 5 years of AWS experience. Reach me at asha@example.com.")
    outcome = draft_for_application(db, StubLLM(bad, bad), FACTS, profile, app_id, "stub")
    assert "written from the template" in outcome
    assert db.execute("SELECT model FROM outreach_emails").fetchone()["model"] == "template"


def test_check_email_catches_links_placeholders_and_invented_claims(profile):
    jobs = [JobRef(id=None, title="Salesforce Developer", company="Acme", url="u", description_md="")]
    bad = EmailDraft(subject="Hi [Name]", body="I know Kubernetes. See https://x.io")
    problems = check_email(bad, FACTS, profile, jobs)
    assert any("placeholder" in p for p in problems)
    assert any("address or link" in p for p in problems)
    assert any("Kubernetes" in p for p in problems)
    assert check_email(GOOD, FACTS, profile, jobs) == []
