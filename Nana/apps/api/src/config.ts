import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** The Nana folder. This file compiles to apps/api/dist/src/config.js, four levels below it. */
export const NANA_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/** Injection token for the config object (an interface has no runtime value Nest could use as a key). */
export const APP_CONFIG = Symbol("APP_CONFIG");

export interface AppConfig {
  databaseUrl: string;
  host: string;
  port: number;
  schedulerEnabled: boolean;
  llmEnabled: boolean;
  contractPath: string;
  /** Where the worker writes generated files (tailored resume PDFs). The API only serves files from here. */
  outputDir: string;
  /** Websites whose pages may start and watch Go with AI runs. */
  siteOrigins: string[];
  /** Resumes given on the site, and the running run's AI settings (with the key). Both git-ignored. */
  siteResumeDir: string;
  runLlmPath: string;
}

/** "true"/"false" (also 1/0, yes/no) to a boolean; anything else is a config error, not a silent false. */
const flag = (fallback: "true" | "false") =>
  z
    .string()
    .default(fallback)
    .transform((value, ctx) => {
      const normalized = value.trim().toLowerCase();
      if (["true", "1", "yes"].includes(normalized)) return true;
      if (["false", "0", "no"].includes(normalized)) return false;
      ctx.addIssue({ code: "custom", message: `must be true or false, got "${value}"` });
      return z.NEVER;
    });

const envSchema = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "must be a postgresql:// URL"),
  // No login on this API yet, so it listens on this machine only.
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NANA_SCHEDULER_ENABLED: flag("true"),
  NANA_LLM_ENABLED: flag("false"),
  NANA_SITE_ORIGINS: z
    .string()
    .default("https://job-finder.rupangshusu.workers.dev,http://127.0.0.1:8787,http://localhost:8787")
    .transform((value, ctx) =>
      value.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
        if (URL.canParse(part) && new URL(part).origin === part.replace(/\/$/, "")) return new URL(part).origin;
        ctx.addIssue({ code: "custom", message: `"${part}" must look like https://example.com, with no path` });
        return part;
      }),
    ),
});

/** Reads and checks the environment once at startup, so a typo fails loudly instead of at 3 a.m. */
export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`).join("\n");
    throw new Error(`Invalid configuration (check Nana/.env):\n${problems}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    host: e.API_HOST,
    port: e.API_PORT,
    schedulerEnabled: e.NANA_SCHEDULER_ENABLED,
    llmEnabled: e.NANA_LLM_ENABLED,
    contractPath: path.join(NANA_ROOT, "contracts", "task-types.json"),
    outputDir: path.join(NANA_ROOT, "output"),
    siteOrigins: e.NANA_SITE_ORIGINS,
    siteResumeDir: path.join(NANA_ROOT, "cv", "site"),
    runLlmPath: path.join(NANA_ROOT, ".run-llm.json"),
  };
}
