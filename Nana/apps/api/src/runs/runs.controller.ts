import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Body, Controller, Get, HttpCode, Inject, Param, Post, StreamableFile } from "@nestjs/common";
import { type AnswersBody, answersBodySchema } from "../apply/apply.schemas.js";
import { ApplyService } from "../apply/apply.service.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { jobIdSchema } from "../jobs/jobs.schemas.js";
import { JobsService } from "../jobs/jobs.service.js";
import { emailFile } from "../outreach/eml.js";
import { OutreachService } from "../outreach/outreach.service.js";
import {
  type EmailEditBody,
  emailEditSchema,
  positionSchema,
  type SkillAnswersBody,
  skillAnswersSchema,
  type StartRunBody,
  startRunSchema,
} from "./runs.schemas.js";
import { RunsService } from "./runs.service.js";

/** The only routes a website may call, and only the sites in NANA_SITE_ORIGINS (see site-access.ts). */
@Controller("runs")
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly apply: ApplyService,
    private readonly jobs: JobsService,
    private readonly outreach: OutreachService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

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

  /** GET /api/runs/latest: the newest run, or {run: null}. */
  @Get("latest")
  latest() {
    return this.runs.latest();
  }

  /** GET /api/runs/applications: every application the runs have made so far, with where it stands. */
  @Get("applications")
  applications() {
    return this.runs.applications();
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

  /** POST .../skills  {"answers": [{"skill", "has", "detail"}], "limits", "llm", "hunterKey"} */
  @Post(":id/jobs/:position/skills")
  @HttpCode(200)
  skills(@RunId() id: string, @Position() position: number, @Body(new ZodPipe(skillAnswersSchema)) body: SkillAnswersBody) {
    return this.runs.answerSkills(id, position, body);
  }

  /** POST .../answers: the form's questions. Same body as POST /api/jobs/:id/answers. The form is then filled again. */
  @Post(":id/jobs/:position/answers")
  @HttpCode(200)
  async answers(@RunId() id: string, @Position() position: number, @Body(new ZodPipe(answersBodySchema)) body: AnswersBody) {
    await this.apply.answer((await this.runs.application(id, position)).jobId, body);
    return this.runs.get(id);
  }

  /** POST .../submitted: you pressed Submit in Nana's window, or applied yourself. */
  @Post(":id/jobs/:position/submitted")
  @HttpCode(200)
  async submitted(@RunId() id: string, @Position() position: number) {
    await this.apply.submitted((await this.runs.application(id, position)).jobId);
    return this.runs.get(id);
  }

  @Get(":id/jobs/:position/resume")
  async resume(@RunId() id: string, @Position() position: number): Promise<StreamableFile> {
    const file = await this.jobs.resumePdf((await this.runs.application(id, position)).jobId, this.config.outputDir);
    return new StreamableFile(createReadStream(file.path), { type: "application/pdf", disposition: attachment(file.filename) });
  }

  /** POST .../email  {"to", "subject", "body"}: your changes to the draft. */
  @Post(":id/jobs/:position/email")
  @HttpCode(200)
  async email(@RunId() id: string, @Position() position: number, @Body(new ZodPipe(emailEditSchema)) body: EmailEditBody) {
    await this.outreach.edit((await this.runs.application(id, position)).jobId, body);
    return this.runs.get(id);
  }

  /** GET .../email/file: the draft as an .eml file with the resume attached, to open and send in your own mail app. */
  @Get(":id/jobs/:position/email/file")
  async emailFile(@RunId() id: string, @Position() position: number): Promise<StreamableFile> {
    const mail = await this.outreach.forJob((await this.runs.application(id, position)).jobId);
    const files = await Promise.all(
      mail.jobIds.map(async (jobId) => {
        const file = await this.jobs.resumePdf(jobId, this.config.outputDir);
        return { filename: file.filename, content: await readFile(file.path) };
      }),
    );
    return new StreamableFile(Buffer.from(emailFile({ ...mail, files }), "utf8"), { type: "message/rfc822", disposition: attachment("application-email.eml") });
  }

  /** POST .../email/sent: you sent it yourself. Nana never sends email. */
  @Post(":id/jobs/:position/email/sent")
  @HttpCode(200)
  async emailSent(@RunId() id: string, @Position() position: number) {
    await this.outreach.markSent((await this.outreach.forJob((await this.runs.application(id, position)).jobId)).id);
    return this.runs.get(id);
  }
}

function RunId() {
  return Param("id", new ZodPipe(jobIdSchema));
}
function Position() {
  return Param("position", new ZodPipe(positionSchema));
}
const attachment = (filename: string): string => `attachment; filename="${filename.replace(/[^\w. -]/g, "_")}"`;
