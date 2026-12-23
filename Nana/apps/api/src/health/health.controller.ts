import { Controller, Get, Inject, ServiceUnavailableException } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { DbService } from "../db/db.service.js";

type QueueCounts = Record<"queued" | "running" | "done" | "dead", number>;

/** GET /api/health: is the database there and migrated, how full is the queue, how did each source do last time. */
@Controller("health")
export class HealthController {
  constructor(
    private readonly db: DbService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  async check() {
    let migrated = false;
    try {
      const rows = await this.db.query<{ ready: boolean }>(
        "SELECT to_regclass('public.schema_migrations') IS NOT NULL AS ready",
      );
      migrated = rows[0]?.ready === true;
    } catch (error) {
      throw new ServiceUnavailableException({
        ok: false,
        database: "down",
        error: (error as Error).message,
        hint: "Is PostgreSQL running? See infra/docker-compose.yml.",
      });
    }
    if (!migrated) {
      throw new ServiceUnavailableException({ ok: false, database: "up", hint: "Run `npm run migrate` in apps/api." });
    }

    const [migrations, queueRows, deadTasks, sources] = await Promise.all([
      this.db.query(`SELECT name, applied_at AS "appliedAt" FROM schema_migrations ORDER BY name`),
      this.db.query<{ status: keyof QueueCounts; n: number }>("SELECT status, count(*)::int AS n FROM tasks GROUP BY status"),
      this.db.query(
        `SELECT type, payload, attempts, last_error AS "lastError", finished_at AS "finishedAt"
         FROM tasks WHERE status = 'dead' ORDER BY finished_at DESC NULLS LAST LIMIT 5`,
      ),
      this.db.query(
        `SELECT source, last_status AS status, last_run_at AS "lastRunAt", last_item_count AS items, last_error AS detail
         FROM source_state ORDER BY source`,
      ),
    ]);
    const queue: QueueCounts = { queued: 0, running: 0, done: 0, dead: 0 };
    for (const row of queueRows) queue[row.status] = row.n;

    return {
      ok: true,
      database: "up",
      migrations,
      queue,
      deadTasks,
      sources,
      scheduler: { enabled: this.config.schedulerEnabled },
      llm: { enabled: this.config.llmEnabled },
    };
  }
}
