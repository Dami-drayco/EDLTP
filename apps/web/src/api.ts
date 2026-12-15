import { z } from "zod";
import { actorSchema } from "../../../packages/shared/src/auth.js";

// The refresh token never reaches JS: it lives in an httpOnly cookie and
// only the short-lived access token is kept in memory.
const sessionSchema = z.object({
  actor: actorSchema,
  accessToken: z.string(),
});
export type Session = z.infer<typeof sessionSchema>;

export class Api {
  private current: Session | null = null;
  private pending?: Promise<void>;
  constructor(private readonly update: (session: Session | null) => void) {}
  private write(value: Session | null) {
    this.current = value;
    this.update(value);
  }
  private async send(
    path: string,
    method: string,
    body?: object,
    key?: string,
  ) {
    const headers: Record<string, string> = {};
    if (path.startsWith("/auth/")) headers["x-edltp-session"] = "cookie";
    if (body) headers["content-type"] = "application/json";
    if (key) headers["idempotency-key"] = key;
    if (this.current)
      headers.authorization = `Bearer ${this.current.accessToken}`;
    return fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  private async data(response: Response): Promise<unknown> {
    if (response.status === 204) return undefined;
    const body: unknown = await response.json();
    if (!response.ok) {
      const parsed = z
        .object({ error: z.object({ message: z.string() }) })
        .safeParse(body);
      throw new Error(
        parsed.success
          ? parsed.data.error.message
          : `Request failed (${response.status})`,
      );
    }
    return body;
  }
  async login(email: string, password: string) {
    this.write(
      sessionSchema.parse(
        await this.data(
          await this.send("/auth/login", "POST", { email, password }),
        ),
      ),
    );
  }
  async logout() {
    await this.data(await this.send("/auth/logout", "POST", {})).catch(
      () => {},
    );
    this.write(null);
  }
  /** Restore a session from the httpOnly refresh cookie after a reload. */
  async restore() {
    try {
      await this.refresh();
      return true;
    } catch {
      return false;
    }
  }
  refresh() {
    this.pending ??= (async () => {
      try {
        this.write(
          sessionSchema.parse(
            await this.data(await this.send("/auth/refresh", "POST", {})),
          ),
        );
      } catch (error) {
        this.write(null);
        throw error;
      }
    })().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  async request<T>(
    schema: z.ZodType<T>,
    path: string,
    method = "GET",
    body?: object,
    key?: string,
  ) {
    let result = await this.send(path, method, body, key);
    if (result.status === 401 && this.current) {
      await this.refresh();
      result = await this.send(path, method, body, key);
    }
    return schema.parse(await this.data(result));
  }
  async ticket() {
    return (
      await this.request(
        z.object({ ticket: z.string() }),
        "/auth/ws-ticket",
        "POST",
      )
    ).ticket;
  }
}
