import { loadConfig } from "../../../packages/shared/src/config.js";
import { listen } from "../../../packages/shared/src/service.js";
import { buildWorker } from "./app.js";

const config = loadConfig();
await listen(
  buildWorker(config, "development"),
  config.HOST,
  config.WORKER_PORT,
);
