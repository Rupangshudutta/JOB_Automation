import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { DiscoveryService } from "./discovery.service.js";

const TICK_MS = 60_000;

/**
 * Every minute, queue each discovery source whose window has come round.
 * After a restart or laptop sleep it runs at once, so missed windows are caught up once, not N times.
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(SchedulerService.name);
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;

  constructor(
    private readonly discovery: DiscoveryService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.schedulerEnabled) {
      this.log.log("Scheduler is off (NANA_SCHEDULER_ENABLED=false). Use POST /api/discovery/run to find jobs.");
      return;
    }
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Never throws: a failed tick is logged and the next minute tries again. */
  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return; // a slow tick (database busy) must not overlap the next one
    this.ticking = true;
    try {
      const added = await this.discovery.enqueueDue(now);
      if (added > 0) this.log.log(`Queued ${added} discovery task(s)`);
    } catch (error) {
      this.log.error(`Scheduler tick failed, will try again in a minute: ${(error as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }
}
