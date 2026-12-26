/** Bindings and secrets the Worker expects. Secrets are optional: a source without its key is skipped. */
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Workers Rate Limiting binding; absent in some local setups, so code checks before use. */
  SEARCH_LIMITER?: RateLimit;
  /** Which deployed version this is. Absent in tests that build their own Env. */
  CF_VERSION_METADATA?: WorkerVersionMetadata;
  ADZUNA_APP_ID?: string;
  ADZUNA_APP_KEY?: string;
  HIMALAYAS_API_KEY?: string;
  /** Bearer token for POST /api/admin/ingest. Without it the endpoint answers 404. */
  ADMIN_TOKEN?: string;
  /** Cloudflare Turnstile. Without the secret, search runs without a bot check. */
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_SITE_KEY?: string;
  /** Stop ingest for the UTC day after this many D1 rows written. Free plan limit is 100,000. */
  DAILY_WRITE_BUDGET?: string;
  /** "on" opens Nana. Anything else closes it, and Find jobs carries on. */
  NANA?: string;
  /** The Google sign-in client of this site. Public by design: it is in the page's own code. */
  GOOGLE_CLIENT_ID?: string;
  /** "yes" in .dev.vars lets a tester sign in with only a name, and only at localhost. */
  NANA_DEV_SIGN_IN?: string;
  NANA_LIMITER?: RateLimit;
}
