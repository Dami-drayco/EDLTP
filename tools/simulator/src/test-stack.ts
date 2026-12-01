import { buildApi } from "../../../apps/api/src/app.js";
import { buildGateway } from "../../../apps/gateway/src/app.js";
import { buildWorker } from "../../../apps/worker/src/app.js";
import { buildSms } from "../../../apps/sms-sim/src/app.js";
import { administrator, migrate } from "../../../packages/db/src/migrate.js";
import { connect } from "../../../packages/db/src/connections.js";
import { seed } from "../../../packages/db/src/seed.js";
import type { Config } from "../../../packages/shared/src/config.js";
import type { Options } from "./options.js";
import { runSimulation } from "./run.js";

export async function isolatedRun(config: Config, options: Options) {
  await migrate(config, "dispatch_test");
  const admin = administrator(config, "dispatch_test");
  const db = connect(config, "test");
  const api = buildApi(config, "test");
  const gateway = buildGateway(config, "test");
  const sms = buildSms(config, "test");
  let worker: ReturnType<typeof buildWorker> | undefined;
  const local = { host: "127.0.0.1", port: 0 };
  await admin.connect();
  async function clean() {
    await admin.query(`BEGIN;
      ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
      TRUNCATE users, incident_types, audit_log, location_breadcrumbs, channel_cursors RESTART IDENTITY CASCADE;
      ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
      COMMIT;`);
    await db.redis.flushdb();
  }
  try {
    await clean();
    await seed(db.pool, config.DEMO_PASSWORD);
    const [http, gatewayAddress, smsAddress] = await Promise.all([
      api.listen(local),
      gateway.listen(local),
      sms.listen(local),
    ]);
    worker = buildWorker(
      { ...config, SMS_SIM_PORT: Number(new URL(smsAddress).port) },
      "test",
    );
    return await runSimulation(config, db.pool, options, {
      http,
      ws: gatewayAddress.replace("http:", "ws:") + "/ws",
    });
  } finally {
    await worker?.close();
    await Promise.all([api.close(), gateway.close(), sms.close()]);
    await clean();
    await Promise.all([admin.end(), db.close()]);
  }
}
