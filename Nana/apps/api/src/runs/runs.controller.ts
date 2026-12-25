import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { ZodPipe } from "../common/zod.pipe.js";
import { jobIdSchema } from "../jobs/jobs.schemas.js";
import { type StartRunBody, startRunSchema } from "./runs.schemas.js";
import { RunsService } from "./runs.service.js";

/** The only routes a website may call, and only the sites in NANA_SITE_ORIGINS (see site-access.ts). */
@Controller("runs")
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  /** GET /api/runs/ready: lets the site say "start Nana first" before it searches or spends anything. */
  @Get("ready")
  ready() {
    return { ok: true, app: "nana" };
  }

  /** POST /api/runs: start a Go with AI run. 409 with the run's id when one is already working. */
  @Post()
  @HttpCode(201)
  start(@Body(new ZodPipe(startRunSchema)) body: StartRunBody) {
    return this.runs.start(body);
  }

  @Get(":id")
  get(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.runs.get(id);
  }

  @Post(":id/stop")
  @HttpCode(200)
  stop(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.runs.stop(id);
  }
}
