/**
 * Asks Hunter.io for a hiring contact at a company, with the person's own key.
 *
 * The request passes through our server because Hunter does not say that it answers browsers. The key is used for
 * this one request: it is not stored, logged or put into an error. Hunter gets the company's name and nothing about
 * the person. Only addresses it saw published on a web page count, never ones it worked out from a pattern.
 */
import { z } from "zod";
import { isOwnDomain, takesApplications, type Contact } from "../../agents/contact";

const ADDRESS = "https://api.hunter.io/v2/domain-search";
const TIMEOUT_MS = 15_000;
const HIRING = /recruit|talent|hiring|human resources|\bhr\b|people (?:operations|partner|team)|staffing/i;

export const FindContactSchema = z.object({
  company: z.string().trim().min(1).max(200),
  key: z.string().trim().regex(/^[\w-]{10,200}$/),
});

const text = z.string().trim().nullish().transform((value) => value ?? "");
const AnswerSchema = z.object({
  data: z.object({
    emails: z.array(
      z.object({
        value: text,
        first_name: text,
        last_name: text,
        position: text,
        confidence: z.number().nullish().transform((value) => value ?? 0),
        provenance: text,
        verification: z.object({ status: text }).nullish(),
        sources: z.array(z.object({ uri: text })).nullish(),
      }),
    ),
  }),
});

/** Why Hunter could not help, in words the person can act on. */
export class HunterError extends Error {}

export async function findAtHunter({ company, key }: z.infer<typeof FindContactSchema>, ask: typeof fetch): Promise<Contact | null> {
  const query = new URLSearchParams({ company, department: "hr", limit: "10" });
  let response: Response;
  try {
    // The key goes in a header, so that it never lands in a log of addresses.
    response = await ask(`${ADDRESS}?${query}`, { headers: { "X-API-KEY": key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new HunterError("Hunter.io did not answer. Please try again later.");
  }
  if (response.status === 401) throw new HunterError("Hunter.io refused the key. Check it on your Hunter.io page.");
  if (response.status === 402 || response.status === 429) throw new HunterError("Your Hunter.io account has no searches left for now.");
  if (!response.ok) throw new HunterError(`Hunter.io could not answer (error ${response.status}).`);
  const answer = AnswerSchema.safeParse(await response.json().catch(() => null));
  if (!answer.success) throw new HunterError("Hunter.io sent an answer that Nana could not read.");

  const usable = answer.data.data.emails.flatMap((item) => {
    const email = item.value.toLowerCase();
    if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || !takesApplications(email)) return [];
    if (item.provenance === "inferred" || item.verification?.status === "invalid") return [];
    const page = item.sources?.find((source) => source.uri)?.uri;
    const evidence = ["Hunter.io", item.position, page && `published at ${page}`].filter(Boolean).join(", ").slice(0, 500);
    const contact: Contact = { email, name: [item.first_name, item.last_name].filter(Boolean).join(" ") || null, evidence, ownDomain: isOwnDomain(email, company) };
    return [{ contact, rank: [Number(contact.ownDomain), Number(HIRING.test(item.position)), item.confidence] as const }];
  });
  usable.sort((a, b) => b.rank[0] - a.rank[0] || b.rank[1] - a.rank[1] || b.rank[2] - a.rank[2]);
  return usable[0]?.contact ?? null;
}
