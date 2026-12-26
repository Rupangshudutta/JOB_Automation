/** The Python agents' own answers, recorded before they retire: the TypeScript rules must agree with them. */
import { describe, expect, it } from "vitest";
import recorded from "../fixtures/agents-python.json";
import { buildContent, untouchedDraft, type TailorDraft } from "../../src/agents/draft";
import { FactStoreSchema, factLines } from "../../src/agents/facts";
import { addWording, scoreResume } from "../../src/agents/score";
import { skillKey, supports } from "../../src/agents/terms";
import { checkDraft } from "../../src/agents/truth";

const TODAY = new Date(Date.UTC(2026, 10, 9));

describe("the same answers as Nana's Python agents", () => {
  it("one key per skill", () => {
    for (const [term, key] of Object.entries(recorded.keys)) expect([term, skillKey(term)]).toEqual([term, key]);
  });

  describe.each(recorded.people.map((person) => ({ name: person.facts.contact.name, person })))("$name", ({ person }) => {
    const facts = FactStoreSchema.parse(person.facts);
    const full = untouchedDraft(facts);
    const short: TailorDraft = { ...full, entries: full.entries.map((entry) => ({ ...entry, bullets: entry.bullets.slice(-1) })) };

    it("which skills the resume supports", () => {
      const lines = factLines(facts);
      expect(Object.keys(recorded.keys).filter((term) => supports(term, lines))).toEqual(person.supports);
    });

    it(`${person.scores.length} scores`, () => {
      const mine = person.scores.map((item) => {
        const keywords = item.terms.map((term, index) => ({ term, must: index % 2 === 0 }));
        const content = addWording(buildContent(item.short ? short : full, facts), facts, keywords, item.title);
        const { score, missing, onlyListed } = scoreResume(content, facts, keywords, item.title);
        return { ...item, score, missing, onlyListed };
      });
      expect(mine).toEqual(person.scores);
    });

    it("which summaries are true", () => {
      const mine = person.checks.map(({ summary }) => ({ summary, ok: !checkDraft({ ...full, summary }, facts, { today: TODAY }).length }));
      expect(mine).toEqual(person.checks);
    });
  });
});
