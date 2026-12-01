import { z } from "zod";
import { administrator, migrate } from "../packages/db/src/migrate.js";
import { connect } from "../packages/db/src/connections.js";
import { seed } from "../packages/db/src/seed.js";
import { loadConfig } from "../packages/shared/src/config.js";

const operation = z.enum(["migrate", "seed", "reset"]).parse(process.argv[2]);
const config = loadConfig();
if (operation === "reset") {
  const admin = administrator(config, "postgres");
  await admin.connect();
  try {
    await admin.query("DROP DATABASE IF EXISTS dispatch WITH (FORCE)");
  } finally {
    await admin.end();
  }
  await import("./bootstrap.js");
}
if (operation !== "seed") await migrate(config, "dispatch");
if (operation !== "migrate") {
  const database = connect(config, "development");
  try {
    await seed(database.pool, config.DEMO_PASSWORD);
  } finally {
    await database.close();
  }
}
