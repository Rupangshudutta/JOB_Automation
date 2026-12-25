import { type DynamicModule, Module } from "@nestjs/common";
import { AnswersController, ApplyController } from "./apply/apply.controller.js";
import { ApplyService } from "./apply/apply.service.js";
import { APP_CONFIG, type AppConfig } from "./config.js";
import { DbService } from "./db/db.service.js";
import { DiscoveryController } from "./discovery/discovery.controller.js";
import { DiscoveryService } from "./discovery/discovery.service.js";
import { SchedulerService } from "./discovery/scheduler.service.js";
import { TaskContract } from "./discovery/task-contract.js";
import { HealthController } from "./health/health.controller.js";
import { JobsController } from "./jobs/jobs.controller.js";
import { JobsService } from "./jobs/jobs.service.js";
import { OutreachController } from "./outreach/outreach.controller.js";
import { OutreachService } from "./outreach/outreach.service.js";
import { RunsController } from "./runs/runs.controller.js";
import { RunsService } from "./runs/runs.service.js";

/**
 * forRoot(config) instead of a static @Module: the config is checked before Nest starts,
 * and tests can build the same app with their own config (another database, scheduler off).
 */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, JobsController, ApplyController, AnswersController, DiscoveryController, OutreachController, RunsController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: TaskContract, useFactory: () => TaskContract.load(config.contractPath) },
        DbService,
        JobsService,
        OutreachService,
        ApplyService,
        DiscoveryService,
        SchedulerService,
        RunsService,
      ],
    };
  }
}
