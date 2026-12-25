"""The resume score and the refine loop: the same input always scores the same, and nothing unsupported counts."""
from __future__ import annotations

import pytest

from nana_agents.tailoring.ats import JobKeyword, Matcher, add_wording, find_keywords, key, score_resume
from nana_agents.tailoring.facts import Bullet, ConfirmedSkill, Contact, Education, Entry, FactStore, Group, SkillGroup
from nana_agents.tailoring.refine import MAX_ROUNDS, refine
from nana_agents.tailoring.tailor import TailorDraft, build_content

FACTS = FactStore(
    contact=Contact(name="Asha Rao", phone="+91 98765 43210", email="asha@example.com"), summary="Salesforce Developer.",
    skill_groups=[SkillGroup(category="Salesforce", skills=["Apex", "LWC"])], education=[Education(degree="B.Tech", institution="KU")],
    entries=[Entry(id="j1", kind="job", title="Salesforce Developer", organization="Acme", start="2024-01",
                   groups=[Group(id="g", bullets=[Bullet(id="b1", text="Built Apex triggers."), Bullet(id="b2", text="Tested REST endpoints for partners.")])])],
)
MUST = lambda *terms: [JobKeyword(term=t, must=True) for t in terms]  # noqa: E731


def draft(*bullets: tuple[str, str], summary: str = "Salesforce Developer.") -> TailorDraft:
    return TailorDraft(summary=summary, skills_first=[], entries=[{"entry_id": "j1", "bullets": [{"source_id": i, "text": t} for i, t in bullets]}])  # type: ignore[list-item]


FULL = draft(("b1", "Built Apex triggers."), ("b2", "Tested REST endpoints for partners."))


class StubLLM:
    def __init__(self, *replies: object) -> None:
        self.replies, self.prompts = list(replies), []

    def complete_json(self, system, user, schema):
        self.prompts.append(user)
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]


@pytest.fixture()
def matcher(profile):
    return Matcher(profile)


def test_a_resume_with_everything_the_job_names_scores_100(matcher):
    content = add_wording(build_content(FULL, FACTS), FACTS, MUST("Apex", "Lightning Web Components"), "Apex Developer", matcher)
    assert score_resume(content, FACTS, MUST("Apex", "Lightning Web Components"), "Apex Developer", matcher).score == 100


def test_a_missing_required_skill_keeps_it_well_below_98_and_a_nice_to_have_costs_less(matcher):
    content = add_wording(build_content(FULL, FACTS), FACTS, [], "Apex Developer", matcher)
    required = score_resume(content, FACTS, MUST("Apex", "Kafka"), "Apex Developer", matcher)
    optional = score_resume(content, FACTS, [*MUST("Apex"), JobKeyword(term="Kafka", must=False)], "Apex Developer", matcher)
    assert required.missing == ["Kafka"] and required.score < optional.score < 98


@pytest.mark.parametrize(("term", "mine"), [
    ("Lightning Web Components", True),  # LWC in the resume: another spelling of the same tool
    ("RESTful services", True),  # "Tested REST endpoints": the word that carries the meaning is there
    ("REST testing", True), ("Kafka", False), ("Java", False),
    ("partner management", False),  # one of the two words is not enough
])
def test_what_counts_as_supported_by_the_resume(matcher, term, mine):
    assert matcher.supports(term, FACTS.all_text().split("\n")) is mine


def test_the_postings_wording_is_added_only_for_what_the_resume_supports(matcher):
    content = add_wording(build_content(FULL, FACTS), FACTS, MUST("RESTful services", "Kafka"), "Developer", matcher)
    assert content["skill_groups"][-1] == {"category": "Related", "skills": ["RESTful services"]}


def test_keywords_must_really_be_in_the_posting(matcher):
    llm = StubLLM(type("F", (), {"keywords": MUST("Apex", "apex", "Rust", "Strong communication skills", "development", "CI/CD pipelines")}))
    found = find_keywords(llm, matcher, title="Apex Developer", description="Apex development, CI/CD pipelines and LWC. Strong communication skills.",
                          listed=["LWC", "Docker"], max_chars=6000)
    assert [k.term for k in found] == ["Apex", "CI/CD pipelines", "LWC"]


def test_the_same_skill_has_one_key_however_it_is_written():
    assert key("Kafka") == key("kafka tools") and key("CI/CD pipelines") == key("ci/cd pipeline") and key("Java") != key("JavaScript")


def test_the_loop_stops_when_only_the_person_can_add_more(matcher, profile):
    llm = StubLLM(FULL)
    start = build_content(FULL, FACTS)
    result = refine(llm, FACTS, profile, matcher, MUST("Apex", "Kafka"), start, title="Apex Developer", company="Acme", description="")
    assert result.rounds == 1 and result.report.missing == ["Kafka"]
    assert "never use them: Kafka" in llm.prompts[0].replace("Never", "never")


def test_a_bad_round_never_replaces_a_better_draft(matcher, profile):
    weak = draft(("b2", "Tested REST endpoints for partners."))  # does not show Apex in use
    invented = draft(("b1", "Built Apex triggers and Kafka streams."))
    result = refine(StubLLM(weak, invented, weak), FACTS, profile, matcher, MUST("Apex"), build_content(FULL, FACTS),
                    title="Apex Developer", company="Acme", description="")
    assert result.content is not None and result.report.score == 90 and result.rounds == 3 < MAX_ROUNDS


def test_confirmed_details_go_in_word_for_word(matcher):
    facts = FACTS.model_copy(update={"confirmed": [ConfirmedSkill(skill="Kafka", has=True, detail="Ran Kafka at Acme."), ConfirmedSkill(skill="Go", has=False),
                                                 ConfirmedSkill(skill="Flow", has=True, detail="Built approval steps.")]})
    content = build_content(FULL, facts)
    assert content["additional"] == ["Ran Kafka at Acme.", "Flow: Built approval steps."] and "Go" not in str(content["skill_groups"])
    assert score_resume(add_wording(content, facts, MUST("Kafka"), "Developer", matcher), facts, MUST("Kafka"), "Developer", matcher).score == 100
