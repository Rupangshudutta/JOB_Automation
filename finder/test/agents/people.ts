/** Invented people in different fields, so that no rule works only for one kind of resume. */
import { FactStoreSchema, type FactStore } from "../../src/agents/facts";
import type { TailorDraft } from "../../src/agents/draft";

export const ASHA: FactStore = FactStoreSchema.parse({
  contact: { name: "Asha Rao", email: "asha@example.com", phone: "+91 98765 43210" },
  headline: "Salesforce Developer",
  summary: "Salesforce Developer with over a year of experience in Apex and LWC.",
  skillGroups: [
    { category: "Salesforce", skills: ["Apex", "LWC", "SOQL"] },
    { category: "Web", skills: ["TypeScript", "Angular"] },
  ],
  entries: [
    {
      id: "j1", kind: "job", title: "Salesforce Developer", organization: "Acme", start: "2025-09",
      groups: [{ id: "j1g1", name: "Acme CPQ", bullets: [
        { id: "j1g1b1", text: "Built the quote approval workflow in Apex and LWC." },
        { id: "j1g1b2", text: "Cut PDF generation from about 12 s to 1 s." },
        { id: "j1g1b3", text: "Wrote SOQL queries within governor limits." },
      ] }],
    },
    { id: "p2", kind: "project", title: "Side Project", groups: [{ id: "p2g1", bullets: [{ id: "p2g1b1", text: "Built an Angular and TypeScript app." }] }] },
  ],
});

export const MEERA: FactStore = FactStoreSchema.parse({
  contact: { name: "Meera Iyer", email: "meera@example.com" },
  headline: "Accountant",
  summary: "Accountant with 6 years in manufacturing finance.",
  skillGroups: [{ category: "Finance", skills: ["Tally Prime", "GST returns", "Excel", "Bank reconciliation"] }],
  entries: [
    {
      id: "j1", kind: "job", title: "Senior Accountant", organization: "Kaveri Mills", start: "2022-04",
      groups: [{ id: "j1g1", bullets: [
        { id: "j1g1b1", text: "Closed the books for 3 plants within 5 working days each month." },
        { id: "j1g1b2", text: "Filed GST returns for all plants with no late fee in 24 months." },
        { id: "j1g1b3", text: "Trained two junior accountants on Tally Prime." },
      ] }],
    },
    {
      id: "j2", kind: "job", title: "Accounts Executive", organization: "Nandi Traders", start: "2020-06",
      groups: [{ id: "j2g1", bullets: [
        { id: "j2g1b1", text: "Matched 400 supplier invoices a month against bank statements in Excel." },
        { id: "j2g1b2", text: "Answered queries from the yearly audit." },
      ] }],
    },
  ],
  education: [{ degree: "B.Com", institution: "Mysore University" }],
});

export const TODAY = new Date(Date.UTC(2026, 10, 9));

export function ashaDraft(overrides: Partial<TailorDraft> = {}): TailorDraft {
  return {
    summary: "Salesforce Developer experienced in Apex, LWC and SOQL.",
    entries: [{ entryId: "j1", bullets: [
      { sourceId: "j1g1b3", text: "Wrote efficient SOQL queries within governor limits." },
      { sourceId: "j1g1b1", text: "Built the quote approval workflow using Apex and Lightning Web Components (LWC)." },
      { sourceId: "j1g1b2", text: "Cut PDF generation from about 12 s to 1 s." },
    ] }],
    skillsFirst: ["SOQL", "Apex"],
    ...overrides,
  };
}
