import { validSimulation } from "../../../../packages/shared/src/simulation.js";
import { hash, verify } from "@node-rs/argon2";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  actorSchema,
  type Actor,
} from "../../../../packages/shared/src/auth.js";
import type { Config } from "../../../../packages/shared/src/config.js";
import {
  clearedRefreshCookie,
  isSameOrigin,
  isSecureRequest,
  refreshCookie,
  refreshCookieValue,
  wantsCookieSession,
} from "../../../../packages/shared/src/session-cookie.js";
import type { connect } from "../../../../packages/db/src/connections.js";
import { transaction } from "../../../../packages/db/src/transaction.js";
import { ApiError, authenticate } from "./guards.js";
import {
  accessSeconds,
  digest,
  issueTicket,
  opaqueToken,
  refreshSeconds,
  signAccess,
} from "./tokens.js";

const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
});
const refreshSchema = z.object({
  refreshToken: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
});
const userParser = actorSchema.extend({ passwordHash: z.string() });
const limitScript = `local attempts=redis.call('INCR',KEYS[1])
if attempts==1 then redis.call('EXPIRE',KEYS[1],60) end
return attempts`;

export async function registerAuth(
  app: FastifyInstance,
  config: Config,
  { pool, redis }: ReturnType<typeof connect>,
) {
  // Equalize password verification for unknown users without storing a usable dummy credential.
  const dummyHash = await hash(opaqueToken());
  const rateLimit = async (request: FastifyRequest) => {
    const route = request.routeOptions.url ?? "";
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip);
    const demo =
      local &&
      validSimulation(
        config.JWT_SECRET,
        route,
        request.headers["x-edltp-simulation"],
      );
    const scope = demo ? "simulation" : request.ip;
    const result = await redis.eval(
      limitScript,
      1,
      `auth:limit:${scope}:${route}`,
    );
    if (typeof result !== "number") throw new Error("Invalid rate limit reply");
    if (result > (demo ? 1200 : 30))
      throw new ApiError(429, "RATE_LIMITED", "Retry in one minute");
  };
  const response = async (
    request: FastifyRequest,
    reply: { header(name: string, value: string): unknown },
    actor: Actor,
    refreshToken: string,
  ) => {
    const cookieSession = wantsCookieSession(request.headers);
    if (cookieSession)
      reply.header(
        "set-cookie",
        refreshCookie(
          refreshToken,
          refreshSeconds,
          isSecureRequest(request.headers, request.protocol),
        ),
      );
    return {
      actor,
      // Browser sessions keep the refresh token in the httpOnly cookie only;
      // non-browser API clients still receive it in the body.
      ...(cookieSession ? {} : { refreshToken }),
      accessToken: await signAccess(actor, config.JWT_SECRET),
      expiresIn: accessSeconds,
    };
  };
  const presentedRefreshToken = (request: FastifyRequest) => {
    const { refreshToken } = refreshSchema.parse(request.body ?? {});
    if (refreshToken) return refreshToken;
    if (!isSameOrigin(request.headers))
      throw new ApiError(403, "FORBIDDEN", "Cross-origin request rejected");
    const cookie = refreshCookieValue(request.headers);
    if (!cookie)
      throw new ApiError(
        401,
        "INVALID_REFRESH",
        "Refresh token is expired or revoked",
      );
    return cookie;
  };
  app.post("/auth/login", { preHandler: rateLimit }, async (request, reply) => {
    const { email, password } = loginSchema.parse(request.body);
    const { rows } = await pool.query(
      'SELECT id,role,display_name AS "displayName",password_hash AS "passwordHash" FROM users WHERE email=$1',
      [email.toLowerCase()],
    );
    const user = rows[0] ? userParser.parse(rows[0]) : undefined;
    const valid = await verify(user?.passwordHash ?? dummyHash, password);
    if (!valid || !user)
      throw new ApiError(
        401,
        "INVALID_CREDENTIALS",
        "Invalid email or password",
      );
    const actor = actorSchema.parse(user);
    const refreshToken = opaqueToken();
    await pool.query(
      "INSERT INTO refresh_tokens VALUES ($1,$2,now()+$3*interval '1 second')",
      [digest(refreshToken), actor.id, refreshSeconds],
    );
    return response(request, reply, actor, refreshToken);
  });
  app.post("/auth/refresh", { preHandler: rateLimit }, async (request, reply) => {
    const refreshToken = presentedRefreshToken(request);
    const next = opaqueToken();
    const actor = await transaction(pool, async (client) => {
      const { rows } = await client.query(
        `WITH redeemed AS (
           DELETE FROM refresh_tokens WHERE token_hash=$1 AND expires_at>clock_timestamp()
           RETURNING user_id
         ) SELECT users.id,role,display_name AS "displayName" FROM redeemed JOIN users ON users.id=redeemed.user_id`,
        [digest(refreshToken)],
      );
      if (!rows[0])
        throw new ApiError(
          401,
          "INVALID_REFRESH",
          "Refresh token is expired or revoked",
        );
      const owner = actorSchema.parse(rows[0]);
      await client.query(
        "INSERT INTO refresh_tokens VALUES ($1,$2,now()+$3*interval '1 second')",
        [digest(next), owner.id, refreshSeconds],
      );
      return owner;
    });
    return response(request, reply, actor, next);
  });
  app.post(
    "/auth/logout",
    { preHandler: rateLimit },
    async (request, reply) => {
      const { refreshToken: bodyToken } = refreshSchema.parse(
        request.body ?? {},
      );
      if (!bodyToken && !isSameOrigin(request.headers))
        throw new ApiError(403, "FORBIDDEN", "Cross-origin request rejected");
      const refreshToken = bodyToken ?? refreshCookieValue(request.headers);
      if (refreshToken)
        await pool.query("DELETE FROM refresh_tokens WHERE token_hash=$1", [
          digest(refreshToken),
        ]);
      return reply
        .header(
          "set-cookie",
          clearedRefreshCookie(
            isSecureRequest(request.headers, request.protocol),
          ),
        )
        .code(204)
        .send();
    },
  );
  app.post("/auth/ws-ticket", { preHandler: rateLimit }, async (request) =>
    issueTicket(redis, await authenticate(request, config.JWT_SECRET)),
  );
}
