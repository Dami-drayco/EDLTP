import { relayOutbox } from "../../../packages/db/src/outbox.js";
import { Worker } from "bullmq";
import type { Config } from "../../../packages/shared/src/config.js";
import { createService } from "../../../packages/shared/src/service.js";
import { connect } from "../../../packages/db/src/connections.js";
import { presenceStore } from "../../../packages/db/src/presence.js";
import {
  matchIncident,
  timeoutOffer,
} from "../../../packages/db/src/dispatch.js";
import {
  jobData,
  jobs,
  queueConnection,
  queueName,
} from "../../../packages/db/src/jobs.js";

export function buildWorker(config: Config, mode: "development" | "test") {
  const db = connect(config, mode);
  const url = mode === "test" ? config.TEST_REDIS_URL : config.REDIS_URL;
  const app = createService("worker", config, mode, db);
  const store = presenceStore(
    db.pool,
    db.redis,
    config.HEARTBEAT_DEGRADED_SECONDS,
  );
  const pendingJobs = jobs(url);
  const worker = new Worker(
    queueName,
    async (job) => {
      const data = jobData.parse(job.data);
      if (data.kind === "match") {
        const offer = await matchIncident(
          db.pool,
          data.incidentId,
          config.OFFER_TIMEOUT_SECONDS,
        );
        if (offer) await pendingJobs.expire(offer.id, offer.expires_at);
      } else await timeoutOffer(db.pool, data.assignmentId);
    },
    { connection: queueConnection(url), concurrency: config.MATCH_CONCURRENCY },
  );
  worker.on("error", (err) => app.log.error({ err }, "Dispatch worker error"));
  pendingJobs.queue.on("error", (err) =>
    app.log.error({ err }, "Dispatch queue error"),
  );
  worker.on("failed", (job, err) =>
    app.log.error({ err, jobId: job?.id }, "Dispatch job failed"),
  );

  const schedule = (
    label: string,
    milliseconds: number,
    run: () => Promise<void>,
  ) => {
    let pending: Promise<void> | undefined;
    const timer = setInterval(() => {
      pending ??= run()
        .catch((err: unknown) => app.log.error({ err }, label))
        .finally(() => {
          pending = undefined;
        });
    }, milliseconds);
    return async () => {
      clearInterval(timer);
      await pending;
    };
  };
  const stopFlush = schedule("Position flush failed", 5000, store.flush);
  // Redis jobs are wake-up signals. Recover committed work if the producer
  // crashes after committing or Redis loses a delayed job.
  const stopRelay = schedule("Outbox relay failed", 50, async () => {
    await relayOutbox(db.pool, db.redis);
  });
  const stopRecovery = schedule("Dispatch recovery failed", 250, async () => {
    const [incidents, offers] = await Promise.all([
      db.pool.query<{
        id: string;
        severity: number;
      }>(`SELECT id,severity FROM incidents
        WHERE status IN ('pending','matching') OR (status='unmatched' AND next_match_at<=clock_timestamp())
        ORDER BY severity DESC,created_at LIMIT 100`),
      db.pool.query<{
        id: string;
        expires_at: Date;
      }>(`SELECT id,expires_at FROM assignments
        WHERE status='offered' AND expires_at<=clock_timestamp() ORDER BY expires_at LIMIT 100`),
    ]);
    await Promise.all([
      ...incidents.rows.map((row) => pendingJobs.match(row.id, row.severity)),
      ...offers.rows.map((row) => pendingJobs.expire(row.id, row.expires_at)),
    ]);
  });
  app.addHook("preClose", async () => {
    await Promise.all([stopFlush(), stopRecovery(), stopRelay()]);
    await worker.close();
    await pendingJobs.queue.close();
  });
  return app;
}
