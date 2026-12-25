import "reflect-metadata";
import type { LogLevel } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import type { AppConfig } from "./config.js";
import { siteAccess } from "./runs/site-access.js";

/** Builds the app the same way for `npm start` and for the integration tests. */
export async function createApp(config: AppConfig, logger: LogLevel[] | false = ["log", "warn", "error"]): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(config), { logger });
  app.use("/api/runs", siteAccess(config.siteOrigins));
  app.useBodyParser("json", { limit: "12mb" }); // a run brings the resume PDF and up to 50 job descriptions
  app.setGlobalPrefix("api");
  app.enableShutdownHooks(); // Ctrl+C closes the HTTP server, stops the scheduler and the database pool
  return app;
}
