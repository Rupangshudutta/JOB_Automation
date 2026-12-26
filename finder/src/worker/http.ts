/** Small helpers for JSON requests and answers, shared by the public API and Nana's. */
const MAX_BODY_BYTES = 64 * 1024;
const SECURITY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...SECURITY_HEADERS, ...extra } });
}

export function problem(status: number, message: string, detail?: unknown): Response {
  return json({ error: message, ...(detail === undefined ? {} : { detail }) }, status);
}

/** Reads a JSON body. Throws a RangeError when it is too large, and a SyntaxError when it is not JSON. */
export async function readJson(request: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > maxBytes) throw new RangeError("body too large");
  const text = await request.text();
  if (text.length > maxBytes) throw new RangeError("body too large");
  return JSON.parse(text);
}
