import { randomBytes } from "node:crypto";

export interface MailFile {
  filename: string;
  content: Buffer;
}
export interface Mail {
  to: string;
  subject: string;
  body: string;
  files: MailFile[];
}

/** One header line can never become two: line breaks in an address, a subject or a file name are taken out. */
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, " ").trim();
/** RFC 2047, in short pieces: a header word may hold at most 75 characters. */
const encoded = (text: string): string => {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let piece = "";
  for (const character of text) {
    if (Buffer.byteLength(piece + character, "utf8") > 42) {
      words.push(piece);
      piece = "";
    }
    piece += character;
  }
  return [...words, piece].map((word) => `=?UTF-8?B?${Buffer.from(word, "utf8").toString("base64")}?=`).join("\r\n ");
};
const base64Lines = (content: Buffer): string => content.toString("base64").replace(/.{76}/g, "$&\r\n");

/**
 * The draft as an email file with the resume attached. X-Unsent asks the mail app to open it as a message you can
 * still edit and send (Outlook does; others may only show it). There is no Message-ID on purpose: with one, new
 * Outlook sends the file only once.
 */
export function emailFile(mail: Mail): string {
  const boundary = `nana-${randomBytes(12).toString("hex")}`;
  return [
    "X-Unsent: 1",
    `To: ${oneLine(mail.to)}`,
    `Subject: ${encoded(oneLine(mail.subject))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(Buffer.from(mail.body.replace(/\r?\n/g, "\r\n"), "utf8")),
    ...mail.files.flatMap((file) => {
      const name = oneLine(file.filename).replace(/[^\w. -]/g, "_");
      return [
        `--${boundary}`,
        `Content-Type: application/pdf; name="${name}"`,
        "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; filename="${name}"`,
        "",
        base64Lines(file.content),
      ];
    }),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}
