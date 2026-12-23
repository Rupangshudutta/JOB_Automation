import { BadRequestException, type PipeTransform } from "@nestjs/common";
import type { z } from "zod";

/**
 * Validates a request part (query, body, route param) with a zod schema before the controller sees it.
 * The controller receives typed, cleaned data; bad input becomes a 400 that names each problem.
 */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        message: "Invalid request",
        issues: result.error.issues.map((issue) => ({ path: issue.path.join(".") || "(value)", message: issue.message })),
      });
    }
    return result.data;
  }
}
