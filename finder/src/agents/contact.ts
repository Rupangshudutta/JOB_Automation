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

const anyOf = (...patterns: string[]): RegExp => new RegExp(patterns.join("|"), "i");

const HIDDEN_SIGNS: readonly [RegExp, string][] = [
  [/\s*[[({]\s*at\s*[\])}]\s*/gi, "@"],
  [/\s*[[({]\s*dot\s*[\])}]\s*/gi, "."],
];
const ADDRESS = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SENTENCE_END = /[.!?](?=\s|$)|\n/g;
/** What a person sends to apply. In India, "profile" is a usual word for a resume. */
const PAPERS = String.raw`(?:resumes?|cvs?|curriculum vitae|bio-?data|profiles?|portfolios?|cover letters?|applications?)`;
/** "Share your updated profile", "Resumes can be mailed", "CV to". */
const SEND_PAPERS = [
  String.raw`\b(?:send|share|mail|e-?mail|forward|drop|submit)\b.{0,60}\b${PAPERS}\b`,
  String.raw`\b${PAPERS}\b.{0,40}\b(?:sent|shared|e?-?mailed|forwarded|submitted)\b`,
  String.raw`\b${PAPERS} (?:to|at|on)\b`,
];
const APPLY_WORDS = anyOf(
  ...SEND_PAPERS,
  String.raw`\b(?:resumes?|cvs?|apply|application|send|hr|recruit\w*|hiring|careers?|talent|portfolio|bio-?data|ctc|notice period)\b`,
  String.raw`\binterested (?:candidates?|applicants?|professionals?|profiles?)\b`,
  String.raw`\bif (?:you(?:'re| are) )?interested\b(?=,| please| kindly| in (?:this|the) (?:role|position|job|opportunity|opening))`,
);
/** The sentence says to apply at this very address. */
const APPLY_HERE = anyOf(...SEND_PAPERS, String.raw`\bto apply\b`, String.raw`\bapply (?:at|to|via|by|through|on|with)\b`);
/** "Fraud Analyst" and "Support Engineer" are jobs, not a fraud warning or a help desk. */
const NOT_A_JOB = String.raw`(?! (?:engineer|executive|analyst|associate|specialist|manager|developer|officer|lead|intern|consultant|representative|technician|advisor|agent|trainee|staff|role|position|job|opening|profile)s?\b)`;
/** Addresses for special needs, privacy, fraud warnings or examples are not for applications. */
const OTHER_PURPOSE = anyOf(
  String.raw`\b(?:privacy|accommodations?|adjustments?|disabilit\w*|fraud\w*|scam\w*|phishing|unsubscribe|delet\w+)\b${NOT_A_JOB}`,
  String.raw`\b(?:for|need|require|any|additional|extra|request) support\b${NOT_A_JOB}`,
  String.raw`\bsupport (?:during|with|throughout|in) (?:the|your|our|any)\b`,
  String.raw`\bmedical (?:reason|condition|need|leave|assistance|exemption)s?\b`,
  String.raw`\b(?:e\.?g|example|never ask)\b`,
);
const NO_REPLY = new Set(["noreply", "no-reply", "donotreply", "do-not-reply", "notifications", "mailer-daemon"]);
/** Mailboxes for other things. */
const NOT_HIRING = /^(?:privacy|dpo|gdpr|legal|compliance|security|abuse|fraud|accommodations?|reasonableaccommodations?|accessibility|support|help|press|media|billing|sales|info)\b/i;
/** Of those, the ones that small firms also use for applications. They count only when the posting says to apply there. */
const GENERAL = /^(?:support|help|sales|info)\b/i;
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

/** Nothing but the address and a label, such as "Email ID:". */
const isBare = (sentence: string): boolean => !/[a-z]{2}/i.test(sentence.replace(ADDRESS, " ").replace(/\b(?:e-?mail|mail|id|to|at)\b/gi, " "));

/** The sentence an address stands in. When the address has a line to itself, the sentence above says what it is for. */
function sentenceAround(text: string, start: number, end: number): string {
  const ends = [...text.matchAll(SENTENCE_END)];
  const right = ends.find((match) => match.index >= end)?.index;
  const starts = [0, ...ends.map((match) => match.index + match[0].length).filter((place) => place <= start)].reverse();
  const around = starts.slice(0, 4).map((place) => text.slice(place, right).trim());
  return around.find((sentence) => !isBare(sentence)) ?? around[0]!;
}

/** Without addresses, accents and line ends, so that "résumé" is found and a sentence may run over two lines. */
const plain = (text: string): string => text.replace(ADDRESS, " ").normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ");

/** The addresses that the posting gives for applications, those at the company's own domain first. */
export function contactsInPosting(description: string, company: string): Contact[] {
  const text = HIDDEN_SIGNS.reduce((all, [pattern, sign]) => all.replace(pattern, sign), description);
  const found = new Map<string, Contact>();
  for (const match of text.matchAll(ADDRESS)) {
    const email = match[0].toLowerCase();
    if (found.has(email)) continue;
    const sentence = sentenceAround(text, match.index, match.index + email.length);
    // Words count without the addresses in them: "careers@x.com" is not the word "careers".
    const before = plain(sentence.slice(0, Math.max(sentence.toLowerCase().indexOf(email), 0)));
    const all = plain(sentence);
    if (OTHER_PURPOSE.test(before) || !APPLY_WORDS.test(all)) continue;
    if (!takesApplications(email) && !(GENERAL.test(email) && APPLY_HERE.test(all))) continue;
    found.set(email, { email, name: null, evidence: sentence.replace(/\s+/g, " ").slice(0, MAX_EVIDENCE), ownDomain: isOwnDomain(email, company) });
  }
  return [...found.values()].sort((a, b) => Number(b.ownDomain) - Number(a.ownDomain) || Number(takesApplications(b.email)) - Number(takesApplications(a.email)));
}
