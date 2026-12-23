import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import pg from "pg";
import { APP_CONFIG, type AppConfig } from "../config.js";

/** One connection pool for the whole API, plus a helper that runs a function inside a transaction. */
@Injectable()
export class DbService implements OnApplicationShutdown {
  private readonly log = new Logger(DbService.name);
  private readonly pool: pg.Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5, connectionTimeoutMillis: 5_000 });
    // An idle connection can drop (database restart, laptop sleep). Without a listener,
    // Node treats the pool's 'error' event as unhandled and the whole API exits.
    this.pool.on("error", (error) => this.log.error(`idle database connection failed: ${error.message}`));
  }

  async query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query<T>(sql, params);
    return result.rows;
  }

  /** BEGIN, run `work`, COMMIT; on any error ROLLBACK and rethrow. Every query in `work` must use `client`. */
  async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let broken = false;
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true; // the connection itself failed: throw it away instead of reusing it
      }
      throw error;
    } finally {
      client.release(broken);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
