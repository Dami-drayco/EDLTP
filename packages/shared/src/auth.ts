import { z } from "zod";

export const roleSchema = z.enum([
  "requester",
  "responder",
  "dispatcher",
  "admin",
]);
export const actorSchema = z.object({
  id: z.uuid(),
  role: roleSchema,
  displayName: z.string(),
});
export type Role = z.infer<typeof roleSchema>;
export type Actor = z.infer<typeof actorSchema>;

export const ticketSchema = z.object({
  actor: actorSchema,
  expiresAt: z.number().int().positive(),
});
