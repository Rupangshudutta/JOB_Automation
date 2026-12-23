import { Injectable } from "@nestjs/common";
import { DbService } from "../db/db.service.js";
import { manualKey, scheduleKey } from "./schedule.js";
import { TaskContract } from "./task-contract.js";

/** The one task type that runs once per watched company instead of once per source. */
const ATS_TYPE = "discover.ats";

export interface ManualRunResult {
  type: string;
  company?: string;
  queued: boolean;
  reason?: string;
}

interface Board {
  id: string;
  name: string;
}

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly db: DbService,
    private readonly contract: TaskContract,
  ) {}

  /** Called by the scheduler every minute. Returns how many tasks it added. */
  async enqueueDue(now: Date): Promise<number> {
    let added = 0;
    for (const { type, everyMinutes } of this.contract.scheduled()) {
      if (type === ATS_TYPE) {
        for (const board of await this.activeBoards()) {
          if (await this.enqueue(type, scheduleKey(type, everyMinutes, now, board.id), { company_id: board.id })) added += 1;
        }
      } else if (await this.enqueue(type, scheduleKey(type, everyMinutes, now))) {
        added += 1;
      }
    }
    return added;
  }

  /** "Find jobs now" from the API. `types` defaults to every discovery source. */
  async enqueueNow(types: string[], now: Date): Promise<ManualRunResult[]> {
    const results: ManualRunResult[] = [];
    for (const type of types) {
      if (type === ATS_TYPE) {
        for (const board of await this.activeBoards()) {
          const queued = await this.enqueue(type, manualKey(type, now, board.id), { company_id: board.id });
          results.push({ type, company: board.name, queued, ...(queued ? {} : { reason: "already queued" }) });
        }
      } else {
        const queued = await this.enqueue(type, manualKey(type, now));
        results.push({ type, queued, ...(queued ? {} : { reason: "already queued" }) });
      }
    }
    return results;
  }

  discoveryTypes(): string[] {
    return this.contract.discoveryTypes();
  }

  /**
   * Adds the task unless (a) a task with this key exists, or (b) the same task is still waiting or
   * running. (b) matters when the worker is off for a day: without it, each 30-minute window would
   * add another copy, and the worker would later fetch the same feed 48 times in a row.
   */
  private async enqueue(type: string, key: string, payload: Record<string, string> = {}): Promise<boolean> {
    const rows = await this.db.query(
      `INSERT INTO tasks (type, payload, idempotency_key)
       SELECT $1, $2::jsonb, $3
       WHERE NOT EXISTS (
         SELECT 1 FROM tasks WHERE type = $1 AND payload = $2::jsonb AND status IN ('queued', 'running')
       )
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [type, payload, key],
    );
    return rows.length === 1;
  }

  private activeBoards(): Promise<Board[]> {
    return this.db.query<Board>(
      "SELECT id, name FROM companies WHERE active AND ats_type IS NOT NULL AND ats_slug IS NOT NULL ORDER BY name",
    );
  }
}
