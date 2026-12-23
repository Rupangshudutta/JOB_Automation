import "reflect-metadata";
import type { INestApplication, LogLevel } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import type { AppConfig } from "./config.js";

/** Builds the app the same way for `npm start` and for the integration tests. */
export async function createApp(config: AppConfig, logger: LogLevel[] | false = ["log", "warn", "error"]): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config), { logger });
  app.setGlobalPrefix("api");
  app.enableShutdownHooks(); // Ctrl+C closes the HTTP server, stops the scheduler and the database pool
  return app;
}
