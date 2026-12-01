import { loadConfig } from "../../../packages/shared/src/config.js";
import { listen } from "../../../packages/shared/src/service.js";
import { buildGateway } from "./app.js";

const config = loadConfig();
await listen(
  buildGateway(config, "development"),
  config.HOST,
  config.GATEWAY_PORT,
);
