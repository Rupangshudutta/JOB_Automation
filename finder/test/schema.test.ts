/**
 * The Worker creates its own tables on a brand-new D1 database, which is what a
 * deploy from GitHub gives it (no migration step runs there).
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { Env } from "../src/worker/env";
import { handleApi } from "../src/worker/index";
import { ensureSchema, MIGRATIONS, SCHEMA_SQL, splitStatements } from "../src/worker/schema";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;

beforeAll(async () => {
  mkdirSync(`${ROOT}dist/web`, { recursive: true });
  proxy = await getPlatformProxy<Env>({ configPath: `${ROOT}wrangler.jsonc`, persist: false });
  env = { ...proxy.env, SEARCH_LIMITER: undefined } as Env;
});

afterAll(async () => {
  await proxy?.dispose();
});

describe("schema", () => {
  it("is the same SQL as the migration files, all of them, in order", () => {
    expect(MIGRATIONS.map(({ file }) => file)).toEqual(readdirSync(`${ROOT}migrations`).sort());
    for (const { file, sql } of MIGRATIONS) expect(sql).toBe(readFileSync(`${ROOT}migrations/${file}`, "utf8"));
  });

  it("splits into whole statements, triggers included", () => {
    const statements = splitStatements(SCHEMA_SQL);
    expect(statements).toHaveLength(9);
    expect(statements.filter((s) => s.startsWith("CREATE TRIGGER"))).toHaveLength(3);
    expect(statements.every((s) => s.endsWith(";"))).toBe(true);
  });

  it("lets the first API call on an empty database succeed", async () => {
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'jobs'").first<{ n: number }>();
    expect(before?.n).toBe(0);
    const response = await handleApi(new Request("https://finder.test/api/health"), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, jobs: 0 });
  });

  it("adds the newer tables to a database that already has the first ones", async () => {
    await env.DB.batch([env.DB.prepare("DROP TABLE sessions"), env.DB.prepare("DROP TABLE users")]);
    // A new Env object stands for the first request after a deploy.
    await handleApi(new Request("https://finder.test/api/health"), { ...env, DB: Object.create(env.DB, {
      prepare: { value: (sql: string) => env.DB.prepare(sql) }, batch: { value: (list: D1PreparedStatement[]) => env.DB.batch(list) },
    }) as D1Database });
    const tables = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('users', 'sessions')").first<{ n: number }>();
    expect(tables?.n).toBe(2);
  });

  it("is safe to run again, and the migration can still be applied afterwards", async () => {
    await ensureSchema(env.DB);
    for (const { sql } of MIGRATIONS) for (const statement of splitStatements(sql)) await env.DB.prepare(statement).run();
    const tables = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('jobs', 'jobs_fts', 'source_state', 'usage_daily')",
    ).first<{ n: number }>();
    expect(tables?.n).toBe(4);
  });
});
