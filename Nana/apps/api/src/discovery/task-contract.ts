import { readFileSync } from "node:fs";
import { z } from "zod";

const contractSchema = z.object({
  version: z.number().int(),
  taskTypes: z.record(
    z.string(),
    z.object({
      description: z.string(),
      payload: z.record(z.string(), z.string()),
      everyMinutes: z.number().int().positive().optional(),
    }),
  ),
});

export interface ScheduledType {
  type: string;
  everyMinutes: number;
}

/**
 * contracts/task-types.json, read once at startup. The Python worker reads the same file and
 * refuses to start if its handlers do not match it, so both sides agree on every task type.
 */
export class TaskContract {
  private constructor(private readonly data: z.infer<typeof contractSchema>) {}

  static load(path: string): TaskContract {
    const parsed = contractSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed.success) throw new Error(`${path} is not a valid task contract: ${parsed.error.message}`);
    return new TaskContract(parsed.data);
  }

  has(type: string): boolean {
    return Object.hasOwn(this.data.taskTypes, type);
  }

  /** Task types with a schedule, e.g. discover.remoteok every 60 minutes. */
  scheduled(): ScheduledType[] {
    return Object.entries(this.data.taskTypes).flatMap(([type, spec]) =>
      spec.everyMinutes ? [{ type, everyMinutes: spec.everyMinutes }] : [],
    );
  }

  discoveryTypes(): string[] {
    return Object.keys(this.data.taskTypes).filter((type) => type.startsWith("discover."));
  }
}
