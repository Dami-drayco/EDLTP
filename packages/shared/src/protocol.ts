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
