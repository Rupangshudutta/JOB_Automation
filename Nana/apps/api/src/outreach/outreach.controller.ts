import { Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { ZodPipe } from "../common/zod.pipe.js";
import { jobIdSchema } from "../jobs/jobs.schemas.js";
import { OutreachService } from "./outreach.service.js";

/** HTTP only. Nana never sends email: you send each draft from Gmail or your mail app, then mark it here. */
@Controller("outreach")
export class OutreachController {
  constructor(private readonly outreach: OutreachService) {}

  /** GET /api/outreach: open drafts, recent sent/skipped, and today's count against the daily limit. */
  @Get()
  overview() {
    return this.outreach.overview();
  }

  /** POST /api/outreach/:id/sent */
  @Post(":id/sent")
  @HttpCode(200)
  markSent(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.outreach.markSent(id);
  }

  /** POST /api/outreach/:id/skip */
  @Post(":id/skip")
  @HttpCode(200)
  skip(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.outreach.skip(id);
  }
}
