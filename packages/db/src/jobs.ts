import { Queue } from "bullmq";
import { z } from "zod";

export const queueName = "dispatch";
export const jobData = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("match"), incidentId: z.uuid() }),
  z.object({ kind: z.literal("expire"), assignmentId: z.uuid() }),
]);
export type JobData = z.infer<typeof jobData>;
export function queueConnection(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    db: Number(u.pathname.slice(1)),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    ...(u.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}
export function jobs(url: string) {
  if (!process.env.REDIS_URL && !process.env.TEST_REDIS_URL) {
    return {
      queue: {
        on: () => undefined,
        close: async () => undefined,
      } as unknown as Queue<JobData>,
      match: async () => undefined,
      expire: async () => undefined,
    };
  }
  const queue = new Queue<JobData>(queueName, {
    connection: queueConnection(url),
    defaultJobOptions: {
      removeOnComplete: true,
      removeOnFail: 100,
      attempts: 3,
      backoff: { type: "exponential", delay: 500 },
    },
  });
  return {
    queue,
    match: (incidentId: string, severity: number) =>
      queue.add(
        "match",
        { kind: "match", incidentId },
        { jobId: `match-${incidentId}`, priority: 4 - severity },
      ),
    expire: (assignmentId: string, expiresAt: Date) =>
      queue.add(
        "expire",
        { kind: "expire", assignmentId },
        {
          jobId: `expire-${assignmentId}`,
          delay: Math.max(0, expiresAt.getTime() - Date.now()),
        },
      ),
  };
}
