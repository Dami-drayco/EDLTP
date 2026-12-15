import { z } from "zod";
import {
  callMessage,
  channelSchema,
  eventSchema,
  locationEventSchema,
  type CallMessage,
  type WireEvent,
} from "./protocol.js";

const control = z.discriminatedUnion("type", [
  z.object({ type: z.literal("authenticated") }),
  z.object({ type: z.literal("pong") }),
  z.object({
    type: z.literal("resume_complete"),
    ch: channelSchema,
    asOfSeq: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("resync_required"),
    ch: channelSchema,
    asOfSeq: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    ch: channelSchema.optional(),
  }),
]);
interface Options {
  url: string;
  ticket: () => Promise<string>;
  refresh: () => Promise<void>;
  snapshot: (channel: string) => Promise<number>;
  onEvent: (event: WireEvent) => void;
  onCall?: (message: CallMessage) => void;
  onState: (state: "connecting" | "live" | "reconnecting" | "offline") => void;
  onError?: (error: unknown) => void;
  socket?: (url: string) => WebSocket;
}

export class ReconnectingSocket {
  private readonly sequences = new Map<string, number>();
  private readonly locations = new Map<string, number>();
  private readonly recovering = new Set<string>();
  private socket?: WebSocket;
  private ping?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private stopped = true;
  private refreshPending = false;
  private resetPending = false;
  private authenticated = false;
  private handling = Promise.resolve();

  constructor(private readonly options: Options) {}

  watch(channel: string, lastSeq = 0) {
    channelSchema.parse(channel);
    const first = !this.sequences.has(channel);
    if (first) this.sequences.set(channel, lastSeq);
    if (first && this.authenticated)
      void this.subscribe(channel, channel === "dispatch:all").catch(
        (error) => {
          this.options.onError?.(error);
          this.socket?.close(4000);
        },
      );
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.options.onState("connecting");
    void this.open();
  }

  stop() {
    this.stopped = true;
    this.authenticated = false;
    clearInterval(this.ping);
    clearTimeout(this.retry);
    this.socket?.close();
    this.options.onState("offline");
  }

  send(frame: object) {
    if (this.authenticated) this.write(frame);
  }

  private write(frame: object) {
    if (this.socket?.readyState === 1) this.socket.send(JSON.stringify(frame));
  }

  private async subscribe(channel: string, snapshot = false) {
    if (snapshot)
      this.sequences.set(channel, await this.options.snapshot(channel));
    this.write({
      type: "subscribe",
      channels: [channel],
      resume: { [channel]: this.sequences.get(channel) ?? 0 },
    });
  }

  private schedule() {
    if (this.stopped) return;
    this.options.onState("reconnecting");
    const ceiling = Math.min(15000, 250 * 2 ** Math.min(6, this.attempts++));
    this.retry = setTimeout(
      () => void this.open(),
      Math.floor(Math.random() * ceiling),
    );
  }

  private async open() {
    try {
      if (this.refreshPending) {
        await this.options.refresh();
        this.refreshPending = false;
      }
      const ticket = await this.options.ticket();
      if (this.stopped) return;
      const socket =
        this.options.socket?.(this.options.url) ??
        new WebSocket(this.options.url);
      this.socket = socket;
      socket.addEventListener("open", () =>
        this.write({ type: "auth", ticket }),
      );
      socket.addEventListener("message", (message) => {
        this.handling = this.handling
          .then(async () => {
            if (!this.stopped && this.socket === socket)
              await this.receive(message.data);
          })
          .catch((error) => {
            this.options.onError?.(error);
            socket.close(4000);
          });
      });
      socket.addEventListener("close", ({ code }) => {
        clearInterval(this.ping);
        if (this.socket !== socket) return;
        this.authenticated = false;
        this.recovering.clear();
        if (code === 4401) this.refreshPending = true;
        if (code === 4409) this.resetPending = true;
        this.schedule();
      });
    } catch (error) {
      this.options.onError?.(error);
      this.schedule();
    }
  }

  private async receive(raw: unknown) {
    if (typeof raw !== "string")
      throw new Error("Invalid WebSocket message text");
    const value: unknown = JSON.parse(raw);
    const ephemeral = locationEventSchema.safeParse(value);
    if (ephemeral.success) {
      const item = ephemeral.data;
      const key = `${item.ch}/${item.data.responderId}`;
      if (item.locSeq > (this.locations.get(key) ?? -1)) {
        this.locations.set(key, item.locSeq);
        this.options.onEvent(item);
      }
      return;
    }
    const event = eventSchema.safeParse(value);
    if (event.success) {
      const item = event.data;
      const last = this.sequences.get(item.ch);
      if (last === undefined || item.seq <= last) return;
      if (item.seq !== last + 1) {
        if (!this.recovering.has(item.ch)) {
          this.recovering.add(item.ch);
          await this.subscribe(item.ch);
        }
        return;
      }
      this.options.onEvent(item);
      this.sequences.set(item.ch, item.seq);
      this.write({ type: "ack", ch: item.ch, seq: item.seq });
      return;
    }
    const call = callMessage.safeParse(value);
    if (call.success) {
      this.options.onCall?.(call.data);
      return;
    }
    const message = control.parse(value);
    switch (message.type) {
      case "authenticated":
        this.authenticated = true;
        this.attempts = 0;
        this.ping = setInterval(() => this.write({ type: "ping" }), 5000);
        for (const channel of this.sequences.keys())
          await this.subscribe(
            channel,
            this.resetPending || channel === "dispatch:all",
          );
        this.resetPending = false;
        if (!this.sequences.size) this.options.onState("live");
        break;
      case "resync_required":
        await this.subscribe(message.ch, true);
        break;
      case "resume_complete":
        this.recovering.delete(message.ch);
        this.options.onState("live");
        break;
      case "error":
        this.options.onError?.(new Error(message.code));
        break;
    }
  }
}
