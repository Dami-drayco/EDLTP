import { z } from "zod";

export const point = z.object({ lat: z.number(), lng: z.number() });
export type Point = z.infer<typeof point>;
export const cursor = z.object({ asOfSeq: z.number() });
export const eventRow = z.object({
  seq: z.number(),
  type: z.string(),
  created_at: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export const detail = cursor.extend({
  id: z.uuid(),
  typeCode: z.string(),
  status: z.string(),
  severity: z.number(),
  state_id: z.string().nullable().optional(),
  lga: z.string().nullable().optional(),
  location: point.optional(),
  tracking: z
    .object({
      id: z.uuid(),
      unitCode: z.string(),
      firstName: z.string().nullable(),
      lat: z.number().nullable(),
      lng: z.number().nullable(),
      etaSeconds: z.number().nullable(),
    })
    .optional(),
  history: z.array(eventRow),
  assignments: z
    .array(
      z.object({
        id: z.uuid(),
        unit_code: z.string(),
        attempt_no: z.number(),
        status: z.string(),
        score: z.string().nullable(),
        score_breakdown: z.unknown(),
        distance_m: z.string().nullable().optional(),
        offered_at: z.string().nullable().optional(),
        responded_at: z.string().nullable().optional(),
      }),
    )
    .optional(),
});
export const incident = z.object({
  id: z.uuid(),
  type_code: z.string(),
  status: z.string(),
  severity: z.number(),
  event_seq: z.number(),
  created_at: z.string(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  state_id: z.string().nullable().optional(),
  lga: z.string().nullable().optional(),
});
export const unit = z.object({
  id: z.uuid(),
  unit_code: z.string(),
  status: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
});
export const dispatchSnapshot = cursor.extend({
  incidents: z.array(incident),
  responders: z.array(
    unit.extend({ conn_state: z.string(), version: z.number() }),
  ),
  averageAssignmentSeconds: z.number().nullable(),
});
export const responderSnapshot = cursor.extend({
  responder: unit,
  assignment: z
    .object({
      id: z.uuid(),
      incident_id: z.uuid(),
      status: z.string(),
      expires_at: z.string(),
      distance_m: z.string().nullable(),
      type_code: z.string(),
    })
    .nullable(),
});
export const catalog = z.object({
  types: z.array(
    z.object({
      code: z.string(),
      label: z.string(),
      default_severity: z.number(),
    }),
  ),
});
export const auditRows = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      action: z.string(),
      entity_type: z.string(),
      created_at: z.string(),
    }),
  ),
});
export const smsRows = z.object({
  messages: z.array(
    z.object({
      id: z.uuid(),
      body: z.string(),
      status: z.string(),
      created_at: z.string(),
    }),
  ),
});
export type Detail = z.infer<typeof detail>;
export const title = (word: string) =>
  word.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());
export const active = (status: string) =>
  !["resolved", "cancelled"].includes(status);
export const pointOf = (
  item: { lat?: number | null; lng?: number | null } | undefined,
  j?: Point,
): Point | undefined =>
  typeof item?.lat === "number" && typeof item.lng === "number"
    ? { lat: item.lat, lng: item.lng }
    : j;
