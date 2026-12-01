import type { FastifyRequest } from "fastify";
import type { Actor, Role } from "../../../../packages/shared/src/auth.js";
import { verifyAccess } from "./tokens.js";

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function authenticate(request: FastifyRequest, secret: string) {
  const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "");
  try {
    if (!match?.[1]) throw new Error("Missing access token");
    return await verifyAccess(match[1], secret);
  } catch {
    throw new ApiError(401, "UNAUTHENTICATED", "Valid access token required");
  }
}

export function allowRole(actor: Actor, ...allowed: Role[]) {
  if (!allowed.includes(actor.role)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "This role cannot perform that action",
    );
  }
}

export function requireResource<T>(
  resource: T | undefined,
  visible: boolean,
): T {
  if (!resource || !visible)
    throw new ApiError(404, "NOT_FOUND", "Resource not found");
  return resource;
}
