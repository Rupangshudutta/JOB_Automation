/**
 * Who to write to about a job. Only an address the posting itself gives, or one that Hunter.io saw published on a
 * web page. Nothing here guesses an address, and no AI ever supplies one.
 */

export interface Contact {
  email: string;
  name: string | null;
  /** Why this address: the sentence of the posting, or where Hunter.io found it. */
  evidence: string;
  /** Whether the address belongs to the company's own domain. Fake postings often use another one. */
  ownDomain: boolean;
}

const HIDDEN_SIGNS: readonly [RegExp, string][] = [
  [/\s*[[({]\s*at\s*[\])}]\s*/gi, "@"],
  [/\s*[[({]\s*dot\s*[\])}]\s*/gi, "."],
];
const ADDRESS = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SENTENCE_END = /[.!?](?=\s|$)|\n/g;
const APPLY_WORDS = /\b(?:resume|cv|apply|application|send|hr|recruit\w*|hiring|careers?|talent|portfolio)\b/i;
/** Addresses for special needs, privacy, fraud warnings or examples are not for applications. */
const OTHER_PURPOSE = /\b(?:privacy|accommodations?|adjustments?|disabilit\w*|medical|fraud\w*|scam\w*|phishing|unsubscribe|support|e\.?g|example|never ask)\b/i;
const NO_REPLY = new Set(["noreply", "no-reply", "donotreply", "do-not-reply", "notifications", "mailer-daemon"]);
/** Mailboxes that never take applications, whatever the sentence around them says. */
const NOT_HIRING = /^(?:privacy|dpo|gdpr|legal|compliance|security|abuse|fraud|accommodations?|reasonableaccommodations?|accessibility|support|help|press|media|billing|sales|info)\b/i;
const FREE_MAIL = new Set(
  "gmail.com googlemail.com outlook.com hotmail.com live.com yahoo.com yahoo.in yahoo.co.in icloud.com proton.me protonmail.com aol.com zoho.com rediffmail.com gmx.com mail.com".split(" "),
);
const COMPANY_NOISE = new Set("inc llc ltd pvt private limited corp corporation company co the technologies technology solutions services international group global labs".split(" "));

const MAX_EVIDENCE = 500;

/** A mailbox that can take an application. */
export function takesApplications(email: string): boolean {
  const mailbox = email.split("@")[0]!;
  return !NO_REPLY.has(mailbox) && !NOT_HIRING.test(mailbox);
}

/** jobs@mitremedia.com belongs to Mitre Media. Free mail never counts: some small firms use it, and so do fakes. */
export function isOwnDomain(email: string, company: string): boolean {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  if (FREE_MAIL.has(domain)) return false;
  const label = domain.split(".").slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
  const names = (company.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => !COMPANY_NOISE.has(word));
  if (!names.length || !label) return false;
  const joined = names.join("");
  return label.includes(joined) || joined.includes(label) || names.some((word) => word.length >= 4 && label.includes(word));
}

function sentenceAround(text: string, start: number, end: number): string {
  const ends = [...text.matchAll(SENTENCE_END)];
  const left = ends.filter((match) => match.index + match[0].length <= start).at(-1);
  const right = ends.find((match) => match.index >= end);
  return text.slice(left ? left.index + left[0].length : 0, right?.index).trim();
}

/** The addresses that the posting gives for applications, those at the company's own domain first. */
export function contactsInPosting(description: string, company: string): Contact[] {
  const text = HIDDEN_SIGNS.reduce((all, [pattern, sign]) => all.replace(pattern, sign), description);
  const found = new Map<string, Contact>();
  for (const match of text.matchAll(ADDRESS)) {
    const email = match[0].toLowerCase();
    if (found.has(email) || !takesApplications(email)) continue;
    const sentence = sentenceAround(text, match.index, match.index + email.length);
    // Words count without the addresses in them: "careers@x.com" is not the word "careers".
    const before = sentence.slice(0, Math.max(sentence.toLowerCase().indexOf(email), 0));
    if (OTHER_PURPOSE.test(before.replace(ADDRESS, " ")) || !APPLY_WORDS.test(sentence.replace(ADDRESS, " "))) continue;
    found.set(email, { email, name: null, evidence: sentence.slice(0, MAX_EVIDENCE), ownDomain: isOwnDomain(email, company) });
  }
  return [...found.values()].sort((a, b) => Number(b.ownDomain) - Number(a.ownDomain));
}
