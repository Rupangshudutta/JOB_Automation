/**
 * Resume file -> plain text, entirely in the browser. The file is never uploaded.
 * PDF via pdf.js, DOCX via mammoth, TXT as is. Both libraries are loaded only
 * when needed, so the first page load stays small.
 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export async function extractText(file: File): Promise<string> {
  if (file.size > MAX_FILE_BYTES) throw new Error("That file is over 5 MB. Please use a smaller PDF or DOCX.");
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf") || file.type === "application/pdf") return pdfText(await file.arrayBuffer());
  if (name.endsWith(".docx")) return docxText(await file.arrayBuffer());
  if (name.endsWith(".txt") || file.type.startsWith("text/")) return file.text();
  throw new Error("Please upload a PDF, DOCX or TXT file.");
}

async function pdfText(data: ArrayBuffer): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const pdf = await pdfjs.getDocument({ data }).promise;
  const pages: string[] = [];
  for (let number = 1; number <= Math.min(pdf.numPages, 10); number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items) {
      if ("str" in item) text += item.str + (item.hasEOL ? "\n" : " ");
    }
    pages.push(text);
  }
  const text = pages.join("\n").replace(/[ \t]+\n/g, "\n").trim();
  if (!text) throw new Error("No text found in this PDF. It may be a scanned image; try a DOCX, or paste the text instead.");
  return text;
}

async function docxText(data: ArrayBuffer): Promise<string> {
  const mammoth = await import("mammoth/mammoth.browser.js");
  const result = await mammoth.extractRawText({ arrayBuffer: data });
  return result.value.trim();
}
