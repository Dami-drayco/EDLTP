import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { actorSchema } from "../../shared/src/auth.js";
import { smsTokenHash, decryptSms } from "../../shared/src/sms.js";
import { changeOfferInTransaction } from "./dispatch.js";
import { transaction } from "./transaction.js";

export class SmsError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

async function lookup(db: Pool | PoolClient, token: string, secret: string) {
  const hash = smsTokenHash(token, secret);
  if (!hash) throw new SmsError(404, "Unknown SMS link");
  const {
    rows: [row],
  } = await db.query<{
    id: string;
    assignment_id: string;
    status: string;
    offer_status: string;
    expired: boolean;
    actor: unknown;
  }>(
    `SELECT s.id,s.assignment_id,s.status,a.status AS offer_status, s.expires_at<=clock_timestamp() AS expired,
    jsonb_build_object('id',u.id,'role',u.role,'displayName',u.display_name) AS actor
    FROM sms_outbox s JOIN assignments a ON a.id=s.assignment_id JOIN responders r ON r.id=s.responder_id
    JOIN users u ON u.id=r.user_id WHERE s.token_hash=$1 AND s.kind='offer'`,
    [hash],
  );
  if (!row) throw new SmsError(404, "Unknown SMS link");
  if (row.status === "clicked")
    throw new SmsError(409, "SMS link already used");
  if (row.expired || row.status === "expired" || row.offer_status !== "offered")
    throw new SmsError(410, "SMS link expired");
  return row;
}

export async function describeSms(pool: Pool, token: string, secret: string) {
  const row = await lookup(pool, token, secret);
  return { assignmentId: row.assignment_id };
}
export async function redeemSms(
  pool: Pool,
  token: string,
  secret: string,
  action: "accepted" | "declined",
  correlationId: string,
) {
  return transaction(pool, async (client) => {
    const row = await lookup(client, token, secret);
    const result = await changeOfferInTransaction(
      client,
      row.assignment_id,
      action,
      {
        actor: actorSchema.parse(row.actor),
        correlationId,
        reason: "Simulated SMS link",
      },
    );
    const consumed = await client.query(
      "UPDATE sms_outbox SET status='clicked' WHERE id=$1 AND status IN ('queued','sent')",
      [row.id],
    );
    if (!consumed.rowCount) throw new SmsError(409, "SMS link already used");
    return result;
  });
}
export async function listSms(pool: Pool, secret: string) {
  const { rows } = await pool.query(
    "SELECT id,responder_id,incident_id,assignment_id,body,status,kind,created_at,expires_at,sent_at FROM sms_outbox ORDER BY created_at DESC LIMIT 100",
  );
  return rows.map((row) => {
    const body = z.string().parse(row.body);
    return { ...row, body: decryptSms(body, secret) };
  });
}
