import { loadConfig } from "../../../packages/shared/src/config.js";
import { listen } from "../../../packages/shared/src/service.js";
import { buildApi } from "./app.js";

const config = loadConfig();
await listen(buildApi(config, "development"), config.HOST, config.API_PORT);
