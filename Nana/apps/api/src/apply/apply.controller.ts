import { createReadStream } from "node:fs";
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, StreamableFile } from "@nestjs/common";
import { ZodPipe } from "../common/zod.pipe.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { jobIdSchema } from "../jobs/jobs.schemas.js";
import {
  type AnswerEdit,
  type AnswersBody,
  answerEditSchema,
  answersBodySchema,
  type FillBody,
  fillBodySchema,
} from "./apply.schemas.js";
import { ApplyService } from "./apply.service.js";

/** HTTP only. Nana fills application forms but never clicks Submit: you do, in its browser window. */
@Controller("jobs")
export class ApplyController {
  constructor(
    private readonly apply: ApplyService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** POST /api/jobs/:id/fill  {"applyUrl": "optional employer form address"} */
  @Post(":id/fill")
  @HttpCode(200)
  fill(@Param("id", new ZodPipe(jobIdSchema)) id: string, @Body(new ZodPipe(fillBodySchema)) body: FillBody) {
    return this.apply.fill(id, body);
  }

  /** POST /api/jobs/:id/answers  {"answers": [{"askId", "answer", "remember": "global" | "company" | "no"}]} */
  @Post(":id/answers")
  @HttpCode(200)
  answer(@Param("id", new ZodPipe(jobIdSchema)) id: string, @Body(new ZodPipe(answersBodySchema)) body: AnswersBody) {
    return this.apply.answer(id, body);
  }

  /** POST /api/jobs/:id/submitted: you clicked Submit yourself, or applied on another site. */
  @Post(":id/submitted")
  @HttpCode(200)
  submitted(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.apply.submitted(id);
  }

  /** GET /api/jobs/:id/fill/screenshot: how the form looked after Nana filled it. */
  @Get(":id/fill/screenshot")
  async screenshot(@Param("id", new ZodPipe(jobIdSchema)) id: string): Promise<StreamableFile> {
    const file = await this.apply.screenshot(id, this.config.outputDir);
    return new StreamableFile(createReadStream(file), { type: "image/png" });
  }
}

/** Answer memory: review, correct or forget what Nana reuses on later forms. */
@Controller("answers")
export class AnswersController {
  constructor(private readonly apply: ApplyService) {}

  @Get()
  list() {
    return this.apply.listAnswers();
  }

  @Patch(":id")
  edit(@Param("id", new ZodPipe(jobIdSchema)) id: string, @Body(new ZodPipe(answerEditSchema)) body: AnswerEdit) {
    return this.apply.editAnswer(id, body);
  }

  @Delete(":id")
  remove(@Param("id", new ZodPipe(jobIdSchema)) id: string) {
    return this.apply.deleteAnswer(id);
  }
}
