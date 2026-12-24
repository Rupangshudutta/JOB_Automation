/**
 * The Worker's polite HTTP client, the TypeScript twin of Nana's PoliteClient:
 * an honest User-Agent, a timeout, and status codes turned into error kinds so a
 * blocked source is never mistaken for "no new jobs today".
 */
import { SourceError } from "./types";

export const USER_AGENT = "JobFinder/0.1 (resume-based job finder; +https://github.com/Rupangshudutta/JOB_Automation)";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function getJson(fetcher: FetchLike, url: string, headers: Record<string, string> = {}, timeoutMs = 20_000): Promise<unknown> {
  const host = safeHost(url);
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new SourceError(`${host}: ${(error as Error).name}: ${(error as Error).message}`);
  }
  if (response.status === 403 || response.status === 429) {
    throw new SourceError(`${host} answered ${response.status}`, "blocked");
  }
  if (response.status === 404 || response.status === 410) {
    throw new SourceError(`${host} answered ${response.status}`, "gone");
  }
  if (!response.ok) throw new SourceError(`${host} answered ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new SourceError(`${host} did not return valid JSON`);
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
