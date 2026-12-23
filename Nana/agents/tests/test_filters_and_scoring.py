from __future__ import annotations

import pytest

from nana_agents.pipeline.filters import location_eligibility, parse_experience, title_exclusion
from nana_agents.pipeline.keyword_score import KeywordScorer
from nana_agents.text import canonical_url, dedupe_key, html_to_markdown

ELIGIBLE = ["india", "kolkata", "bengaluru", "bangalore", "worldwide", "anywhere", "apac", "new delhi"]


@pytest.mark.parametrize(
    ("location", "restrictions", "expected"),
    [
        ("Bengaluru, India", (), "eligible"),
        ("Remote", (), "unknown"),
        (None, (), "unknown"),
        ("Remote - Germany", (), "ineligible"),
        ("Boston", (), "ineligible"),
        ("Indianapolis, Indiana", (), "ineligible"),  # "india" must be a whole word
        (None, ("United States",), "ineligible"),
        (None, ("India",), "eligible"),
        (None, ("Anywhere in the World",), "eligible"),
        (None, ("USA Only",), "ineligible"),
        ("Remote - APAC", (), "eligible"),
        ("New  Delhi", (), "eligible"),
        ("United States or India", (), "eligible"),
    ],
)
def test_location_eligibility(location, restrictions, expected):
    assert location_eligibility(location, restrictions, ELIGIBLE) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("We need 3+ years of experience with Apex.", (3, None)),
        ("2-4 years experience in Salesforce", (2, 4)),
        ("5 to 7 years of professional experience", (5, 7)),
        ("Minimum 4 years of Salesforce development experience", (4, None)),
        ("Experience: 1-3 years", (1, 3)),
        ("3+ years of experience with React; 1+ years experience with LWC", (3, None)),
        ("We have been around for 10 years and love our team.", (None, None)),
        ("No experience requirements listed.", (None, None)),
    ],
)
def test_parse_experience(text, expected):
    assert parse_experience(text) == expected


@pytest.mark.parametrize(
    ("title", "excluded"),
    [
        ("Senior Salesforce Developer", True),
        ("Sr. Apex Developer", True),
        ("Salesforce Developer", False),
        ("Staffing Coordinator", False),  # whole words only: "staff" must not match "staffing"
        ("Leadership Development Associate", False),
    ],
)
def test_title_exclusion(title, excluded):
    words = ["senior", "sr", "lead", "staff", "manager"]
    assert (title_exclusion(title, words) is not None) is excluded


def test_keyword_score_counts_lwc_and_cpq(profile):
    """The three-letter skills job_search_agent never counted."""
    scorer = KeywordScorer(profile)
    result = scorer.score("Salesforce CPQ Developer", "Build LWC components, write Apex and SOQL, configure CPQ pricing.")
    assert {"LWC", "CPQ", "Apex", "SOQL", "Salesforce"} <= set(result.matched)
    assert result.title_matched == ["Salesforce", "CPQ"]
    # Salesforce and CPQ are in the title (3 x 2 each = 12), LWC, Apex and SOQL only in the
    # description (3 each = 9): 21 of the 24 target points, so round(100 * 21 / 24) = 88.
    assert result.points == 21
    assert result.score == 88


def test_keyword_score_ranks_unrelated_jobs_low(profile):
    scorer = KeywordScorer(profile)
    assert scorer.score("Freelance Writer", "Write blog posts about travel.").score == 0
    assert scorer.score("Full Stack Developer", "Angular, TypeScript and Node.js").score < scorer.score(
        "Salesforce Developer", "Apex, LWC, SOQL"
    ).score


def test_keyword_score_needs_whole_words(profile):
    scorer = KeywordScorer(profile)
    assert "React" not in scorer.score("Developer", "We are reactive and proactive.").matched


def test_canonical_url_drops_tracking_and_normalizes_host():
    assert (
        canonical_url("https://remoteOK.com/remote-jobs/x-123/?utm_source=api&ref=feed#apply")
        == "https://remoteok.com/remote-jobs/x-123"
    )
    assert canonical_url("https://jobs.lever.co/acme/ABC?b=2&a=1") == "https://jobs.lever.co/acme/ABC?a=1&b=2"


def test_dedupe_key_ignores_case_and_punctuation():
    assert dedupe_key("Acme, Inc.", "Salesforce Developer!", "Remote") == dedupe_key("ACME INC", "salesforce  developer", "remote")


def test_html_to_markdown_keeps_mailto_links_and_drops_scripts():
    md = html_to_markdown('<p>Send your CV to <a href="mailto:hr@acme.com">HR</a></p><script>alert(1)</script><ul><li>Apex</li></ul>')
    assert "mailto:hr@acme.com" in md and "alert" not in md and "- Apex" in md
