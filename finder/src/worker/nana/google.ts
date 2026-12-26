/**
 * Checks a Google sign-in token: is it really from Google, for this site, still valid, and who is it?
 *
 * The page gets the token from Google's own button. It is signed with a key that only Google has, and Google
 * publishes the matching public keys, so no secret of ours is involved and no password ever reaches us.
 */
const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
/** Clocks differ a little between computers. */
const CLOCK_SLACK_S = 60;
const DEFAULT_KEYS_MS = 60 * 60_000;
/** After an unknown key id we ask Google again, but not more often than this. */
const REFETCH_MS = 60_000;

export interface GoogleAccount {
  sub: string;
  email: string;
  name: string;
}

/** The sign-in cannot be accepted. The message is safe to show. */
export class SignInError extends Error {}

type Fetcher = (url: string) => Promise<Response>;
type PublicKey = JsonWebKey & { kid?: string };

/** Google's public keys, the same for every visitor, kept for as long as Google says. */
let cache: { keys: PublicKey[]; fetchedAt: number; until: number } | null = null;
export const forgetGoogleKeys = (): void => void (cache = null);

async function publicKey(kid: string, fetcher: Fetcher, now: number): Promise<PublicKey> {
  const find = (): PublicKey | undefined => (cache && now < cache.until ? cache.keys.find((key) => key.kid === kid) : undefined);
  const known = find();
  if (known) return known;
  if (!cache || now >= cache.until || now - cache.fetchedAt > REFETCH_MS) {
    const response = await fetcher(KEYS_URL).catch(() => null);
    if (!response?.ok) throw new SignInError("Google could not be reached to check the sign-in. Please try again.");
    const { keys } = (await response.json()) as { keys: PublicKey[] };
    const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("Cache-Control") ?? "")?.[1]);
    cache = { keys, fetchedAt: now, until: now + (maxAge ? maxAge * 1000 : DEFAULT_KEYS_MS) };
  }
  const fresh = find();
  if (!fresh) throw new SignInError("This sign-in was not made by Google.");
  return fresh;
}

const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
const jsonPart = (text: string): Record<string, unknown> => JSON.parse(new TextDecoder().decode(fromBase64Url(text))) as Record<string, unknown>;

export async function verifyGoogleToken(token: string, clientId: string, fetcher: Fetcher, now: number): Promise<GoogleAccount> {
  const [head, body, signature, ...rest] = token.split(".");
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  let signed: Uint8Array<ArrayBuffer>;
  try {
    if (!head || !body || !signature || rest.length) throw new Error("not three parts");
    header = jsonPart(head);
    claims = jsonPart(body);
    signed = fromBase64Url(signature);
  } catch {
    throw new SignInError("The sign-in was not complete. Please try again.");
  }
  // The algorithm is fixed here. A token must never choose how it is checked.
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new SignInError("This sign-in was not made by Google.");

  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const { kty, n, e } = await publicKey(header.kid, fetcher, now);
  const key = await crypto.subtle.importKey("jwk", { kty, n, e } as JsonWebKey, algorithm, false, ["verify"]);
  if (!(await crypto.subtle.verify(algorithm, key, signed, new TextEncoder().encode(`${head}.${body}`)))) throw new SignInError("This sign-in was not made by Google.");

  const seconds = now / 1000;
  if (!ISSUERS.has(String(claims.iss)) || claims.aud !== clientId) throw new SignInError("This sign-in was made for another site.");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SLACK_S < seconds) throw new SignInError("This sign-in is too old. Please sign in again.");
  if (typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string" || claims.email_verified !== true) {
    throw new SignInError("Google did not confirm the email address of this account.");
  }
  return { sub: claims.sub, email: claims.email, name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim().slice(0, 100) : claims.email.split("@")[0]! };
}
