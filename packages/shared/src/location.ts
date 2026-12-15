import { acknowledgement, callFrame, subscription } from "./protocol.js";
import { z } from "zod";

export const responderKind = z.enum(["ambulance", "fire", "police"]);
export const coordinates = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export const locationFrame = coordinates.extend({
  type: z.literal("loc"),
  lat: z.number().min(-85.05112878).max(85.05112878),
  heading: z.number().min(0).lt(360),
  speed: z.number().nonnegative(),
  accuracy: z.number().nonnegative(),
  locSeq: z.number().int().nonnegative(),
});
export const gatewayFrame = z.discriminatedUnion("type", [
  locationFrame,
  subscription,
  acknowledgement,
  z.object({
    type: z.literal("auth"),
    ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  z.object({ type: z.literal("ping") }),
  callFrame,
]);
export type LocationFrame = z.infer<typeof locationFrame>;
