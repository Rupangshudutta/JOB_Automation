/**
 * A tailored resume as a PDF, made in the browser: one column, real text and the usual headings, which is what
 * applicant tracking systems read best. The contact details come from the person's saved resume and never from an AI.
 */
import type { PDFFont, PDFPage } from "pdf-lib";
import type { Contact } from "../agents/facts";
import type { ResumeContent } from "../agents/draft";

const PAGE = { width: 595.28, height: 841.89 }; // A4 in points
const MARGIN = 42;
const WIDTH = PAGE.width - 2 * MARGIN;
const LINE = 1.32;
const BULLET_INDENT = 12;

/** Signs the PDF's built-in fonts lack, in the way resumes usually write them. */
const REPLACED: Record<string, string> = { "₹": "Rs ", "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "≈": "~", "−": "-", "‑": "-", "●": "•", "▪": "•", "\u00a0": " ", "\u200b": "", "\ufb01": "fi", "\ufb02": "fl" };

/** The text has letters this PDF cannot show. The message is for the person. */
export class UnprintableError extends Error {}

/** The same text in letters the built-in fonts have: "Śaha" becomes "Saha", and "₹5" becomes "Rs 5". */
function printable(text: string, canPrint: ReadonlySet<number>): string {
  const missing = new Set<string>();
  const result = [...text.normalize("NFC")].map((letter) => {
    const same = REPLACED[letter] ?? letter;
    if ([...same].every((part) => canPrint.has(part.codePointAt(0)!))) return same;
    const plain = letter.normalize("NFD").replace(/\p{M}/gu, "");
    if (plain && [...plain].every((part) => canPrint.has(part.codePointAt(0)!))) return plain;
    missing.add(letter);
    return "";
  });
  if (missing.size) throw new UnprintableError(`Nana's PDF cannot show these signs yet: ${[...missing].slice(0, 10).join(" ")}. Write those words with English letters on your resume, and let Nana read it again.`);
  return result.join("");
}

interface Style {
  size: number;
  bold?: boolean;
  italic?: boolean;
  color?: "blue" | "text";
  indent?: number;
  /** Points of empty space above. */
  above?: number;
}

export async function resumePdf(content: ResumeContent, contact: Contact): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const [regular, bold, italic] = await Promise.all([StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique].map((name) => pdf.embedFont(name)));
  const canPrint = new Set(regular!.getCharacterSet());
  const colors = { blue: rgb(0.12, 0.22, 0.39), text: rgb(0.07, 0.07, 0.07) };

  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - MARGIN;
  /** Starts a new page when this much does not fit any more. */
  const need = (height: number): void => {
    if (y - height >= MARGIN) return;
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - MARGIN;
  };
  const fontOf = (style: Style): PDFFont => (style.bold ? bold! : style.italic ? italic! : regular!);
  const wrap = (text: string, font: PDFFont, size: number, width: number): string[] => {
    const lines: string[] = [];
    let line = "";
    for (let word of text.split(/\s+/).filter(Boolean)) {
      while (font.widthOfTextAtSize(word, size) > width) {
        // A long web address, for example: as much as fits, then on with the rest.
        let fits = word.length - 1;
        while (fits > 1 && font.widthOfTextAtSize(word.slice(0, fits), size) > width) fits -= 1;
        if (line) lines.push(line);
        lines.push(word.slice(0, fits));
        line = "";
        word = word.slice(fits);
      }
      const longer = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(longer, size) <= width) line = longer;
      else {
        lines.push(line);
        line = word;
      }
    }
    return line ? [...lines, line] : lines;
  };
  const write = (raw: string | null | undefined, style: Style, bullet = false, right?: string | null): void => {
    const text = printable(raw ?? "", canPrint).trim();
    if (!text) return;
    const font = fontOf(style);
    const indent = style.indent ?? 0;
    const side = right ? printable(right, canPrint) : "";
    const sideWidth = side ? regular!.widthOfTextAtSize(side, style.size) + 12 : 0;
    const lines = wrap(text, font, style.size, WIDTH - indent - sideWidth);
    const height = style.size * LINE;
    need((style.above ?? 0) + height * Math.min(lines.length, 2)); // no single first line at the foot of a page
    y -= style.above ?? 0;
    lines.forEach((line, index) => {
      need(height);
      y -= height;
      if (bullet && index === 0) page.drawText("•", { x: MARGIN + indent - BULLET_INDENT + 3, y, size: style.size, font: regular! });
      if (side && index === 0) page.drawText(side, { x: PAGE.width - MARGIN - sideWidth + 12, y, size: style.size, font: regular! });
      page.drawText(line, { x: MARGIN + indent, y, size: style.size, font, color: colors[style.color ?? "text"] });
    });
  };
  const heading = (text: string): void => {
    need(60); // a heading stays with what follows it
    write(text.toUpperCase(), { size: 11, bold: true, color: "blue", above: 9 });
    y -= 3;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE.width - MARGIN, y }, thickness: 1, color: colors.blue });
    y -= 2;
  };
  const list = (lines: readonly string[]): void => lines.forEach((line) => write(line, { size: 10, indent: BULLET_INDENT, above: 1 }, true));

  write(contact.name, { size: 22, bold: true, color: "blue" });
  write(content.headline, { size: 11, bold: true, above: 2 });
  // Said this way because it is the job wanted, not a title the person has had.
  write(content.targetRole && content.targetRole !== content.headline ? `Applying for: ${content.targetRole}` : null, { size: 10, bold: true, above: 1 });
  write([contact.location, contact.phone, contact.email].filter(Boolean).join(" | "), { size: 10, above: 2 });
  write(contact.links.join(" | "), { size: 10 });

  if (content.summary) {
    heading("Professional Summary");
    write(content.summary, { size: 10 });
  }
  const skills = content.skillGroups.filter((group) => group.skills.length);
  if (skills.length || content.learning?.length) {
    heading("Skills");
    for (const group of skills) write(`${group.category ? `${group.category}: ` : ""}${group.skills.join(", ")}`, { size: 10, above: 1 });
    if (content.learning?.length) write(`Currently learning: ${content.learning.join(", ")}`, { size: 10, above: 1 });
  }
  for (const [kind, title] of [["job", "Professional Experience"], ["project", "Projects"]] as const) {
    const entries = content.entries.filter((entry) => entry.kind === kind);
    if (entries.length) heading(title);
    for (const entry of entries) {
      need(50);
      write(kind === "project" && entry.organization ? `${entry.title}, ${entry.organization}` : entry.title, { size: 10, bold: true, above: 4 }, false, entry.dates);
      if (kind === "job") write([entry.organization, entry.location].filter(Boolean).join(", "), { size: 10 });
      for (const group of entry.groups) {
        write(group.name, { size: 10, bold: true, above: 3 });
        write(group.subtitle, { size: 10, italic: true });
        list(group.bullets.map((bullet) => bullet.text));
      }
    }
  }
  if (content.additional.length) {
    heading("Additional Experience");
    list(content.additional);
  }
  if (content.education.length) {
    heading("Education");
    for (const item of content.education) {
      write(item.degree, { size: 10, bold: true, above: 2 }, false, item.dates);
      write([item.institution, item.location].filter(Boolean).join(", "), { size: 10 });
    }
  }
  if (content.certifications.length) {
    heading("Certifications");
    list(content.certifications);
  }

  pdf.setTitle(`${contact.name} resume`);
  pdf.setAuthor(contact.name);
  return pdf.save();
}

/** "Asha-Rao-Globex-Salesforce-Developer.pdf" */
export function pdfName(contact: Contact, company: string, title: string): string {
  const slug = `${contact.name} ${company} ${title}`.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 90);
  return `${slug || "resume"}.pdf`;
}
