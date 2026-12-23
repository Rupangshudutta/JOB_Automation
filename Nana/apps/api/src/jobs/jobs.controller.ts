import { createReadStream } from "node:fs";
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, StreamableFile } from "@nestjs/common";
import { ZodPipe } from "../common/zod.pipe.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import {
  type DecisionBody,
  decisionBodySchema,
  jobIdSchema,
  type ListJobsQuery,
  listJobsQuerySchema,
} from "./jobs.schemas.js";
import { JobsService } from "./jobs.service.js";

/** HTTP only: validate input, call the service, return its result. The rules live in JobsService. */
@Controller("jobs")
export class JobsController {
  constructor(
    private readonly jobs: JobsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** GET /api/jobs?view=review&minScore=40&limit=50&postedWithinHours=1 */
  @Get()
  async list(@Query(new ZodPipe(listJobsQuerySchema)) query: ListJobsQuery) {
    const { total, jobs } = await this.jobs.list(query);
    return { view: query.view, count: jobs.length, total, jobs };
  }

  /** GET /api/jobs/:id with the description, every score and the decision history. */
  @Get(":id")
  get(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.jobs.get(id);
  }

  /** POST /api/jobs/:id/decision  {"decision": "approve" | "reject", "notes": "optional"} */
  @Post(":id/decision")
  @HttpCode(200)
  decide(@Param("id", new ZodPipe(jobIdSchema)) id: string, @Body(new ZodPipe(decisionBodySchema)) body: DecisionBody) {
    return this.jobs.decide(id, body);
  }

  /** POST /api/jobs/:id/resume/approve: use the latest tailored draft to apply. */
  @Post(":id/resume/approve")
  @HttpCode(200)
  approveResume(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.jobs.approveResume(id);
  }

  /** POST /api/jobs/:id/resume/regenerate: ask the worker for a new draft. */
  @Post(":id/resume/regenerate")
  @HttpCode(200)
  regenerateResume(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.jobs.regenerateResume(id);
  }

  /** GET /api/jobs/:id/resume/pdf: the tailored resume, shown in the browser. */
  @Get(":id/resume/pdf")
  async resumePdf(@Param("id", new ZodPipe(jobIdSchema)) id: string): Promise<StreamableFile> {
    const file = await this.jobs.resumePdf(id, this.config.outputDir);
    return new StreamableFile(createReadStream(file.path), {
      type: "application/pdf",
      disposition: `inline; filename="${file.filename.replace(/"/g, "")}"`,
    });
  }
}
