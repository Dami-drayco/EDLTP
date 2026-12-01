import { randomUUID } from "node:crypto";
import Fastify, { LogController } from "fastify";
import { connect } from "../../db/src/connections.js";
import { loadConfig, type Config } from "./config.js";

type Port = "API_PORT" | "GATEWAY_PORT" | "SMS_SIM_PORT" | "WORKER_PORT";

export function createService(
  name: string,
  config: Config,
  mode: "development" | "test",
  connections = connect(config, mode),
) {
  const logger = mode === "test" ? false : { name };
  const app = Fastify({
    logger,
    genReqId: () => randomUUID(),
    logController: new LogController({
      requestIdLogLabel: "correlationId",
      disableRequestLogging: (request) => request.url.startsWith("/sms/r/"),
    }),
  });
  connections.redis.on("error", (err: Error) =>
    app.log.warn({ err }, "Redis connection failed"),
  );
  app.addHook("onSend", async (request, reply) => {
    reply.header("x-correlation-id", request.id);
  });
  app.addHook("onClose", connections.close);
  app.get("/healthz", async () => ({ status: "ok", service: name }));
  app.get("/readyz", async (request, reply) => {
    try {
      await Promise.all([
        connections.pool.query("SELECT 1"),
        connections.redis.ping(),
      ]);
      return { status: "ready", service: name };
    } catch (err) {
      request.log.warn({ err }, "Readiness check failed");
      return reply.code(503).send({ status: "unavailable", service: name });
    }
  });
  return app;
}

export async function serve(name: string, port: Port) {
  const config = loadConfig();
  const app = createService(name, config, "development");
  await listen(app, config.HOST, config[port]);
}

export async function listen(
  app: ReturnType<typeof createService>,
  host: string,
  port: number,
) {
  await app.listen({ host, port });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(
      signal,
      () =>
        void app.close().catch((err: unknown) => {
          app.log.error({ err }, "Shutdown failed");
          process.exitCode = 1;
        }),
    );
  }
}
