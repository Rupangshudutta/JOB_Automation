import { describe, expect, it } from "vitest";
import { buildContent, untouchedDraft, type ResumeContent } from "../../src/agents/draft";
import { pdfName, resumePdf, UnprintableError } from "../../src/web/resume-pdf";
import { ASHA, MEERA } from "../agents/people";

/** The text as a tracking system would read it, with each page's lines from top to bottom. */
async function read(bytes: Uint8Array): Promise<{ pages: number; text: string; lowest: number; widest: number }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await getDocument({ data: bytes.slice() }).promise;
  let text = "";
  let lowest = Infinity;
  let widest = 0;
  for (let number = 1; number <= pdf.numPages; number++) {
    const { items } = await (await pdf.getPage(number)).getTextContent();
    for (const item of items) {
      if (!("str" in item) || !item.str.trim()) continue;
      text += `${item.str}\n`;
      lowest = Math.min(lowest, item.transform[5] as number);
      widest = Math.max(widest, (item.transform[4] as number) + item.width);
    }
  }
  return { pages: pdf.numPages, text: text.replace(/\s+/g, " "), lowest, widest };
}
const contentOf = (more: Partial<ResumeContent> = {}): ResumeContent => ({ ...buildContent(untouchedDraft(MEERA), MEERA), ...more });
const contact = { ...MEERA.contact, phone: "+91 98200 12345", location: "Pune, India", links: ["https://www.linkedin.com/in/meera"] };

describe("the resume's PDF", () => {
  it("holds everything as text a machine can read, in order", async () => {
    const { text, pages } = await read(await resumePdf(contentOf({ targetRole: "Finance Lead", additional: ["Payroll: ran it for 40 people."], certifications: ["CA Inter"] }), contact));
    expect(pages).toBe(1);
    const parts = ["Meera Iyer", "Applying for: Finance Lead", "meera@example.com", "PROFESSIONAL SUMMARY", "SKILLS", "PROFESSIONAL EXPERIENCE", "Senior Accountant", "Kaveri Mills", "Filed GST returns", "Accounts Executive", "ADDITIONAL EXPERIENCE", "Payroll: ran it", "EDUCATION", "Mysore University", "CA Inter"];
    const places = parts.map((part) => text.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("names what is being learned as just that", async () => {
    const { text } = await read(await resumePdf(contentOf({ learning: ["Power BI", "SAP"] }), contact));
    expect(text).toContain("Currently learning: Power BI, SAP");
    expect((await read(await resumePdf(contentOf(), contact))).text).not.toContain("Currently learning");
  });

  it("goes on to a second page and never past a margin, even with a very long word", async () => {
    const content = buildContent(untouchedDraft(ASHA), ASHA);
    const [group] = content.entries[0]!.groups;
    group!.bullets = Array.from({ length: 80 }, (_, n) => ({ sourceId: `${n}`, sourceText: "", changed: false, text: `Line ${n} ${"about approvals and quotes ".repeat(5)}${n === 5 ? "https://example.com/".padEnd(200, "x") : ""}` }));
    const { pages, text, lowest, widest } = await read(await resumePdf(content, contact));
    expect(pages).toBeGreaterThan(1);
    expect(text).toContain("Line 79");
    expect(lowest).toBeGreaterThanOrEqual(41);
    expect(widest).toBeLessThanOrEqual(595.28 - 41);
  });

  it("writes common signs in a way every font has, and says so when it cannot", async () => {
    const { text } = await read(await resumePdf(contentOf({ summary: "Saved ₹5,00,000 → 12% for Śaha & Co – “on time”." }), contact));
    expect(text).toContain("Saved Rs 5,00,000 -> 12% for Saha & Co – “on time”.");
    await expect(resumePdf(contentOf({ summary: "मीरा" }), contact)).rejects.toThrow(UnprintableError);
  });

  it("has a file name that every system takes", () => {
    expect(pdfName(contact, "Globex & Söhne", "Sr. Accountant (Pune)")).toBe("Meera-Iyer-Globex-Sohne-Sr-Accountant-Pune.pdf");
  });
});
