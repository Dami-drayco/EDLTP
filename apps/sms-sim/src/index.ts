import { loadConfig } from "../../../packages/shared/src/config.js";
import { listen } from "../../../packages/shared/src/service.js";
import { buildSms } from "./app.js";

const config = loadConfig();
await listen(buildSms(config, "development"), config.HOST, config.SMS_SIM_PORT);
