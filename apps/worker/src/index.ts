import { loadConfig } from "../../../packages/shared/src/config.js";
import { createService, listen } from "../../../packages/shared/src/service.js";
import { connect } from "../../../packages/db/src/connections.js";
import { presenceStore } from "../../../packages/db/src/presence.js";

const config = loadConfig();
const db = connect(config, "development");
const app = createService("worker", config, "development", db);
const store = presenceStore(
  db.pool,
  db.redis,
  config.HEARTBEAT_DEGRADED_SECONDS,
);
let pending: Promise<void> | undefined;
const interval = setInterval(() => {
  pending ??= store
    .flush()
    .catch((err: unknown) => app.log.error({ err }, "Position flush failed"))
    .finally(() => {
      pending = undefined;
    });
}, 5000);
app.addHook("preClose", async () => {
  clearInterval(interval);
  await pending;
});
await listen(app, config.HOST, config.WORKER_PORT);
