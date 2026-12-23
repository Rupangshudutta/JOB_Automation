import { BadRequestException, Body, Controller, HttpCode, Post } from "@nestjs/common";
import { z } from "zod";
import { ZodPipe } from "../common/zod.pipe.js";
import { DiscoveryService } from "./discovery.service.js";

const runBodySchema = z.object({ sources: z.array(z.string()).min(1).optional() }).default({});
type RunBody = z.infer<typeof runBodySchema>;

@Controller("discovery")
export class DiscoveryController {
  constructor(private readonly discovery: DiscoveryService) {}

  /** POST /api/discovery/run  {} for every source, or {"sources": ["discover.remoteok"]} */
  @Post("run")
  @HttpCode(202) // accepted: the Python worker does the actual fetching
  async run(@Body(new ZodPipe(runBodySchema)) body: RunBody) {
    const known = this.discovery.discoveryTypes();
    const unknown = (body.sources ?? []).filter((source) => !known.includes(source));
    if (unknown.length) throw new BadRequestException(`Unknown source(s): ${unknown.join(", ")}. Known: ${known.join(", ")}`);

    const results = await this.discovery.enqueueNow(body.sources ?? known, new Date());
    return { results, next: "The worker runs these: cd agents && uv run nana worker" };
  }
}
