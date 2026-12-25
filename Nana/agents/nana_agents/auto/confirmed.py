"""Skills you told Nana about, or said you do not have, when a job asked for something your resume does not show."""
from __future__ import annotations

import psycopg

from nana_agents.tailoring.ats import JobKeyword, Matcher, key
from nana_agents.tailoring.facts import ConfirmedSkill, FactStore


def person_of(facts: FactStore) -> str:
    return (facts.contact.email or "").strip().lower()


def load_confirmed(conn: psycopg.Connection, facts: FactStore) -> dict[str, ConfirmedSkill]:
    rows = conn.execute("SELECT skill_key, skill, has, detail FROM confirmed_skills WHERE person = %s", (person_of(facts),)).fetchall()
    return {r["skill_key"]: ConfirmedSkill(skill=r["skill"], has=r["has"], detail=r["detail"]) for r in rows}


def with_confirmed(facts: FactStore, confirmed: dict[str, ConfirmedSkill], profile_skills: list[str], keywords: list[JobKeyword],
                   matcher: Matcher) -> FactStore:
    """The resume's facts plus what you confirmed, limited to what this job asks for. Two sources, both your own word:
    answers you gave Nana, and the skills in the profile you checked on the site."""
    on_profile = {matcher.canonical(s) for s in profile_skills}
    added: list[ConfirmedSkill] = []
    for item in keywords:
        answer = confirmed.get(key(item.term))
        if answer is not None and answer.has:
            added.append(ConfirmedSkill(skill=item.term, has=True, detail=answer.detail))
        elif answer is None and matcher.canonical(item.term) in on_profile and not matcher.supports(item.term, facts.all_text().split("\n")):
            added.append(ConfirmedSkill(skill=item.term, has=True))
    return facts.model_copy(update={"confirmed": added})
