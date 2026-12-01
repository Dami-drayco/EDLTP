import { createHash, randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { Redis } from "ioredis";
import {
  actorSchema,
  ticketSchema,
  type Actor,
} from "../../../../packages/shared/src/auth.js";

export const accessSeconds = 15 * 60;
export const refreshSeconds = 7 * 24 * 60 * 60;
const ticketSeconds = 30;
const issuer = "edltp";
const audience = "edltp-api";
const key = (secret: string) => new TextEncoder().encode(secret);
export const opaqueToken = () => randomBytes(32).toString("base64url");
export const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export async function signAccess(actor: Actor, secret: string) {
  return new SignJWT({ actor })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(actor.id)
    .setIssuedAt()
    .setExpirationTime(`${accessSeconds}s`)
    .sign(key(secret));
}

export async function verifyAccess(token: string, secret: string) {
  const { payload } = await jwtVerify(token, key(secret), {
    algorithms: ["HS256"],
    issuer,
    audience,
  });
  return ticketSchema.parse({
    actor: actorSchema.parse(payload.actor),
    expiresAt: payload.exp,
  });
}

export async function issueTicket(
  redis: Redis,
  session: { actor: Actor; expiresAt: number },
) {
  const ticket = opaqueToken();
  const expiresIn = Math.min(
    ticketSeconds,
    session.expiresAt - Math.floor(Date.now() / 1000),
  );
  if (expiresIn <= 0) throw new Error("Access token expired");
  const result = await redis.set(
    `ws-ticket:${digest(ticket)}`,
    JSON.stringify(session),
    "EX",
    expiresIn,
    "NX",
  );
  if (result !== "OK") throw new Error("Could not reserve a WebSocket ticket");
  return { ticket, expiresIn };
}

export async function redeemTicket(redis: Redis, ticket: string) {
  const data = await redis.getdel(`ws-ticket:${digest(ticket)}`);
  if (!data) return null;
  const parsed = ticketSchema.parse(JSON.parse(data));
  return parsed.expiresAt > Date.now() / 1000 ? parsed : null;
}
