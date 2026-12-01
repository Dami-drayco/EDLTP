import type { Role } from "./auth.js";

export const machines = {
  incident: {
    pending: ["matching", "cancelled"],
    matching: ["offered", "unmatched", "cancelled"],
    offered: ["assigned", "matching", "cancelled"],
    assigned: ["en_route", "matching", "cancelled"],
    en_route: ["on_scene", "matching", "cancelled"],
    on_scene: ["resolved", "matching", "cancelled"],
    unmatched: ["matching", "cancelled"],
    resolved: [],
    cancelled: [],
  },
  assignment: {
    offered: ["accepted", "declined", "timed_out", "cancelled"],
    accepted: ["en_route", "failed_offline", "cancelled"],
    en_route: ["on_scene", "failed_offline", "cancelled"],
    on_scene: ["completed", "failed_offline", "cancelled"],
    declined: [],
    timed_out: [],
    completed: [],
    cancelled: [],
    failed_offline: [],
  },
  responder: {
    offline: ["available"],
    available: ["offline", "reserved"],
    reserved: ["available", "busy"],
    busy: ["available"],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;
type Machine = keyof typeof machines;
export type CommandRole = Role | "system";

export function canTransition<M extends Machine>(
  machine: M,
  from: keyof (typeof machines)[M] & string,
  to: keyof (typeof machines)[M] & string,
  role: CommandRole,
) {
  const table: Readonly<Record<string, readonly string[]>> = machines[machine];
  if (!table[from]?.includes(to)) return false;
  if (role === "system") return true;
  if (machine === "incident") {
    if (role === "requester") return to === "cancelled" && from !== "on_scene";
    if (role === "responder")
      return [
        "assigned",
        "en_route",
        "on_scene",
        "resolved",
        "matching",
      ].includes(to);
    return to !== "assigned";
  }
  if (machine === "assignment") {
    if (role === "requester") return to === "cancelled";
    if (role === "responder")
      return [
        "accepted",
        "declined",
        "en_route",
        "on_scene",
        "completed",
      ].includes(to);
    return ["cancelled", "en_route", "on_scene", "completed"].includes(to);
  }
  return (
    role === "responder" &&
    ["offline", "available"].includes(from) &&
    ["offline", "available"].includes(to)
  );
}
