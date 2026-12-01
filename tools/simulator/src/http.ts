import { z } from "zod";
import { signSimulation } from "../../../packages/shared/src/simulation.js";

export class SimApi {
  private accessToken?: string;
  constructor(
    private readonly base: string,
    private readonly secret: string,
  ) {}
  async call<T>(
    schema: z.ZodType<T>,
    path: string,
    method = "GET",
    body?: object,
    idempotencyKey?: string,
  ) {
    const headers: Record<string, string> = {
      "x-edltp-simulation": signSimulation(this.secret, path),
    };
    if (this.accessToken) headers.authorization = `Bearer ${this.accessToken}`;
    if (body) headers["content-type"] = "application/json";
    if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
    const response = await fetch(this.base + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok)
      throw new Error(
        `${method} ${path} returned ${response.status}: ${(await response.text()).slice(0, 240)}`,
      );
    return schema.parse(
      response.status === 204 ? undefined : await response.json(),
    );
  }
  async login(email: string, password: string) {
    const result = await this.call(
      z.object({ accessToken: z.string() }),
      "/auth/login",
      "POST",
      { email, password },
    );
    this.accessToken = result.accessToken;
  }
  async ticket() {
    return (
      await this.call(
        z.object({ ticket: z.string() }),
        "/auth/ws-ticket",
        "POST",
      )
    ).ticket;
  }
}
