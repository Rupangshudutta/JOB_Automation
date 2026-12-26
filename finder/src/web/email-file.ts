/** An email as a file (RFC 5322) with the resume attached: for Gmail's drafts, and to open in any other mail app. */
import { textToBase64, toBase64 } from "./base64";

export interface Mail {
  to: string;
  subject: string;
  body: string;
  file: { name: string; bytes: Uint8Array };
}

/** One header line can never become two: line breaks are taken out of everything that goes into one. */
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();
/** RFC 2047, in short pieces: an encoded word may be 75 characters long at most. */
function encodedWords(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const pieces = [""];
  for (const character of text) {
    if (new TextEncoder().encode(pieces.at(-1)! + character).length > 42) pieces.push("");
    pieces[pieces.length - 1] += character;
  }
  return pieces.map((piece) => `=?UTF-8?B?${textToBase64(piece)}?=`).join("\r\n ");
}
const inLines = (base64: string): string => base64.replace(/.{76}/g, "$&\r\n");

/**
 * `unsent` asks a mail app to open the file as a message that can still be changed and sent. Outlook does; others may
 * only show it. There is no Message-ID on purpose: with one, new Outlook sends the file only once.
 */
export function emailFile({ to, subject, body, file }: Mail, { unsent = false } = {}): string {
  const boundary = `nana-${crypto.randomUUID()}`;
  const name = oneLine(file.name).replace(/[^\w. -]/g, "_");
  return [
    ...(unsent ? ["X-Unsent: 1"] : []),
    `To: ${oneLine(to)}`,
    `Subject: ${encodedWords(oneLine(subject))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    inLines(textToBase64(body.replace(/\r?\n/g, "\r\n"))),
    `--${boundary}`,
    `Content-Type: application/pdf; name="${name}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${name}"`,
    "",
    inLines(toBase64(file.bytes)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}
