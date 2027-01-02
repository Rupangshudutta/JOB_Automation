/**
 * Turns config/sources.json into ingest "units". A unit is the smallest piece of
 * ingest work: one feed, one search, or one company board. Ingest runs one unit
 * per cron tick, so each run stays within the Workers Free plan (10 ms CPU, 50
 * subrequests) and one failing source never blocks the others.
 */
import config from "../../config/sources.json";
import { fetchBoard, type AtsType } from "../sources/ats";
import { fetchAdzuna, fetchArbeitnow, fetchHimalayas, fetchJobicy, fetchRemoteOk } from "../sources/boards";
import type { FetchLike } from "../sources/http";
import type { ParseResult } from "../sources/types";
import type { Env } from "./env";

export interface Unit {
  id: string;
  /** For people: "Checked Himalayas". */
  name: string;
  everyMinutes: number;
  /** Nana's Refresh may ask earlier than the schedule, but never sooner than this after the last time. */
  leastMinutes: number;
  /** True when one read gives every open job, as a company's own board does. Then a job that is missing is closed. A feed only gives its newest jobs. */
  listsAll?: boolean;
  /** False when the unit cannot run with this deployment's secrets (for example, no Adzuna key). */
  ready(env: Env): boolean;
  /** Returns null when the unit cannot run (for example, a missing API key). */
  run(fetcher: FetchLike, env: Env): Promise<ParseResult | null>;
}

export interface SourcesConfig {
  remoteok: { enabled: boolean; everyMinutes: number };
  himalayas: {
    enabled: boolean;
    feed: { everyMinutes: number; pages: number };
    searches: { query: string; country?: string; everyMinutes: number; pages: number }[];
  };
  adzuna: { enabled: boolean; everyMinutes: number; maxDaysOld: number; perPage: number; countries: string[]; queries: string[] };
  arbeitnow: { enabled: boolean; everyMinutes: number; keep: number };
  jobicy: { enabled: boolean; everyMinutes: number; searches: { count: number; tag?: string }[] };
  companies: { type: AtsType; slug: string; name: string; everyMinutes: number }[];
  expireAfterDays: number;
}

export const SOURCES: SourcesConfig = config as SourcesConfig;

const always = (): boolean => true;
const HOUR = 60;

export function buildUnits(cfg: SourcesConfig = SOURCES): Unit[] {
  const units: Unit[] = [];
  if (cfg.remoteok.enabled) {
    units.push({ id: "remoteok", name: "Remote OK", everyMinutes: cfg.remoteok.everyMinutes, leastMinutes: HOUR, ready: always, run: (fetcher) => fetchRemoteOk(fetcher) });
  }
  if (cfg.himalayas.enabled) {
    units.push({
      id: "himalayas:feed",
      name: "Himalayas",
      everyMinutes: cfg.himalayas.feed.everyMinutes,
      leastMinutes: HOUR,
      ready: always,
      run: (fetcher, env) => fetchHimalayas(fetcher, { pages: cfg.himalayas.feed.pages, apiKey: env.HIMALAYAS_API_KEY }),
    });
    for (const search of cfg.himalayas.searches) {
      units.push({
        id: `himalayas:search:${search.query}:${search.country ?? "any"}`,
        name: `Himalayas ("${search.query}")`,
        everyMinutes: search.everyMinutes,
        leastMinutes: HOUR,
        ready: always,
        run: (fetcher, env) =>
          fetchHimalayas(fetcher, { query: search.query, country: search.country, pages: search.pages, apiKey: env.HIMALAYAS_API_KEY }),
      });
    }
  }
  if (cfg.adzuna.enabled) {
    for (const country of cfg.adzuna.countries) {
      for (const query of cfg.adzuna.queries) {
        units.push({
          id: `adzuna:${country}:${query}`,
          name: "Adzuna",
          everyMinutes: cfg.adzuna.everyMinutes,
          leastMinutes: cfg.adzuna.everyMinutes,
          ready: (env) => Boolean(env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY),
          run: async (fetcher, env) => {
            if (!env.ADZUNA_APP_ID || !env.ADZUNA_APP_KEY) return null;
            return fetchAdzuna(fetcher, {
              country,
              query,
              appId: env.ADZUNA_APP_ID,
              appKey: env.ADZUNA_APP_KEY,
              maxDaysOld: cfg.adzuna.maxDaysOld,
              perPage: cfg.adzuna.perPage,
            });
          },
        });
      }
    }
  }
  if (cfg.arbeitnow.enabled) {
    units.push({ id: "arbeitnow", name: "Arbeitnow", everyMinutes: cfg.arbeitnow.everyMinutes, leastMinutes: HOUR, ready: always, run: (fetcher) => fetchArbeitnow(fetcher, cfg.arbeitnow.keep) });
  }
  if (cfg.jobicy.enabled) {
    for (const search of cfg.jobicy.searches) {
      // Jobicy allows one question an hour in all, and it has several searches: they keep to the schedule.
      units.push({ id: `jobicy:${search.tag ?? "newest"}`, name: "Jobicy", everyMinutes: cfg.jobicy.everyMinutes, leastMinutes: cfg.jobicy.everyMinutes, ready: always, run: (fetcher) => fetchJobicy(fetcher, search) });
    }
  }
  for (const company of cfg.companies) {
    units.push({
      id: `ats:${company.type}:${company.slug}`,
      name: company.name,
      everyMinutes: company.everyMinutes,
      leastMinutes: HOUR,
      listsAll: true,
      ready: always,
      run: (fetcher) => fetchBoard(fetcher, company.type, company.slug, company.name),
    });
  }
  return units;
}
