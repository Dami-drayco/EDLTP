import { z } from "zod";
import type { Config } from "../../../packages/shared/src/config.js";
import { createService } from "../../../packages/shared/src/service.js";
import { connect } from "../../../packages/db/src/connections.js";
import { audit } from "../../../packages/db/src/audit.js";
import { transaction } from "../../../packages/db/src/transaction.js";
import {
  describeSms,
  listSms,
  redeemSms,
  SmsError,
} from "../../../packages/db/src/sms.js";
import { CommandFailure } from "../../../packages/db/src/dispatch.js";
import {
  safeMatch,
  smsRequestSignature,
} from "../../../packages/shared/src/sms.js";
import {
  allowRole,
  ApiError,
  authenticate,
} from "../../api/src/auth/guards.js";

const approve = z.object({ action: z.enum(["accepted", "declined"]) });
const tokenParams = z.object({ token: z.string().max(87) });
export function buildSms(config: Config, mode: "development" | "test") {
  const db = connect(config, mode);
  const app = createService("sms-sim", config, mode, db);
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      if (typeof body !== "string") return done(new Error("Form body invalid"));
      return done(null, Object.fromEntries(new URLSearchParams(body)));
    },
  );
  app.setErrorHandler((error, request, reply) => {
    if (
      error instanceof ApiError ||
      error instanceof SmsError ||
      error instanceof CommandFailure
    ) {
      return reply
        .code(error.statusCode)
        .send({ error: { message: error.message } });
    }
    if (error instanceof z.ZodError)
      return reply.code(422).send({ error: { message: "Invalid request" } });
    request.log.error({ err: error }, "Simulator request failed");
    return reply
      .code(500)
      .send({ error: { message: "Unexpected simulator error" } });
  });
  app.post("/sms/send", async (request, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.body);
    const signed = request.headers["x-sms-signature"];
    if (
      typeof signed !== "string" ||
      !safeMatch(smsRequestSignature(config.SMS_SIGNING_SECRET, id), signed)
    ) {
      throw new ApiError(
        401,
        "INVALID_SIGNATURE",
        "Invalid internal signature",
      );
    }
    await transaction(db.pool, async (client) => {
      const changed = await client.query<{ incident_id: string | null }>(
        `UPDATE sms_outbox SET status='sent',sent_at=clock_timestamp()
          WHERE id=$1 AND status='queued' AND (expires_at IS NULL OR expires_at>clock_timestamp()) RETURNING incident_id`,
        [id],
      );
      if (changed.rowCount)
        await audit(client, {
          action: "sms.sent",
          entity: "sms",
          id,
          correlationId: request.id,
        });
    });
    return reply.code(204).send();
  });
  app.get("/sms/outbox", async (request) => {
    const { actor } = await authenticate(request, config.JWT_SECRET);
    allowRole(actor, "dispatcher", "admin");
    const messages = await listSms(db.pool, config.SMS_SIGNING_SECRET);
    await transaction(db.pool, (client) =>
      audit(client, {
        actor,
        action: "sms.list",
        entity: "sms",
        id: actor.id,
        correlationId: request.id,
      }),
    );
    return { messages };
  });
  app.get("/sms/r/:token", async (request, reply) => {
    const { token } = tokenParams.parse(request.params);
    await describeSms(db.pool, token, config.SMS_SIGNING_SECRET);
    return reply
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .type("text/html; charset=utf-8")
      .send(
        '<!doctype html><html lang="en"><title>Simulated dispatch offer</title><h1>Simulated dispatch offer</h1>' +
          '<form method="post"><button name="action" value="accepted">Accept</button> ' +
          '<button name="action" value="declined">Decline</button></form></html>',
      );
  });
  app.post("/sms/r/:token", async (request, reply) => {
    const { token } = tokenParams.parse(request.params);
    const { action } = approve.parse(request.body);
    const result = await redeemSms(
      db.pool,
      token,
      config.SMS_SIGNING_SECRET,
      action,
      request.id,
    );
    reply.header("cache-control", "no-store");
    if (
      request.headers["content-type"]?.startsWith(
        "application/x-www-form-urlencoded",
      )
    ) {
      return reply
        .type("text/html; charset=utf-8")
        .send(
          `<!doctype html><html lang="en"><title>Dispatch offer</title><p>Simulated offer ${result.status}.</p></html>`,
        );
    }
    return result;
  });
  return app;
}
