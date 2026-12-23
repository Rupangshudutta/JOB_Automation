import { Logger } from "@nestjs/common";
import { createApp } from "./app.js";
import { type AppConfig, loadConfig } from "./config.js";

let config: AppConfig;
try {
  config = loadConfig(process.env);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const app = await createApp(config);
await app.listen(config.port, config.host);
new Logger("Nana").log(
  `API on http://${config.host}:${config.port}/api (scheduler ${config.schedulerEnabled ? "on" : "off"})`,
);
