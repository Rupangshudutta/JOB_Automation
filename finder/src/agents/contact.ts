/**
 * Who to write to about a job. Only an address the posting itself gives, or one that Hunter.io saw published on a
 * web page. Nothing here guesses an address, and no AI ever supplies one.
 */

export interface Contact {
  email: string;
  name: string | null;
  /** Why this address: the sentence of the posting, or where Hunter.io found it. */
  evidence: string;
  /** Whether the domain is exactly the company's name. Fake postings often use another one, or add a word to the name. */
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
/** Words that a company often leaves out of its domain when they stand at the end of its name. */
const COMPANY_NOISE = new Set(
  "inc llc llp ltd plc gmbh pvt private limited corp corporation company co technologies technology tech software systems infotech solutions services consulting consultancy international india group global labs".split(" "),
);
/** In razorpay.co.in, the name stands before "co.in". */
const SECOND_LEVEL = new Set("co com net org gov ac edu gen firm ind nic res".split(" "));
/** Boards that a company fills itself, and that we read directly. Their names are in config/sources.json. */
const COMPANY_BOARDS = new Set(["greenhouse", "lever", "ashby"]);

const MAX_EVIDENCE = 500;

/** A mailbox that can take an application. */
export function takesApplications(email: string): boolean {
  const mailbox = email.split("@")[0]!;
  return !NO_REPLY.has(mailbox) && !NOT_HIRING.test(mailbox);
}

const domainOf = (email: string): string => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/** The ways a company writes its name as a domain: all its words, or without the last ones, such as "Pvt Ltd". */
function domainNames(company: string): Set<string> {
  const words = company.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length > 1 && words[0] === "the") words.shift();
  const names = new Set<string>();
  while (words.length) {
    names.add(words.join("")).add(words.join("-"));
    // "Abnormal AI" has abnormal.ai.
    if (words.length > 1) names.add(`${words.slice(0, -1).join("")}.${words.at(-1)}`).add(`${words.slice(0, -1).join("-")}.${words.at(-1)}`);
    if (!COMPANY_NOISE.has(words.pop()!)) break;
  }
  return names;
}

/**
 * Whether the domain is the company's name and nothing else: jobs@mitremedia.com for Mitre Media. An added word, as
 * in razorpay-careers.com, makes it false, because anyone can buy such a domain. Free mail never counts.
 */
export function isOwnDomain(email: string, company: string): boolean {
  const domain = domainOf(email);
  if (FREE_MAIL.has(domain)) return false;
  const parts = domain.split(".");
  const ending = parts.length > 2 && parts.at(-1)!.length === 2 && SECOND_LEVEL.has(parts.at(-2)!) ? 2 : 1;
  const name = parts.at(-ending - 1);
  const names = domainNames(company);
  return name !== undefined && (names.has(name) || names.has(`${name}.${parts.slice(-ending).join(".")}`));
}

/**
 * How sure we are that an address is the company's.
 * - "company": the company itself published it, on a job board that it fills and we read directly.
 * - "name": the domain is exactly the company's name. Nothing proves who owns it.
 * - "unknown": anything else. Small firms do this, and so do fake postings.
 */
export function addressOwner(email: string, foundIn: "posting" | "hunter" | "you" | null, job: { company: string; source: string }): "company" | "name" | "unknown" {
  if (foundIn === "posting" && COMPANY_BOARDS.has(job.source) && !FREE_MAIL.has(domainOf(email))) return "company";
  return isOwnDomain(email, job.company) ? "name" : "unknown";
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
