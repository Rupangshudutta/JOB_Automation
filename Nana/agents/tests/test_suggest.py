"""Suggested answers: earlier answers first, the AI only for ordinary questions, and nothing the resume does not show."""
from __future__ import annotations

from nana_agents.apply.answers import FormField, Resolution, question_hash
from nana_agents.apply.suggest import similar_answer, suggest_answers
from tests.test_ats import FACTS


class StubLLM:
    def __init__(self, *answers: tuple[int, str | None]) -> None:
        self.answers, self.prompts = answers, []

    def complete_json(self, system, user, schema):
        self.prompts.append(user)
        return schema.model_validate({"answers": [{"number": n, "answer": a} for n, a in self.answers]})


def ask(label: str, kind: str = "textarea", options: tuple[str, ...] = ()):
    return FormField(index=0, label=label, kind=kind, required=True, options=options), Resolution("ask", reason="New question.")  # type: ignore[arg-type]


def run(db, profile, llm, *asks):
    return [d for _, d in suggest_answers(db, list(asks), company="Beta", title="Apex Developer", description="We use Apex.", facts=FACTS, profile=profile, llm=llm)]


def save(db, question: str, answer: str) -> None:
    db.execute("INSERT INTO answers (question_text, question_hash, answer) VALUES (%s, %s, %s)", (question, question_hash(question), answer))


def test_an_earlier_answer_to_nearly_the_same_question_is_suggested_without_the_ai(db, profile):
    save(db, "What is your current notice period?", "30 days")
    llm = StubLLM()
    [decision] = run(db, profile, llm, ask("Notice period (current)"))
    assert decision.suggestion == "30 days" and "before" in decision.reason and llm.prompts == []


def test_sensitive_questions_never_reach_the_ai(db, profile):
    llm = StubLLM((1, "Built Apex triggers."))
    decisions = run(db, profile, llm, ask("What salary do you expect?"), ask("Describe a project you are proud of"))
    assert [d.suggestion for d in decisions] == [None, "Built Apex triggers."]
    assert "salary" not in llm.prompts[0]


def test_invented_or_unusable_answers_are_dropped(db, profile):
    llm = StubLLM((1, "I ran Kubernetes for 9 years."), (2, "Maybe"), (3, None), (9, "x"))
    decisions = run(db, profile, llm, ask("Tell us about yourself"), ask("Do you know Apex?", "select", ("Yes", "No")), ask("Why us?"))
    assert [d.suggestion for d in decisions] == [None, None, None]


def test_different_questions_are_not_mixed_up():
    known = [("Are you willing to work night shifts?", "No"), ("What is your notice period?", "30 days")]
    assert similar_answer("Are you willing to relocate to Pune?", known) is None
    assert similar_answer("Your notice period", known) == ("What is your notice period?", "30 days")


def test_your_past_with_the_employer_is_always_yours_to_answer(db, profile):
    llm = StubLLM((1, "Built Apex triggers."), (2, "Built Apex triggers."))
    yours = ["Have you previously worked at or consulted for Beta?", "Have you applied to Beta before?", "Are you related to anyone at Beta?", "Were you referred by an employee?"]
    decisions = run(db, profile, llm, *[ask(q) for q in yours], ask("What are you currently working on?"))
    assert [d.suggestion for d in decisions] == [None, None, None, None, "Built Apex triggers."]
