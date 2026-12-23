"""Contact finder: only real application addresses from the posting, with the domain checked."""
from __future__ import annotations

import pytest

from nana_agents.outreach.finder import domain_matches_company, find_jd_contacts

# The 10 cases from design section 9.3, plus lines taken from real postings in the database.
CASES = [
    ("Send your CV to jobs@acme.com.", ["jobs@acme.com"]),
    ("Please email your resume to hr [at] acme [dot] com today.", ["hr@acme.com"]),
    ("Questions about your data? Write to privacy@acme.com.", []),
    ("For accommodations, contact access@acme.com.", []),
    ("Apply by writing to noreply@acme.com.", []),
    ("Our office address is info@acme.com.", []),
    ("We move through the backlog quickly; contact team@acme.com.", []),  # "through" must not count as "hr"
    ("Send your CV to jobs@acme.com. Recruiters: jobs@acme.com.", ["jobs@acme.com"]),
    ("We are hiring engineers who love Apex.", []),
    ("Send your resume to [jobs@acme.com](mailto:jobs@acme.com).", ["jobs@acme.com"]),
    # Real postings:
    ("If you require accommodations during the hiring process, please contact [people@hippocraticai.com](mailto:people@hippocraticai.com).", []),
    ("To discuss any adjustments to the application process or provide us with feedback please contact hr@curtins.com", []),
    ("Job offers only originate from an @mavenclinic.com email address (e.g jsmith@mavenclinic.com).", []),
    ("Email your portfolio, GitHub repository, and 1-2 projects to [techjobs@fluencetraining.com](mailto:techjobs@fluencetraining.com), "
     "along with a short note on a security/privacy consideration you implemented.", ["techjobs@fluencetraining.com"]),
    ("If you would like to request an alternative selection process, please contact us at [careers@duckduckgo.com](mailto:careers@duckduckgo.com).", []),
    ("For general and additional inquiries, please contact us at careers@mavenclinic.com.", []),
    ("If you have any questions or comments, please send an email to privacy@jumio.com.", []),
]


@pytest.mark.parametrize(("text", "expected"), CASES)
def test_finds_only_application_addresses(text, expected):
    assert [c.email for c in find_jd_contacts(text, "Acme")] == expected


def test_the_sentence_is_kept_as_evidence():
    [contact] = find_jd_contacts("We value you.\nSend your CV to jobs@acme.com. For accommodations, contact access@acme.com.", "Acme")
    assert contact.sentence == "Send your CV to jobs@acme.com"


@pytest.mark.parametrize(("email", "company", "verified"), [
    ("jobs@mitremedia.com", "Mitre Media", True),
    ("techjobs@fluencetraining.com", "Fluence International, Inc.", True),
    ("careers@marktine.com", "Marktine Technology Solutions Pvt Ltd", True),
    ("hiring.acme@gmail.com", "Acme", False),  # free mail: kept, but flagged
    ("jobs@other-company.com", "Acme", False),
])
def test_domain_check(email, company, verified):
    assert domain_matches_company(email, company) is verified
