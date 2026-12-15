import { z } from "zod";

const id = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const channelSchema = z
  .string()
  .regex(new RegExp(`^(?:dispatch:all|(?:incident|responder):${id})$`));
const seq = z.number().int().nonnegative().max(2147483647);
export const eventSchema = z.object({
  v: z.literal(1),
  ch: channelSchema,
  seq: seq.positive(),
  type: z.string().min(1),
  ts: z.iso.datetime(),
  data: z.record(z.string(), z.unknown()),
});
export const locationEventSchema = z.object({
  v: z.literal(1),
  ch: channelSchema,
  type: z.literal("location"),
  ts: z.iso.datetime(),
  locSeq: z.number().int().nonnegative(),
  data: z.object({
    responderId: z.uuid(),
    lat: z.number(),
    lng: z.number(),
    heading: z.number(),
    speed: z.number(),
    accuracy: z.number(),
  }),
});
export const wireEvent = z.union([eventSchema, locationEventSchema]);
export type WireEvent = z.infer<typeof wireEvent>;
export type SequencedEvent = z.infer<typeof eventSchema>;
export const subscription = z.object({
  type: z.literal("subscribe"),
  channels: z.array(channelSchema).min(1).max(20),
  resume: z.record(channelSchema, seq).default({}),
});
export const acknowledgement = z.object({
  type: z.literal("ack"),
  ch: channelSchema,
  seq,
});
// Redis Pub/Sub topics are global across logical databases.
export const relayTopic = (database = 0) => `edltp:events:${database}`;
export const replayLimit = 512;

// --- In-app voice calls (WebRTC signaling over the existing socket) ---
export const callRole = z.enum(["requester", "responder", "dispatcher"]);
export type CallRole = z.infer<typeof callRole>;
export const callSignal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invite") }),
  z.object({ kind: z.literal("accept") }),
  z.object({ kind: z.literal("decline") }),
  z.object({ kind: z.literal("end") }),
  z.object({
    kind: z.literal("offer"),
    sdp: z.string().min(1).max(20000),
  }),
  z.object({
    kind: z.literal("answer"),
    sdp: z.string().min(1).max(20000),
  }),
  z.object({
    kind: z.literal("ice"),
    candidate: z
      .object({
        candidate: z.string().max(1000),
        sdpMid: z.string().max(64).nullable().optional(),
        sdpMLineIndex: z.number().int().nonnegative().nullable().optional(),
        usernameFragment: z.string().max(256).nullable().optional(),
      })
      .nullable(),
  }),
]);
export type CallSignal = z.infer<typeof callSignal>;
/** Client -> server. Server authorizes (matched assignment only) and stamps `from`. */
export const callFrame = z.object({
  type: z.literal("call"),
  incidentId: z.uuid(),
  callId: z.uuid(),
  toRole: callRole,
  toUserId: z.uuid().optional(),
  signal: callSignal,
});
export type CallFrame = z.infer<typeof callFrame>;
/** Server -> client relay. */
export const callMessage = z.object({
  type: z.literal("call"),
  incidentId: z.uuid(),
  callId: z.uuid(),
  from: z.object({
    id: z.uuid(),
    name: z.string(),
    role: callRole,
  }),
  signal: callSignal,
});
export type CallMessage = z.infer<typeof callMessage>;
