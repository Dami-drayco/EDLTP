import { randomUUID } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  actorSchema,
  type Actor,
  type Role,
} from "../../shared/src/auth.js";
import { iceServers, type Config } from "../../shared/src/config.js";
import {
  coordinates,
  responderKind,
  type LocationFrame,
} from "../../shared/src/location.js";
import {
  type CallFrame,
  type CallRole,
  type SequencedEvent,
  type WireEvent,
} from "../../shared/src/protocol.js";
import { scoreCandidate } from "../../shared/src/scoring.js";
import {
  createSmsToken,
  decryptSms,
  encryptSms,
  safeMatch,
  smsRequestSignature,
  smsTokenHash,
} from "../../shared/src/sms.js";
import { validSimulation } from "../../shared/src/simulation.js";
import {
  clearedRefreshCookie,
  isSameOrigin,
  isSecureRequest,
  refreshCookie,
  refreshCookieValue,
  wantsCookieSession,
} from "../../shared/src/session-cookie.js";
import {
  NIGERIA_LGA_COUNT,
  NIGERIA_STATES,
  NIGERIA_STATE_COUNT,
  isValidArea,
} from "../../shared/src/nigeria.js";
import { hospitalsForState } from "../../shared/src/hospitals.js";
import { canTransition, machines } from "../../shared/src/transitions.js";
import {
  allowRole,
  ApiError,
  authenticate,
  requireResource,
} from "../../../apps/api/src/auth/guards.js";
import {
  accessSeconds,
  digest,
  opaqueToken,
  refreshSeconds,
  signAccess,
} from "../../../apps/api/src/auth/tokens.js";
import { hasCapabilities, radii } from "./candidates.js";
import { CommandFailure } from "./dispatch.js";
import {
  computeRoadRoutes,
  fetchMapTile,
  reverseGeocode,
  searchPlaces,
} from "./geo.js";
import { SmsError } from "./sms.js";

type IncidentStatus = keyof typeof machines.incident;
type AssignmentStatus = keyof typeof machines.assignment;
type ResponderStatus = "offline" | "available" | "reserved" | "busy";
type ConnState = "connected" | "degraded" | "disconnected";
type ResponderKind = z.infer<typeof responderKind>;

interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  displayName: string;
}

interface IncidentTypeRecord {
  code: string;
  label: string;
  responder_kind: ResponderKind;
  required_capabilities: string[];
  preferred_capabilities: string[];
  default_severity: number;
}

interface ResponderRecord {
  id: string;
  user_id: string;
  unit_code: string;
  kind: ResponderKind;
  capabilities: string[];
  status: ResponderStatus;
  conn_state: ConnState;
  lat: number | null;
  lng: number | null;
  location_updated_at: Date | null;
  last_seen_at: Date | null;
  last_completed_at: Date | null;
  version: number;
}

interface IncidentRecord {
  id: string;
  requester_id: string;
  state_id: string | null;
  lga: string | null;
  type_code: string;
  severity: number;
  note: string | null;
  lat: number;
  lng: number;
  status: IncidentStatus;
  current_assignment_id: string | null;
  event_seq: number;
  idempotency_key: string;
  created_at: Date;
  updated_at: Date;
  resolved_at: Date | null;
  unmatched_since: Date | null;
  next_match_at: Date | null;
  escalated_at: Date | null;
}

interface AssignmentRecord {
  id: string;
  incident_id: string;
  responder_id: string;
  status: AssignmentStatus;
  attempt_no: number;
  score: number | null;
  distance_m: number | null;
  score_breakdown: unknown;
  offered_at: Date;
  expires_at: Date;
  responded_at: Date | null;
  decline_reason: string | null;
}

interface IncidentEventRecord {
  id: number;
  incident_id: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  actor_id: string | null;
  created_at: Date;
  published_at: Date | null;
}

interface AuditRecord {
  id: string;
  actor_id: string | null;
  actor_role: Role | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  correlation_id: string;
  created_at: string;
}

interface SmsRecord {
  id: string;
  responder_id: string;
  incident_id: string | null;
  assignment_id: string | null;
  body: string;
  token_hash: string;
  status: "queued" | "sent" | "clicked" | "expired";
  kind: "offer" | "check_in";
  created_at: Date;
  expires_at: Date | null;
  sent_at: Date | null;
}

export interface CallLogRecord {
  id: string;
  incident_id: string;
  caller_id: string;
  caller_name: string;
  caller_role: CallRole;
  callee_id: string | null;
  callee_name: string;
  callee_role: CallRole;
  status: "ringing" | "answered" | "completed" | "declined" | "missed";
  started_at: Date;
  answered_at: Date | null;
  ended_at: Date | null;
  duration_seconds: number | null;
}

interface BreadcrumbRecord {
  responder_id: string;
  incident_id: string;
  lat: number;
  lng: number;
  recorded_at: Date;
}

const INCIDENT_TYPES: readonly IncidentTypeRecord[] = [
  {
    code: "medical_cardiac",
    label: "Cardiac emergency",
    responder_kind: "ambulance",
    required_capabilities: ["oxygen"],
    preferred_capabilities: ["als"],
    default_severity: 3,
  },
  {
    code: "medical_general",
    label: "General medical",
    responder_kind: "ambulance",
    required_capabilities: [],
    preferred_capabilities: ["oxygen"],
    default_severity: 2,
  },
  {
    code: "accident_injury",
    label: "Injury accident",
    responder_kind: "ambulance",
    required_capabilities: [],
    preferred_capabilities: ["als"],
    default_severity: 2,
  },
  {
    code: "fire_structure",
    label: "Structure fire",
    responder_kind: "fire",
    required_capabilities: ["ladder"],
    preferred_capabilities: ["rescue"],
    default_severity: 3,
  },
  {
    code: "fire_small",
    label: "Small fire",
    responder_kind: "fire",
    required_capabilities: [],
    preferred_capabilities: ["rescue"],
    default_severity: 2,
  },
  {
    code: "crime_in_progress",
    label: "Crime in progress",
    responder_kind: "police",
    required_capabilities: [],
    preferred_capabilities: ["patrol"],
    default_severity: 3,
  },
  {
    code: "crime_report",
    label: "Crime report",
    responder_kind: "police",
    required_capabilities: [],
    preferred_capabilities: ["patrol"],
    default_severity: 1,
  },
];

function distanceMeters(
  aLat: number,
  aLng: number,
  bLat: number,
  bLng: number,
) {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}

const liveAssignmentStatuses = new Set<AssignmentStatus>([
  "offered",
  "accepted",
  "en_route",
  "on_scene",
]);
const responderEventTypes = new Set([
  "assignment.offered",
  "assignment.cancelled",
  "assignment.declined",
  "assignment.timed_out",
  "assignment.failed_offline",
]);

export class MemoryEngine {
  private readonly users = new Map<string, UserRecord>();
  private readonly usersByEmail = new Map<string, UserRecord>();
  private readonly incidentTypes = new Map<string, IncidentTypeRecord>();
  private readonly responders = new Map<string, ResponderRecord>();
  private readonly respondersByUser = new Map<string, ResponderRecord>();
  private readonly incidents = new Map<string, IncidentRecord>();
  private readonly incidentIdempotency = new Map<string, string>();
  private readonly assignments = new Map<string, AssignmentRecord>();
  private readonly offerIdempotency = new Map<
    string,
    { assignmentId: string; action: "accepted" | "declined" }
  >();
  private readonly incidentEvents: IncidentEventRecord[] = [];
  private readonly channelCursors = new Map<string, number>();
  private readonly channelEvents = new Map<string, SequencedEvent[]>();
  private readonly auditLog: AuditRecord[] = [];
  private readonly smsOutbox: SmsRecord[] = [];
  private readonly breadcrumbs: BreadcrumbRecord[] = [];
  private readonly callLogs = new Map<string, CallLogRecord>();
  private readonly refreshTokens = new Map<
    string,
    { userId: string; expiresAt: number }
  >();
  private readonly wsTickets = new Map<
    string,
    { actor: Actor; expiresAt: number }
  >();
  private readonly rateLimits = new Map<
    string,
    { count: number; resetAt: number }
  >();
  private readonly locationSeqs = new Map<string, number>();
  private readonly listeners = new Set<(event: WireEvent) => void>();
  private eventIdSeq = 0;
  private auditIdSeq = 0;
  private dummyHash = "";
  private locationsIngested = 0;
  private connectionCount = 0;

  constructor(readonly config: Config) {
    for (const type of INCIDENT_TYPES) {
      this.incidentTypes.set(type.code, {
        ...type,
        required_capabilities: [...type.required_capabilities],
        preferred_capabilities: [...type.preferred_capabilities],
      });
    }
  }

  async seed() {
    this.dummyHash = await hash(opaqueToken());
    const passwordHash = await hash(this.config.DEMO_PASSWORD);
    const counts: Record<Role, number> = {
      admin: 1,
      dispatcher: 2,
      requester: 5,
      responder: 20,
    };
    const kinds: readonly ResponderKind[] = ["ambulance", "fire", "police"];
    const capabilitySets: Record<ResponderKind, readonly string[]> = {
      ambulance: ["oxygen", "als"],
      fire: ["ladder", "rescue"],
      police: ["patrol"],
    };

    for (const [role, count] of Object.entries(counts) as [Role, number][]) {
      for (let index = 1; index <= count; index++) {
        const email = `${role}${index}@dispatch.example.test`;
        if (this.usersByEmail.has(email)) continue;
        const id = randomUUID();
        const user: UserRecord = {
          id,
          email,
          passwordHash,
          role,
          displayName: `Demo ${role} ${index}`,
        };
        this.users.set(id, user);
        this.usersByEmail.set(email, user);
        if (role === "responder") {
          const kind = kinds[(index - 1) % kinds.length] ?? "ambulance";
          const caps = capabilitySets[kind];
          const responderId = randomUUID();
          const inIbadan = index > 10;
          const offset = inIbadan ? index - 10 : index;
          const baseLat = inIbadan ? 7.385 : 6.45;
          const baseLng = inIbadan ? 3.895 : 3.39;
          const step = inIbadan ? 0.004 : 0.001;
          const responder: ResponderRecord = {
            id: responderId,
            user_id: id,
            unit_code: `${kind.toUpperCase()}-${index}`,
            kind,
            capabilities: index % 4 === 0 ? caps.slice(0, 1) : [...caps],
            status: "offline",
            conn_state: "disconnected",
            lat: baseLat + offset * step,
            lng: baseLng + offset * step,
            location_updated_at: new Date(),
            last_seen_at: null,
            last_completed_at: null,
            version: 0,
          };
          this.responders.set(responderId, responder);
          this.respondersByUser.set(id, responder);
        }
      }
    }
  }

  onEvent(listener: (event: WireEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setConnections(count: number) {
    this.connectionCount = count;
  }

  private emit(event: WireEvent) {
    for (const listener of this.listeners) listener(event);
  }

  private recordAudit(entry: {
    actor?: Actor;
    action: string;
    entity: string;
    id: string;
    correlationId: string;
    ip?: string;
    before?: unknown;
    after?: unknown;
  }) {
    this.auditLog.push({
      id: String(++this.auditIdSeq),
      actor_id: entry.actor?.id ?? null,
      actor_role: entry.actor?.role ?? null,
      action: entry.action,
      entity_type: entry.entity,
      entity_id: entry.id,
      before: entry.before ?? null,
      after: entry.after ?? null,
      ip: entry.ip ?? null,
      correlation_id: entry.correlationId,
      created_at: new Date().toISOString(),
    });
  }

  private recordIncidentEvent(
    incident: IncidentRecord,
    type: string,
    data: Record<string, unknown>,
    ctx: { actor?: Actor; correlationId: string; reason?: string },
  ) {
    incident.event_seq += 1;
    const seq = incident.event_seq;
    const record: IncidentEventRecord = {
      id: ++this.eventIdSeq,
      incident_id: incident.id,
      seq,
      type,
      payload: {
        ...data,
        reason: ctx.reason,
        correlationId: ctx.correlationId,
      },
      actor_id: ctx.actor?.id ?? null,
      created_at: new Date(),
      published_at: null,
    };
    this.incidentEvents.push(record);
    this.recordAudit({
      actor: ctx.actor,
      action: type,
      entity: "incident",
      id: incident.id,
      after: { ...data, reason: ctx.reason },
      correlationId: ctx.correlationId,
    });
  }

  relayOutbox() {
    const unpublished = this.incidentEvents.filter(
      (item) => item.published_at === null,
    );
    for (const row of unpublished) {
      const incidentChannel = `incident:${row.incident_id}`;
      const incidentEvent: SequencedEvent = {
        v: 1,
        ch: incidentChannel,
        seq: row.seq,
        type: row.type,
        ts: row.created_at.toISOString(),
        data: { ...row.payload, incidentId: row.incident_id },
      };
      const dispatchEvent = this.materializeChannelEvent(row, "dispatch:all");
      const messages: SequencedEvent[] = [incidentEvent, dispatchEvent];
      const responder = row.payload.responderId;
      if (typeof responder === "string" && responderEventTypes.has(row.type)) {
        messages.push(
          this.materializeChannelEvent(row, `responder:${responder}`),
        );
      }
      for (const message of messages) this.emit(message);
      row.published_at = new Date();
    }
    return unpublished.length;
  }

  private materializeChannelEvent(
    row: IncidentEventRecord,
    channel: string,
  ): SequencedEvent {
    const nextSeq = (this.channelCursors.get(channel) ?? 0) + 1;
    this.channelCursors.set(channel, nextSeq);
    const event: SequencedEvent = {
      v: 1,
      ch: channel,
      seq: nextSeq,
      type: row.type,
      ts: row.created_at.toISOString(),
      data: { ...row.payload, incidentId: row.incident_id },
    };
    const list = this.channelEvents.get(channel) ?? [];
    list.push(event);
    this.channelEvents.set(channel, list);
    return event;
  }

  readReplay(ch: string, after: number, limit: number): SequencedEvent[] {
    if (ch.startsWith("incident:")) {
      const id = ch.slice(9);
      return this.incidentEvents
        .filter((e) => e.incident_id === id && e.seq > after)
        .sort((a, b) => a.seq - b.seq)
        .slice(0, limit)
        .map((row) => ({
          v: 1,
          ch,
          seq: row.seq,
          type: row.type,
          ts: row.created_at.toISOString(),
          data: { ...row.payload, incidentId: row.incident_id },
        }));
    }
    const list = this.channelEvents.get(ch) ?? [];
    return list.filter((e) => e.seq > after).slice(0, limit);
  }

  channelCursor(ch: string): number {
    if (ch.startsWith("incident:")) {
      return this.incidents.get(ch.slice(9))?.event_seq ?? 0;
    }
    return this.channelCursors.get(ch) ?? 0;
  }

  canSubscribe(actor: Actor, ch: string, unitId?: string): boolean {
    if (ch === "dispatch:all") {
      return actor.role === "dispatcher" || actor.role === "admin";
    }
    if (ch.startsWith("responder:")) {
      return actor.role === "responder" && ch === `responder:${unitId}`;
    }
    if (actor.role === "dispatcher" || actor.role === "admin") return true;
    const incidentId = ch.slice(9);
    if (actor.role === "requester") {
      return this.incidents.get(incidentId)?.requester_id === actor.id;
    }
    const incident = this.incidents.get(incidentId);
    if (!incident?.current_assignment_id) return false;
    const assignment = this.assignments.get(incident.current_assignment_id);
    return (
      assignment !== undefined &&
      assignment.responder_id === unitId &&
      ["accepted", "en_route", "on_scene"].includes(assignment.status)
    );
  }

  getUnitIdForUser(userId: string): string | undefined {
    return this.respondersByUser.get(userId)?.id;
  }

  /**
   * Voice-call authorization: only once matched (assignment accepted /
   * en route / on scene). Returns the callee user ids for the role
   * (dispatcher = every dispatcher account; online filtering is the
   * gateway's job) or null when the call is not allowed.
   */
  callTargets(
    actor: Actor,
    frame: CallFrame,
  ): { userIds: string[]; calleeName: string } | null {
    const incident = this.incidents.get(frame.incidentId);
    if (!incident?.current_assignment_id) return null;
    const assignment = this.assignments.get(incident.current_assignment_id);
    if (
      !assignment ||
      !["accepted", "en_route", "on_scene"].includes(assignment.status)
    )
      return null;
    const unit = this.responders.get(assignment.responder_id);
    if (!unit) return null;
    const parties: Record<CallRole, string> = {
      requester: incident.requester_id,
      responder: unit.user_id,
    } as Record<CallRole, string>;
    const callerIsParty =
      actor.id === parties.requester ||
      actor.id === parties.responder ||
      actor.role === "dispatcher";
    if (!callerIsParty || actor.role === "admin") return null;
    if (frame.toRole === actor.role) return null;
    if (frame.toRole === "dispatcher") {
      const dispatchers = [...this.users.values()].filter(
        (u) => u.role === "dispatcher",
      );
      const ids = frame.toUserId
        ? dispatchers.filter((u) => u.id === frame.toUserId).map((u) => u.id)
        : dispatchers.map((u) => u.id);
      return ids.length
        ? { userIds: ids, calleeName: "Dispatch desk" }
        : null;
    }
    const calleeId = parties[frame.toRole];
    if (frame.toUserId && frame.toUserId !== calleeId) return null;
    const callee = this.users.get(calleeId);
    return {
      userIds: [calleeId],
      calleeName:
        frame.toRole === "responder"
          ? `${callee?.displayName ?? "Responder"} · ${unit.unit_code}`
          : (callee?.displayName ?? "Requester"),
    };
  }

  /** Record/update the call log from a relayed signal. */
  recordCallSignal(
    actor: Actor,
    frame: CallFrame,
    calleeName: string,
    calleeId: string | null,
  ) {
    const now = new Date();
    const existing = this.callLogs.get(frame.callId);
    if (frame.signal.kind === "invite" && !existing) {
      this.callLogs.set(frame.callId, {
        id: frame.callId,
        incident_id: frame.incidentId,
        caller_id: actor.id,
        caller_name: actor.displayName,
        caller_role: actor.role as CallRole,
        callee_id: calleeId,
        callee_name: calleeName,
        callee_role: frame.toRole,
        status: "ringing",
        started_at: now,
        answered_at: null,
        ended_at: null,
        duration_seconds: null,
      });
      return;
    }
    if (!existing || existing.ended_at) return;
    if (frame.signal.kind === "accept") {
      existing.status = "answered";
      existing.answered_at = now;
      if (!existing.callee_id) {
        existing.callee_id = actor.id;
        existing.callee_name = actor.displayName;
      }
    } else if (frame.signal.kind === "decline") {
      existing.status = "declined";
      existing.ended_at = now;
      existing.duration_seconds = 0;
    } else if (frame.signal.kind === "end") {
      existing.ended_at = now;
      existing.status = existing.answered_at ? "completed" : "missed";
      existing.duration_seconds = existing.answered_at
        ? Math.max(
            0,
            Math.round((now.getTime() - existing.answered_at.getTime()) / 1000),
          )
        : 0;
    }
  }

  callLogFor(actor: Actor, incidentId: string) {
    const incident = this.incidents.get(incidentId);
    if (!incident) return null;
    const unit = incident.current_assignment_id
      ? this.responders.get(
          this.assignments.get(incident.current_assignment_id)?.responder_id ??
            "",
        )
      : undefined;
    const allowed =
      actor.role === "dispatcher" ||
      actor.role === "admin" ||
      incident.requester_id === actor.id ||
      unit?.user_id === actor.id;
    if (!allowed) return null;
    return [...this.callLogs.values()]
      .filter((c) => c.incident_id === incidentId)
      .sort((a, b) => b.started_at.getTime() - a.started_at.getTime())
      .map((c) => ({
        id: c.id,
        callerName: c.caller_name,
        callerRole: c.caller_role,
        calleeName: c.callee_name,
        calleeRole: c.callee_role,
        status: c.status,
        startedAt: c.started_at.toISOString(),
        durationSeconds: c.duration_seconds,
      }));
  }

  heartbeat(unitId: string) {
    const unit = this.responders.get(unitId);
    if (!unit) return;
    unit.last_seen_at = new Date();
    unit.conn_state = "connected";
  }

  ingestLocation(unitId: string, frame: LocationFrame) {
    this.locationsIngested += 1;
    const prev = this.locationSeqs.get(unitId);
    const unit = this.responders.get(unitId);
    if (!unit) return;
    this.heartbeat(unitId);
    if (prev !== undefined && prev >= frame.locSeq) return;
    this.locationSeqs.set(unitId, frame.locSeq);
    unit.lat = frame.lat;
    unit.lng = frame.lng;
    unit.location_updated_at = new Date();

    const activeAssignment = [...this.assignments.values()].find((a) => {
      if (a.responder_id !== unitId) return false;
      if (!["accepted", "en_route", "on_scene"].includes(a.status)) return false;
      const inc = this.incidents.get(a.incident_id);
      return inc?.current_assignment_id === a.id;
    });
    if (activeAssignment) {
      const tenSecondsAgo = Date.now() - 10_000;
      const recent = this.breadcrumbs.some(
        (b) =>
          b.incident_id === activeAssignment.incident_id &&
          b.responder_id === unitId &&
          b.recorded_at.getTime() > tenSecondsAgo,
      );
      if (!recent) {
        this.breadcrumbs.push({
          responder_id: unitId,
          incident_id: activeAssignment.incident_id,
          lat: frame.lat,
          lng: frame.lng,
          recorded_at: new Date(),
        });
      }
    }
    const base = {
      v: 1 as const,
      type: "location" as const,
      ts: new Date().toISOString(),
      locSeq: frame.locSeq,
      data: {
        responderId: unitId,
        lat: frame.lat,
        lng: frame.lng,
        heading: frame.heading,
        speed: frame.speed,
        accuracy: frame.accuracy,
      },
    };
    const channels = activeAssignment
      ? [
          "dispatch:all",
          `responder:${unitId}`,
          `incident:${activeAssignment.incident_id}`,
        ]
      : ["dispatch:all", `responder:${unitId}`];
    for (const ch of channels) this.emit({ ...base, ch });
  }

  issueTicket(session: { actor: Actor; expiresAt: number }) {
    const ticket = opaqueToken();
    const expiresIn = Math.min(
      30,
      session.expiresAt - Math.floor(Date.now() / 1000),
    );
    if (expiresIn <= 0) throw new Error("Access token expired");
    this.wsTickets.set(digest(ticket), {
      actor: session.actor,
      expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
    });
    return { ticket, expiresIn };
  }

  redeemTicket(ticket: string) {
    const key = digest(ticket);
    const data = this.wsTickets.get(key);
    this.wsTickets.delete(key);
    if (!data) return null;
    return data.expiresAt > Date.now() / 1000 ? data : null;
  }

  private setIncidentState(
    incident: IncidentRecord,
    next: IncidentStatus,
    assignmentId: string | null,
  ) {
    const now = new Date();
    incident.status = next;
    incident.current_assignment_id = assignmentId;
    incident.updated_at = now;
    if (next === "resolved") incident.resolved_at = now;
    if (next === "unmatched") {
      incident.next_match_at = new Date(now.getTime() + 10_000);
      incident.unmatched_since ??= now;
    } else {
      incident.next_match_at = null;
    }
  }

  private releaseResponder(
    responderId: string,
    from: "reserved" | "busy",
    completed = false,
  ) {
    const unit = this.responders.get(responderId);
    if (!unit || unit.status !== from) {
      throw new CommandFailure(
        409,
        "STATE_CONFLICT",
        "Action conflicts with current state",
        from,
      );
    }
    unit.status =
      unit.conn_state === "disconnected" ? "offline" : "available";
    unit.version += 1;
    if (completed) unit.last_completed_at = new Date();
  }

  private reserveResponder(responderId: string, version?: number): boolean {
    const unit = this.responders.get(responderId);
    if (!unit) return false;
    if (unit.status !== "available" || unit.conn_state !== "connected")
      return false;
    if (
      !unit.last_seen_at ||
      unit.last_seen_at.getTime() <=
        Date.now() - this.config.HEARTBEAT_DEGRADED_SECONDS * 1000
    ) {
      return false;
    }
    if (version !== undefined && unit.version !== version) return false;
    unit.status = "reserved";
    unit.version += 1;
    return true;
  }

  private createOffer(
    incident: IncidentRecord,
    responderId: string,
    seconds: number,
    ctx: { actor?: Actor; correlationId: string; reason?: string },
    scoreInfo?: { score: number; distanceM: number; breakdown: object },
    top: readonly object[] = [],
  ) {
    const attemptNo =
      [...this.assignments.values()].filter(
        (a) => a.incident_id === incident.id,
      ).length + 1;
    const now = new Date();
    const assignment: AssignmentRecord = {
      id: randomUUID(),
      incident_id: incident.id,
      responder_id: responderId,
      status: "offered",
      attempt_no: attemptNo,
      score: scoreInfo ? Number(scoreInfo.score.toFixed(2)) : null,
      distance_m: scoreInfo ? Number(scoreInfo.distanceM.toFixed(1)) : null,
      score_breakdown: scoreInfo?.breakdown ?? null,
      offered_at: now,
      expires_at: new Date(now.getTime() + seconds * 1000),
      responded_at: null,
      decline_reason: null,
    };
    this.assignments.set(assignment.id, assignment);
    this.setIncidentState(incident, "offered", assignment.id);
    this.recordIncidentEvent(
      incident,
      "assignment.offered",
      {
        status: "offered",
        assignmentId: assignment.id,
        responderId,
        expiresAt: assignment.expires_at.toISOString(),
        top,
      },
      ctx,
    );
    this.relayOutbox();
    return assignment;
  }

  matchIncident(incidentId: string) {
    const incident = this.incidents.get(incidentId);
    if (!incident) return null;
    if (
      !["pending", "matching", "unmatched"].includes(incident.status) ||
      incident.escalated_at
    ) {
      return null;
    }
    const ctx = { correlationId: randomUUID() };
    const now = Date.now();
    if (
      incident.status === "unmatched" &&
      (!incident.next_match_at || incident.next_match_at.getTime() > now)
    ) {
      return null;
    }
    if (incident.status !== "matching") {
      this.setIncidentState(incident, "matching", null);
      this.recordIncidentEvent(
        incident,
        "incident.matching",
        { status: "matching" },
        ctx,
      );
    }
    const spec = this.incidentTypes.get(incident.type_code);
    if (!spec) throw new Error("Incident type configuration missing");

    const excluded = new Set(
      [...this.assignments.values()]
        .filter(
          (a) =>
            a.incident_id === incident.id &&
            ["declined", "timed_out", "failed_offline"].includes(a.status),
        )
        .map((a) => a.responder_id),
    );

    const eligibleAtRadius = (radius: number) => {
      const results = [];
      for (const unit of this.responders.values()) {
        if (excluded.has(unit.id)) continue;
        if (unit.kind !== spec.responder_kind) continue;
        if (unit.status !== "available" || unit.conn_state !== "connected")
          continue;
        if (
          !unit.last_seen_at ||
          unit.last_seen_at.getTime() <=
            now - this.config.HEARTBEAT_DEGRADED_SECONDS * 1000
        ) {
          continue;
        }
        if (
          unit.lat === null ||
          unit.lng === null ||
          !unit.location_updated_at
        ) {
          continue;
        }
        if (!hasCapabilities(unit.capabilities, spec.required_capabilities))
          continue;
        const distanceM = distanceMeters(
          incident.lat,
          incident.lng,
          unit.lat,
          unit.lng,
        );
        if (distanceM > radius) continue;
        const locationAgeS = Math.max(
          0,
          (now - unit.location_updated_at.getTime()) / 1000,
        );
        const idleMinutes = unit.last_completed_at
          ? Math.max(0, (now - unit.last_completed_at.getTime()) / 60_000)
          : 30;
        results.push({
          id: unit.id,
          capabilities: unit.capabilities,
          distanceM,
          locationAgeS,
          idleMinutes,
        });
      }
      return results
        .sort((a, b) => a.distanceM - b.distanceM)
        .slice(0, 50);
    };

    let selectedRadius = 50000;
    let candidates = [] as ReturnType<typeof eligibleAtRadius>;
    for (const r of radii) {
      candidates = eligibleAtRadius(r);
      selectedRadius = r;
      if (candidates.length >= 5) break;
    }

    const ranked = candidates
      .map((c) => ({
        ...c,
        ...scoreCandidate(
          c,
          spec.preferred_capabilities,
          selectedRadius,
          incident.severity,
        ),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.distanceM - b.distanceM ||
          b.idleMinutes - a.idleMinutes ||
          a.id.localeCompare(b.id),
      );

    for (const candidate of ranked) {
      if (this.reserveResponder(candidate.id)) {
        incident.unmatched_since = null;
        return this.createOffer(
          incident,
          candidate.id,
          this.config.OFFER_TIMEOUT_SECONDS,
          ctx,
          candidate,
          ranked.slice(0, 5),
        );
      }
    }

    this.setIncidentState(incident, "unmatched", null);
    this.recordIncidentEvent(
      incident,
      "incident.unmatched",
      { status: "unmatched" },
      ctx,
    );
    if (
      !incident.escalated_at &&
      incident.unmatched_since &&
      incident.unmatched_since.getTime() <= now - 120_000
    ) {
      incident.escalated_at = new Date(now);
      incident.next_match_at = null;
      this.recordIncidentEvent(
        incident,
        "incident.escalated",
        { status: "unmatched" },
        ctx,
      );
    }
    this.relayOutbox();
    return null;
  }

  private changeOffer(
    assignmentId: string,
    mode: "accepted" | "declined" | "timed_out",
    ctx: { actor?: Actor; correlationId: string; reason?: string },
    key?: string,
  ) {
    const assignment = this.assignments.get(assignmentId);
    if (!assignment)
      throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
    const incident = this.incidents.get(assignment.incident_id);
    if (!incident)
      throw new CommandFailure(404, "NOT_FOUND", "Resource not found");

    const unit = this.responders.get(assignment.responder_id);
    if (ctx.actor && unit?.user_id !== ctx.actor.id) {
      throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
    }

    if (ctx.actor && key && (mode === "accepted" || mode === "declined")) {
      const idemKey = `${ctx.actor.id}:${key}`;
      const saved = this.offerIdempotency.get(idemKey);
      if (saved) {
        if (saved.assignmentId !== assignmentId || saved.action !== mode) {
          throw new CommandFailure(
            409,
            "STATE_CONFLICT",
            "Action conflicts with current state",
            assignment.status,
          );
        }
        return {
          assignmentId,
          incidentId: incident.id,
          status: mode,
          replayed: true,
        };
      }
      this.offerIdempotency.set(idemKey, { assignmentId, action: mode });
    }

    const now = new Date();
    const expired = assignment.expires_at.getTime() <= now.getTime();
    if (
      assignment.status !== "offered" ||
      (mode === "timed_out" ? !expired : expired) ||
      incident.status !== "offered" ||
      incident.current_assignment_id !== assignmentId
    ) {
      throw new CommandFailure(
        409,
        "STATE_CONFLICT",
        "Action conflicts with current state",
        assignment.status,
      );
    }

    assignment.status = mode;
    assignment.responded_at = now;
    assignment.decline_reason = ctx.reason ?? null;

    if (mode === "accepted") {
      if (!unit || unit.status !== "reserved") {
        throw new CommandFailure(
          409,
          "STATE_CONFLICT",
          "Action conflicts with current state",
          assignment.status,
        );
      }
      unit.status = "busy";
      unit.version += 1;
      this.setIncidentState(incident, "assigned", assignmentId);
    } else {
      this.releaseResponder(assignment.responder_id, "reserved");
      this.setIncidentState(incident, "matching", null);
    }

    this.recordIncidentEvent(
      incident,
      `assignment.${mode}`,
      {
        assignmentId,
        responderId: assignment.responder_id,
        status: incident.status,
      },
      ctx,
    );
    this.relayOutbox();

    if (mode !== "accepted") {
      this.matchIncident(incident.id);
    }

    return {
      assignmentId,
      incidentId: incident.id,
      status: mode,
      replayed: false,
    };
  }

  private queueSms(
    unit: ResponderRecord,
    incidentId: string,
    assignment: AssignmentRecord,
    kind: "offer" | "check_in",
    correlationId: string,
  ) {
    const duplicate = this.smsOutbox.some(
      (s) => s.assignment_id === assignment.id && s.kind === kind,
    );
    if (duplicate) return;
    if (
      kind === "offer" &&
      assignment.expires_at.getTime() <= Date.now()
    ) {
      return;
    }
    const token = createSmsToken(this.config.SMS_SIGNING_SECRET);
    const link = `/sms/r/${token.token}`;
    const body =
      kind === "offer"
        ? `Simulated dispatch offer. Respond at ${link}`
        : "Simulated dispatch check-in. Reconnect to the responder terminal.";
    this.smsOutbox.push({
      id: randomUUID(),
      responder_id: unit.id,
      incident_id: incidentId,
      assignment_id: assignment.id,
      body: encryptSms(body, this.config.SMS_SIGNING_SECRET),
      token_hash: token.hash,
      status: "queued",
      kind,
      created_at: new Date(),
      expires_at: kind === "offer" ? assignment.expires_at : null,
      sent_at: null,
    });
    const incident = this.incidents.get(incidentId);
    if (incident) {
      this.recordIncidentEvent(
        incident,
        "sms.queued",
        { responderId: unit.id, kind },
        { correlationId },
      );
      this.relayOutbox();
    }
  }

  tickRecovery() {
    const now = Date.now();
    for (const assignment of this.assignments.values()) {
      if (
        assignment.status === "offered" &&
        assignment.expires_at.getTime() <= now
      ) {
        try {
          this.changeOffer(assignment.id, "timed_out", {
            correlationId: randomUUID(),
          });
        } catch {
          // Ignore races on already-resolved offers
        }
      }
    }
    const dueIncidents = [...this.incidents.values()]
      .filter(
        (i) =>
          i.status === "pending" ||
          i.status === "matching" ||
          (i.status === "unmatched" &&
            i.next_match_at &&
            i.next_match_at.getTime() <= now),
      )
      .sort(
        (a, b) =>
          b.severity - a.severity ||
          a.created_at.getTime() - b.created_at.getTime(),
      )
      .slice(0, 100);
    for (const incident of dueIncidents) {
      this.matchIncident(incident.id);
    }

    for (const sms of this.smsOutbox) {
      if (
        (sms.status === "queued" || sms.status === "sent") &&
        sms.expires_at &&
        sms.expires_at.getTime() <= now
      ) {
        sms.status = "expired";
      } else if (sms.status === "queued") {
        sms.status = "sent";
        sms.sent_at = new Date();
        this.recordAudit({
          action: "sms.sent",
          entity: "sms",
          id: sms.id,
          correlationId: randomUUID(),
        });
      }
    }
    this.relayOutbox();
  }

  tickWatchdog() {
    const now = Date.now();
    for (const unit of this.responders.values()) {
      if (!unit.last_seen_at) continue;
      if (unit.conn_state === "disconnected" && unit.status === "offline")
        continue;
      const age = (now - unit.last_seen_at.getTime()) / 1000;
      if (age < this.config.HEARTBEAT_DEGRADED_SECONDS) continue;

      const assignment = [...this.assignments.values()].find(
        (a) =>
          a.responder_id === unit.id && liveAssignmentStatuses.has(a.status),
      );
      const incident = assignment
        ? this.incidents.get(assignment.incident_id)
        : undefined;
      if (
        assignment &&
        (!incident || incident.current_assignment_id !== assignment.id)
      ) {
        continue;
      }

      const correlationId = randomUUID();
      if (unit.conn_state === "connected") {
        unit.conn_state = "degraded";
        unit.version += 1;
        this.recordAudit({
          action: "responder.degraded",
          entity: "responder",
          id: unit.id,
          correlationId,
        });
      }

      if (assignment?.status === "offered" && incident) {
        this.queueSms(unit, incident.id, assignment, "offer", correlationId);
        continue;
      }
      if (
        assignment &&
        incident &&
        age >= this.config.HEARTBEAT_CHECK_IN_SECONDS
      ) {
        this.queueSms(
          unit,
          incident.id,
          assignment,
          "check_in",
          correlationId,
        );
      }

      if (age < this.config.HEARTBEAT_OFFLINE_SECONDS) continue;

      if (assignment && incident) {
        if (["accepted", "en_route", "on_scene"].includes(assignment.status)) {
          assignment.status = "failed_offline";
          assignment.responded_at = new Date();
          this.setIncidentState(incident, "matching", null);
          this.recordIncidentEvent(
            incident,
            "assignment.failed_offline",
            {
              responderId: unit.id,
              assignmentId: assignment.id,
              status: "matching",
              standDown: true,
            },
            { correlationId },
          );
          this.relayOutbox();
        } else {
          continue;
        }
      }

      if (unit.conn_state !== "disconnected" || unit.status !== "offline") {
        unit.conn_state = "disconnected";
        unit.status = "offline";
        unit.version += 1;
        this.recordAudit({
          action: "responder.offline",
          entity: "responder",
          id: unit.id,
          correlationId,
        });
      }
    }
  }

  registerRoutes(app: FastifyInstance) {
    const loginSchema = z.object({
      email: z.email().max(254),
      password: z.string().min(1).max(128),
    });
    const refreshSchema = z.object({
      refreshToken: z
        .string()
        .regex(/^[A-Za-z0-9_-]{43}$/)
        .optional(),
    });
    const identifier = z.object({ id: z.uuid() });
    const idempotency = z.string().trim().min(1).max(200);
    const reason = z.string().trim().min(1).max(500);
    const statuses = z.enum([
      "pending",
      "matching",
      "offered",
      "assigned",
      "en_route",
      "on_scene",
      "resolved",
      "cancelled",
      "unmatched",
    ]);

    app.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string" },
      (_request, body, done) => {
        if (typeof body !== "string")
          return done(new Error("Form body invalid"));
        return done(null, Object.fromEntries(new URLSearchParams(body)));
      },
    );

    app.setErrorHandler((error, request, reply) => {
      if (error instanceof CommandFailure) {
        return reply.code(error.statusCode).send({
          error: {
            code: error.code,
            message: error.message,
            currentState: error.currentState,
          },
        });
      }
      if (error instanceof SmsError) {
        return reply
          .code(error.statusCode)
          .send({ error: { message: error.message } });
      }
      if (error instanceof ApiError) {
        return reply
          .code(error.statusCode)
          .send({ error: { code: error.code, message: error.message } });
      }
      if (error instanceof z.ZodError) {
        return reply
          .code(422)
          .send({ error: { code: "INVALID_INPUT", message: "Invalid request" } });
      }
      request.log.error({ err: error }, "API request failed");
      return reply.code(500).send({
        error: { code: "INTERNAL_ERROR", message: "Unexpected server error" },
      });
    });

    app.get("/healthz", async () => ({ status: "ok", service: "edltp" }));
    app.get("/readyz", async () => ({ status: "ready", service: "edltp" }));

    const rateLimit = async (request: FastifyRequest) => {
      const route = request.routeOptions.url ?? "";
      const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        request.ip,
      );
      const demo =
        local &&
        validSimulation(
          this.config.JWT_SECRET,
          route,
          request.headers["x-edltp-simulation"],
        );
      const scope = demo ? "simulation" : request.ip;
      const key = `${scope}:${route}`;
      const now = Date.now();
      const entry = this.rateLimits.get(key);
      if (!entry || entry.resetAt <= now) {
        this.rateLimits.set(key, { count: 1, resetAt: now + 60_000 });
        return;
      }
      entry.count += 1;
      if (entry.count > (demo ? 1200 : 60)) {
        throw new ApiError(429, "RATE_LIMITED", "Retry in one minute");
      }
    };

    const authResponse = async (
      request: FastifyRequest,
      reply: { header(name: string, value: string): unknown },
      actor: Actor,
      refreshToken: string,
    ) => {
      const cookieSession = wantsCookieSession(request.headers);
      if (cookieSession)
        reply.header(
          "set-cookie",
          refreshCookie(
            refreshToken,
            refreshSeconds,
            isSecureRequest(request.headers, request.protocol),
          ),
        );
      return {
        actor,
        ...(cookieSession ? {} : { refreshToken }),
        accessToken: await signAccess(actor, this.config.JWT_SECRET),
        expiresIn: accessSeconds,
      };
    };
    const presentedRefreshToken = (request: FastifyRequest) => {
      const { refreshToken } = refreshSchema.parse(request.body ?? {});
      if (refreshToken) return refreshToken;
      if (!isSameOrigin(request.headers))
        throw new ApiError(403, "FORBIDDEN", "Cross-origin request rejected");
      const cookie = refreshCookieValue(request.headers);
      if (!cookie)
        throw new ApiError(
          401,
          "INVALID_REFRESH",
          "Refresh token is expired or revoked",
        );
      return cookie;
    };

    app.post("/auth/login", { preHandler: rateLimit }, async (request, reply) => {
      const { email, password } = loginSchema.parse(request.body);
      const user = this.usersByEmail.get(email.toLowerCase());
      const valid = await verify(user?.passwordHash ?? this.dummyHash, password);
      if (!valid || !user) {
        throw new ApiError(
          401,
          "INVALID_CREDENTIALS",
          "Invalid email or password",
        );
      }
      const actor = actorSchema.parse(user);
      const refreshToken = opaqueToken();
      this.refreshTokens.set(digest(refreshToken), {
        userId: actor.id,
        expiresAt: Date.now() + refreshSeconds * 1000,
      });
      return authResponse(request, reply, actor, refreshToken);
    });

    app.post("/auth/refresh", { preHandler: rateLimit }, async (request, reply) => {
      const refreshToken = presentedRefreshToken(request);
      const hashed = digest(refreshToken);
      const existing = this.refreshTokens.get(hashed);
      this.refreshTokens.delete(hashed);
      if (!existing || existing.expiresAt <= Date.now()) {
        throw new ApiError(
          401,
          "INVALID_REFRESH",
          "Refresh token is expired or revoked",
        );
      }
      const user = this.users.get(existing.userId);
      if (!user) {
        throw new ApiError(
          401,
          "INVALID_REFRESH",
          "Refresh token is expired or revoked",
        );
      }
      const actor = actorSchema.parse(user);
      const next = opaqueToken();
      this.refreshTokens.set(digest(next), {
        userId: actor.id,
        expiresAt: Date.now() + refreshSeconds * 1000,
      });
      return authResponse(request, reply, actor, next);
    });

    app.post(
      "/auth/logout",
      { preHandler: rateLimit },
      async (request, reply) => {
        const { refreshToken: bodyToken } = refreshSchema.parse(
          request.body ?? {},
        );
        if (!bodyToken && !isSameOrigin(request.headers))
          throw new ApiError(403, "FORBIDDEN", "Cross-origin request rejected");
        const refreshToken = bodyToken ?? refreshCookieValue(request.headers);
        if (refreshToken) this.refreshTokens.delete(digest(refreshToken));
        return reply
          .header(
            "set-cookie",
            clearedRefreshCookie(
              isSecureRequest(request.headers, request.protocol),
            ),
          )
          .code(204)
          .send();
      },
    );

    app.post("/auth/ws-ticket", { preHandler: rateLimit }, async (request) => {
      const session = await authenticate(request, this.config.JWT_SECRET);
      return this.issueTicket(session);
    });

    app.get("/calls/ice", async (request) => {
      await authenticate(request, this.config.JWT_SECRET);
      return { iceServers: iceServers(this.config) };
    });

    app.get("/calls", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      const { incidentId } = z
        .object({ incidentId: z.uuid() })
        .parse(request.query);
      const calls = this.callLogFor(actor, incidentId);
      if (!calls) throw new ApiError(403, "FORBIDDEN", "Call log unavailable");
      return { calls };
    });

    app.get("/coverage", async () => ({
      states: NIGERIA_STATE_COUNT,
      lgas: NIGERIA_LGA_COUNT,
      coverage: NIGERIA_STATES.map((state) => ({
        id: state.id,
        name: state.name,
        capital: state.capital,
        region: state.region,
        lat: state.lat,
        lng: state.lng,
        lgaCount: state.lgas.length,
        lgas: state.lgas,
        hospitals: hospitalsForState(state.id),
      })),
    }));

    app.get("/incident-types", async (request) => {
      await authenticate(request, this.config.JWT_SECRET);
      return {
        types: [...this.incidentTypes.values()]
          .sort((a, b) => a.code.localeCompare(b.code))
          .map(({ code, label, default_severity }) => ({
            code,
            label,
            default_severity,
          })),
      };
    });

    app.get("/geo/search", async (request) => {
      await authenticate(request, this.config.JWT_SECRET);
      const { q, lat, lng } = z
        .object({
          q: z.string().trim().min(2).max(200),
          lat: z.coerce.number().min(-90).max(90).optional(),
          lng: z.coerce.number().min(-180).max(180).optional(),
        })
        .parse(request.query);
      const bias =
        lat !== undefined && lng !== undefined ? { lat, lng } : undefined;
      return { results: await searchPlaces(q, bias) };
    });

    app.get("/geo/reverse", async (request) => {
      await authenticate(request, this.config.JWT_SECRET);
      const { lat, lng } = z
        .object({
          lat: z.coerce.number().min(-90).max(90),
          lng: z.coerce.number().min(-180).max(180),
        })
        .parse(request.query);
      return reverseGeocode(lat, lng);
    });

    app.get("/geo/route", async (request) => {
      await authenticate(request, this.config.JWT_SECRET);
      const { fromLat, fromLng, toLat, toLng } = z
        .object({
          fromLat: z.coerce.number().min(-90).max(90),
          fromLng: z.coerce.number().min(-180).max(180),
          toLat: z.coerce.number().min(-90).max(90),
          toLng: z.coerce.number().min(-180).max(180),
        })
        .parse(request.query);
      return {
        routes: await computeRoadRoutes(
          { lat: fromLat, lng: fromLng },
          { lat: toLat, lng: toLng },
        ),
      };
    });

    app.get("/geo/tile/:z/:x/:y", async (request, reply) => {
      const { z: zoom, x, y } = z
        .object({
          z: z.coerce.number().int().min(0).max(19),
          x: z.coerce.number().int().min(0),
          y: z.coerce.number().int().min(0),
        })
        .parse(request.params);
      const tile = await fetchMapTile(zoom, x, y);
      if (!tile) return reply.code(404).send();
      return reply
        .header("cache-control", "public, max-age=86400")
        .type(tile.type)
        .send(Buffer.from(tile.data));
    });

    app.get("/incidents/mine", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "requester");
      const rows = [...this.incidents.values()]
        .filter((i) => i.requester_id === actor.id)
        .sort((a, b) => {
          const aDone = a.status === "resolved" || a.status === "cancelled";
          const bDone = b.status === "resolved" || b.status === "cancelled";
          if (aDone !== bDone) return aDone ? 1 : -1;
          return b.created_at.getTime() - a.created_at.getTime();
        })
        .slice(0, 25)
        .map((i) => ({
          id: i.id,
          type_code: i.type_code,
          status: i.status,
          severity: i.severity,
          event_seq: i.event_seq,
          created_at: i.created_at.toISOString(),
          state_id: i.state_id,
          lga: i.lga,
        }));
      return { incidents: rows };
    });

    app.post("/incidents", async (request, reply) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "requester", "dispatcher", "admin");
      const input = coordinates
        .extend({
          typeCode: z.string().min(1).max(80),
          severity: z.number().int().min(1).max(3).optional(),
          requesterId: z.uuid().optional(),
          note: z.string().trim().max(500).optional(),
          stateId: z.string().trim().max(60).optional(),
          lga: z.string().trim().max(80).optional(),
        })
        .parse(request.body);
      if (
        (input.stateId || input.lga) &&
        !isValidArea(input.stateId, input.lga)
      ) {
        throw new CommandFailure(
          422,
          "INVALID_AREA",
          "State and LGA must match a Nigerian state and one of its LGAs",
        );
      }
      if (
        actor.role === "requester" &&
        input.requesterId &&
        input.requesterId !== actor.id
      ) {
        throw new ApiError(
          403,
          "FORBIDDEN",
          "Cannot create an incident on behalf of another requester",
        );
      }
      const requesterId =
        actor.role === "requester"
          ? actor.id
          : z.uuid().parse(input.requesterId);
      const key = idempotency.parse(request.headers["idempotency-key"]);
      const idemKey = `${requesterId}:${key}`;
      const existingId = this.incidentIdempotency.get(idemKey);
      if (existingId) {
        const existing = this.incidents.get(existingId);
        if (existing) {
          return reply.code(200).send({
            id: existing.id,
            status: existing.status,
            severity: existing.severity,
            created: false,
          });
        }
      }
      const spec = this.incidentTypes.get(input.typeCode);
      const requester = this.users.get(requesterId);
      if (!spec || !requester || requester.role !== "requester") {
        throw new CommandFailure(
          422,
          "INVALID_INCIDENT",
          "Unknown incident type or requester",
        );
      }
      const now = new Date();
      const incident: IncidentRecord = {
        id: randomUUID(),
        requester_id: requesterId,
        state_id: input.stateId ?? null,
        lga: input.lga ?? null,
        type_code: spec.code,
        severity: input.severity ?? spec.default_severity,
        note: input.note ?? null,
        lat: input.lat,
        lng: input.lng,
        status: "pending",
        current_assignment_id: null,
        event_seq: 0,
        idempotency_key: key,
        created_at: now,
        updated_at: now,
        resolved_at: null,
        unmatched_since: null,
        next_match_at: null,
        escalated_at: null,
      };
      this.incidents.set(incident.id, incident);
      this.incidentIdempotency.set(idemKey, incident.id);
      this.recordIncidentEvent(
        incident,
        "incident.created",
        {
          status: incident.status,
          severity: incident.severity,
          typeCode: incident.type_code,
          stateId: incident.state_id,
          lga: incident.lga,
        },
        { actor, correlationId: request.id },
      );
      this.relayOutbox();
      this.matchIncident(incident.id);
      return reply.code(201).send({
        id: incident.id,
        status: incident.status,
        severity: incident.severity,
        created: true,
      });
    });

    app.get("/incidents", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const filter = z
        .object({
          status: statuses.optional(),
          typeCode: z.string().max(80).optional(),
          severity: z.coerce.number().int().min(1).max(3).optional(),
          stateId: z.string().max(60).optional(),
          lga: z.string().max(80).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
          offset: z.coerce.number().int().nonnegative().default(0),
        })
        .parse(request.query);
      const rows = [...this.incidents.values()]
        .filter(
          (i) =>
            (!filter.status || i.status === filter.status) &&
            (!filter.typeCode || i.type_code === filter.typeCode) &&
            (!filter.severity || i.severity === filter.severity) &&
            (!filter.stateId || i.state_id === filter.stateId) &&
            (!filter.lga || i.lga === filter.lga),
        )
        .sort(
          (a, b) =>
            b.created_at.getTime() - a.created_at.getTime() ||
            b.id.localeCompare(a.id),
        )
        .slice(filter.offset, filter.offset + filter.limit)
        .map((i) => ({
          id: i.id,
          type_code: i.type_code,
          severity: i.severity,
          status: i.status,
          asOfSeq: i.event_seq,
          created_at: i.created_at.toISOString(),
          lat: i.lat,
          lng: i.lng,
          state_id: i.state_id,
          lga: i.lga,
        }));
      return { incidents: rows };
    });

    app.get("/incidents/:id", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      const { id } = identifier.parse(request.params);
      const inc = this.incidents.get(id);
      const unitForActor = this.respondersByUser.get(actor.id);
      const incidentAssignments = [...this.assignments.values()].filter(
        (a) => a.incident_id === id,
      );
      const responderAssigned =
        unitForActor !== undefined &&
        incidentAssignments.some((a) => a.responder_id === unitForActor.id);
      const currentAssignment = inc?.current_assignment_id
        ? this.assignments.get(inc.current_assignment_id)
        : undefined;
      const responderAccepted =
        unitForActor !== undefined &&
        currentAssignment !== undefined &&
        currentAssignment.responder_id === unitForActor.id &&
        ["accepted", "en_route", "on_scene"].includes(currentAssignment.status);

      const staff = actor.role === "admin" || actor.role === "dispatcher";
      const own = actor.role === "requester" && inc?.requester_id === actor.id;
      const responder = actor.role === "responder" && responderAssigned;
      const item = requireResource(inc, staff || own || responder);
      const precise = staff || own || responderAccepted;

      this.recordAudit({
        actor,
        id,
        action: "incident.view",
        entity: "incident",
        correlationId: request.id,
        ip: request.ip,
      });

      const history = this.incidentEvents
        .filter((e) => e.incident_id === id && e.seq <= item.event_seq)
        .sort((a, b) => a.seq - b.seq)
        .map((e) => ({
          seq: e.seq,
          type: e.type,
          created_at: e.created_at.toISOString(),
          data: staff ? e.payload : { status: e.payload.status },
        }));

      const assignments = staff
        ? incidentAssignments
            .sort((a, b) => a.attempt_no - b.attempt_no)
            .map((a) => {
              const unit = this.responders.get(a.responder_id);
              return {
                id: a.id,
                unit_code: unit?.unit_code ?? "UNKNOWN",
                status: a.status,
                attempt_no: a.attempt_no,
                distance_m: a.distance_m !== null ? a.distance_m.toFixed(1) : null,
                score: a.score !== null ? a.score.toFixed(2) : null,
                score_breakdown: a.score_breakdown,
                offered_at: a.offered_at.toISOString(),
                responded_at: a.responded_at?.toISOString() ?? null,
              };
            })
        : undefined;

      let tracking:
        | {
            id: string;
            unitCode: string;
            firstName: string | null;
            lat: number | null;
            lng: number | null;
            etaSeconds: number | null;
          }
        | undefined;

      if (
        currentAssignment &&
        ["accepted", "en_route", "on_scene"].includes(currentAssignment.status) &&
        (staff || own || responderAccepted)
      ) {
        const unit = this.responders.get(currentAssignment.responder_id);
        const owner = unit ? this.users.get(unit.user_id) : undefined;
        if (unit) {
          const dist =
            unit.lat !== null && unit.lng !== null
              ? distanceMeters(item.lat, item.lng, unit.lat, unit.lng)
              : null;
          tracking = {
            id: unit.id,
            unitCode: unit.unit_code,
            firstName: owner?.displayName.split(" ")[0] ?? null,
            lat: unit.lat,
            lng: unit.lng,
            etaSeconds: dist !== null ? Math.round(dist / 12) : null,
          };
        }
      }

      return {
        id: item.id,
        typeCode: item.type_code,
        status: item.status,
        severity: item.severity,
        state_id: item.state_id,
        lga: item.lga,
        asOfSeq: item.event_seq,
        history,
        ...(assignments ? { assignments } : {}),
        ...(tracking ? { tracking } : {}),
        ...(staff || own ? { requesterId: item.requester_id } : {}),
        ...(precise
          ? { location: { lat: item.lat, lng: item.lng }, note: item.note }
          : {}),
      };
    });

    for (const [endpoint, decision] of [
      ["accept", "accepted"],
      ["decline", "declined"],
    ] as const) {
      app.post(`/offers/:id/${endpoint}`, async (request) => {
        const { actor } = await authenticate(request, this.config.JWT_SECRET);
        allowRole(actor, "responder");
        const payload = z
          .object({ reason: reason.optional() })
          .parse(request.body ?? {});
        return this.changeOffer(
          identifier.parse(request.params).id,
          decision,
          { actor, correlationId: request.id, ...payload },
          idempotency.parse(request.headers["idempotency-key"]),
        );
      });
    }

    app.post("/assignments/:id/status", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "responder", "dispatcher", "admin");
      const payload = z
        .object({
          status: z.enum(["en_route", "on_scene", "completed"]),
          reason: reason.optional(),
        })
        .parse(request.body);
      if (actor.role === "dispatcher") reason.parse(payload.reason);
      const id = identifier.parse(request.params).id;
      const assignment = this.assignments.get(id);
      if (!assignment)
        throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
      const incident = this.incidents.get(assignment.incident_id);
      if (!incident)
        throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
      const unit = this.responders.get(assignment.responder_id);
      if (actor.role === "responder" && unit?.user_id !== actor.id) {
        throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
      }
      if (
        !canTransition("assignment", assignment.status, payload.status, actor.role) ||
        incident.current_assignment_id !== id
      ) {
        throw new CommandFailure(
          409,
          "STATE_CONFLICT",
          "Action conflicts with current state",
          assignment.status,
        );
      }
      assignment.status = payload.status;
      if (payload.status === "completed") {
        this.releaseResponder(assignment.responder_id, "busy", true);
      }
      this.setIncidentState(
        incident,
        payload.status === "completed" ? "resolved" : payload.status,
        id,
      );
      this.recordIncidentEvent(
        incident,
        `assignment.${payload.status}`,
        {
          assignmentId: id,
          responderId: assignment.responder_id,
          status: incident.status,
        },
        { actor, correlationId: request.id, reason: payload.reason },
      );
      this.relayOutbox();
      return { id, status: payload.status };
    });

    const handleIncidentAction = (
      id: string,
      action: "cancel" | "reassign" | "force",
      ctx: { actor: Actor; correlationId: string; reason?: string },
      target?: { id: string; version: number; seconds: number },
    ) => {
      const incident = this.incidents.get(id);
      if (!incident)
        throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
      if (
        ctx.actor.role === "requester" &&
        incident.requester_id !== ctx.actor.id
      ) {
        throw new CommandFailure(404, "NOT_FOUND", "Resource not found");
      }
      if (
        incident.status === "resolved" ||
        incident.status === "cancelled" ||
        (action === "cancel" &&
          !canTransition("incident", incident.status, "cancelled", ctx.actor.role))
      ) {
        throw new CommandFailure(
          409,
          "STATE_CONFLICT",
          "Action conflicts with current state",
          incident.status,
        );
      }
      const prior = incident.current_assignment_id
        ? this.assignments.get(incident.current_assignment_id)
        : undefined;
      if (prior && liveAssignmentStatuses.has(prior.status)) {
        const wasOffered = prior.status === "offered";
        prior.status = "cancelled";
        prior.responded_at = new Date();
        this.releaseResponder(
          prior.responder_id,
          wasOffered ? "reserved" : "busy",
        );
        this.recordIncidentEvent(
          incident,
          "assignment.cancelled",
          { assignmentId: prior.id, responderId: prior.responder_id },
          ctx,
        );
      }
      if (action === "cancel") {
        this.setIncidentState(incident, "cancelled", null);
        this.recordIncidentEvent(
          incident,
          "incident.cancelled",
          { status: "cancelled" },
          ctx,
        );
        this.relayOutbox();
        return { id, status: incident.status };
      }
      this.setIncidentState(incident, "matching", null);
      incident.unmatched_since = null;
      incident.escalated_at = null;
      this.recordIncidentEvent(
        incident,
        `incident.${action}`,
        { status: "matching", responderId: target?.id },
        ctx,
      );
      this.relayOutbox();
      if (target) {
        if (!this.reserveResponder(target.id, target.version)) {
          throw new CommandFailure(
            409,
            "STATE_CONFLICT",
            "Action conflicts with current state",
            "responder_unavailable_or_version_changed",
          );
        }
        const a = this.createOffer(incident, target.id, target.seconds, ctx);
        return {
          id,
          status: incident.status,
          assignmentId: a.id,
          expiresAt: a.expires_at.toISOString(),
        };
      }
      this.matchIncident(id);
      return { id, status: incident.status };
    };

    app.post("/incidents/:id/cancel", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "requester", "dispatcher", "admin");
      const payload = z
        .object({ reason: reason.optional() })
        .parse(request.body ?? {});
      if (actor.role !== "requester") reason.parse(payload.reason);
      return handleIncidentAction(
        identifier.parse(request.params).id,
        "cancel",
        { actor, correlationId: request.id, ...payload },
      );
    });

    app.post("/incidents/:id/reassign", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const payload = z.object({ reason }).parse(request.body);
      return handleIncidentAction(
        identifier.parse(request.params).id,
        "reassign",
        { actor, correlationId: request.id, ...payload },
      );
    });

    app.post("/incidents/:id/force-assign", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const payload = z
        .object({
          reason,
          responderId: z.uuid(),
          version: z.number().int().nonnegative(),
        })
        .parse(request.body);
      return handleIncidentAction(
        identifier.parse(request.params).id,
        "force",
        { actor, correlationId: request.id, reason: payload.reason },
        {
          id: payload.responderId,
          version: payload.version,
          seconds: this.config.OFFER_TIMEOUT_SECONDS,
        },
      );
    });

    app.put("/responders/me/availability", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "responder");
      const { available } = z
        .object({ available: z.boolean() })
        .parse(request.body);
      const target = available ? "available" : "offline";
      const unit = requireResource(this.respondersByUser.get(actor.id), true);
      if (unit.status === target) {
        return { id: unit.id, status: unit.status, version: unit.version };
      }
      if (!["available", "offline"].includes(unit.status)) {
        throw new ApiError(
          409,
          "UNIT_ON_ASSIGNMENT",
          "Cannot change availability during an assignment",
        );
      }
      const before = { id: unit.id, status: unit.status, version: unit.version };
      unit.status = target;
      unit.version += 1;
      if (target === "available") {
        unit.location_updated_at ??= new Date();
        unit.last_seen_at = new Date();
      }
      const after = { id: unit.id, status: unit.status, version: unit.version };
      this.recordAudit({
        actor,
        action: "responder.availability",
        entity: "responder",
        id: unit.id,
        before,
        after,
        correlationId: request.id,
      });
      return after;
    });

    app.get("/responders", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const responders = [...this.responders.values()]
        .sort((a, b) => a.unit_code.localeCompare(b.unit_code))
        .map((r) => ({
          id: r.id,
          unit_code: r.unit_code,
          kind: r.kind,
          status: r.status,
          conn_state: r.conn_state,
          last_seen_at: r.last_seen_at?.toISOString() ?? null,
          version: r.version,
          capabilities: r.capabilities,
          lat: r.lat,
          lng: r.lng,
        }));
      this.recordAudit({
        actor,
        action: "responders.list",
        entity: "responder",
        id: actor.id,
        correlationId: request.id,
      });
      return { responders };
    });

    app.get("/snapshots/dispatch", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const activeIncidents = [...this.incidents.values()]
        .filter((i) => i.status !== "resolved" && i.status !== "cancelled")
        .sort(
          (a, b) =>
            b.severity - a.severity ||
            a.created_at.getTime() - b.created_at.getTime(),
        )
        .map((i) => ({
          id: i.id,
          type_code: i.type_code,
          severity: i.severity,
          status: i.status,
          event_seq: i.event_seq,
          created_at: i.created_at.toISOString(),
          updated_at: i.updated_at.toISOString(),
          lat: i.lat,
          lng: i.lng,
          state_id: i.state_id,
          lga: i.lga,
        }));
      const responders = [...this.responders.values()]
        .sort((a, b) => a.unit_code.localeCompare(b.unit_code))
        .map((r) => ({
          id: r.id,
          unit_code: r.unit_code,
          kind: r.kind,
          status: r.status,
          conn_state: r.conn_state,
          version: r.version,
          lat: r.lat,
          lng: r.lng,
        }));
      const firstAttempts = [...this.assignments.values()].filter(
        (a) => a.attempt_no === 1,
      );
      const averageAssignmentSeconds = firstAttempts.length
        ? firstAttempts.reduce((sum, a) => {
            const inc = this.incidents.get(a.incident_id);
            if (!inc) return sum;
            return (
              sum + (a.offered_at.getTime() - inc.created_at.getTime()) / 1000
            );
          }, 0) / firstAttempts.length
        : null;
      this.recordAudit({
        actor,
        action: "dispatch.snapshot",
        entity: "dispatch",
        id: actor.id,
        correlationId: request.id,
        ip: request.ip,
      });
      return {
        asOfSeq: this.channelCursor("dispatch:all"),
        averageAssignmentSeconds,
        incidents: activeIncidents,
        responders,
      };
    });

    app.get("/snapshots/responder", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "responder");
      const unit = requireResource(this.respondersByUser.get(actor.id), true);
      const assignment = [...this.assignments.values()].find((a) => {
        if (a.responder_id !== unit.id) return false;
        if (!liveAssignmentStatuses.has(a.status)) return false;
        const inc = this.incidents.get(a.incident_id);
        return inc?.current_assignment_id === a.id;
      });
      const inc = assignment
        ? this.incidents.get(assignment.incident_id)
        : undefined;
      return {
        asOfSeq: this.channelCursor(`responder:${unit.id}`),
        responder: {
          id: unit.id,
          status: unit.status,
          unit_code: unit.unit_code,
          lat: unit.lat,
          lng: unit.lng,
        },
        assignment:
          assignment && inc
            ? {
                id: assignment.id,
                incident_id: assignment.incident_id,
                status: assignment.status,
                distance_m:
                  assignment.distance_m !== null
                    ? assignment.distance_m.toFixed(1)
                    : null,
                expires_at: assignment.expires_at.toISOString(),
                type_code: inc.type_code,
              }
            : null,
      };
    });

    app.get("/audit", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const { incidentId, actorId, from, to, limit } = z
        .object({
          incidentId: z.uuid().optional(),
          actorId: z.uuid().optional(),
          from: z.iso.datetime({ offset: true }).optional(),
          to: z.iso.datetime({ offset: true }).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(25),
        })
        .parse(request.query);
      const entries = [...this.auditLog]
        .reverse()
        .filter((e) => {
          if (incidentId && !(e.entity_type === "incident" && e.entity_id === incidentId))
            return false;
          if (actorId && e.actor_id !== actorId) return false;
          if (from && Date.parse(e.created_at) < Date.parse(from)) return false;
          if (to && Date.parse(e.created_at) > Date.parse(to)) return false;
          return true;
        })
        .slice(0, limit);
      this.recordAudit({
        actor,
        id: incidentId ?? actor.id,
        action: "audit.view",
        entity: "audit",
        correlationId: request.id,
        ip: request.ip,
      });
      return { entries };
    });

    app.get("/sms/outbox", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "dispatcher", "admin");
      const messages = [...this.smsOutbox]
        .reverse()
        .slice(0, 100)
        .map((row) => ({
          id: row.id,
          responder_id: row.responder_id,
          incident_id: row.incident_id,
          assignment_id: row.assignment_id,
          body: decryptSms(row.body, this.config.SMS_SIGNING_SECRET),
          status: row.status,
          kind: row.kind,
          created_at: row.created_at.toISOString(),
          expires_at: row.expires_at?.toISOString() ?? null,
          sent_at: row.sent_at?.toISOString() ?? null,
        }));
      this.recordAudit({
        actor,
        action: "sms.list",
        entity: "sms",
        id: actor.id,
        correlationId: request.id,
      });
      return { messages };
    });

    app.post("/sms/send", async (request, reply) => {
      const { id } = z.object({ id: z.uuid() }).parse(request.body);
      const signed = request.headers["x-sms-signature"];
      if (
        typeof signed !== "string" ||
        !safeMatch(
          smsRequestSignature(this.config.SMS_SIGNING_SECRET, id),
          signed,
        )
      ) {
        throw new ApiError(
          401,
          "INVALID_SIGNATURE",
          "Invalid internal signature",
        );
      }
      const sms = this.smsOutbox.find((s) => s.id === id);
      if (
        sms &&
        sms.status === "queued" &&
        (!sms.expires_at || sms.expires_at.getTime() > Date.now())
      ) {
        sms.status = "sent";
        sms.sent_at = new Date();
        this.recordAudit({
          action: "sms.sent",
          entity: "sms",
          id,
          correlationId: request.id,
        });
      }
      return reply.code(204).send();
    });

    const lookupSms = (token: string) => {
      const tokenHash = smsTokenHash(token, this.config.SMS_SIGNING_SECRET);
      if (!tokenHash) throw new SmsError(404, "Unknown SMS link");
      const sms = this.smsOutbox.find(
        (s) => s.token_hash === tokenHash && s.kind === "offer",
      );
      if (!sms || !sms.assignment_id)
        throw new SmsError(404, "Unknown SMS link");
      if (sms.status === "clicked")
        throw new SmsError(409, "SMS link already used");
      const assignment = this.assignments.get(sms.assignment_id);
      const expired =
        sms.expires_at !== null && sms.expires_at.getTime() <= Date.now();
      if (
        expired ||
        sms.status === "expired" ||
        assignment?.status !== "offered"
      ) {
        throw new SmsError(410, "SMS link expired");
      }
      const unit = this.responders.get(sms.responder_id);
      const user = unit ? this.users.get(unit.user_id) : undefined;
      if (!user) throw new SmsError(404, "Unknown SMS link");
      return { sms, assignment, actor: actorSchema.parse(user) };
    };

    const tokenParams = z.object({ token: z.string().max(87) });
    app.get("/sms/r/:token", async (request, reply) => {
      const { token } = tokenParams.parse(request.params);
      lookupSms(token);
      return reply
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .type("text/html; charset=utf-8")
        .send(
          '<!doctype html><html lang="en"><title>Simulated dispatch offer</title><h1>Simulated dispatch offer</h1>' +
            '<form method="post"><button name="action" value="accepted">Accept</button> ' +
            '<button name="action" value="declined">Decline</button></form></html>',
        );
    });

    app.post("/sms/r/:token", async (request, reply) => {
      const { token } = tokenParams.parse(request.params);
      const { action } = z
        .object({ action: z.enum(["accepted", "declined"]) })
        .parse(request.body);
      const { sms, assignment, actor } = lookupSms(token);
      const result = this.changeOffer(assignment.id, action, {
        actor,
        correlationId: request.id,
        reason: "Simulated SMS link",
      });
      sms.status = "clicked";
      reply.header("cache-control", "no-store");
      if (
        request.headers["content-type"]?.startsWith(
          "application/x-www-form-urlencoded",
        )
      ) {
        return reply
          .type("text/html; charset=utf-8")
          .send(
            `<!doctype html><html lang="en"><title>Dispatch offer</title><p>Simulated offer ${result.status}.</p></html>`,
          );
      }
      return result;
    });

    app.get("/admin/users", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "admin");
      const { limit } = z
        .object({ limit: z.coerce.number().int().min(1).max(100).default(50) })
        .parse(request.query);
      const users = [...this.users.values()]
        .sort((a, b) => a.email.localeCompare(b.email))
        .slice(0, limit)
        .map((u) => ({
          id: u.id,
          email: u.email,
          role: u.role,
          display_name: u.displayName,
        }));
      this.recordAudit({
        actor,
        action: "admin.users.list",
        entity: "user",
        id: actor.id,
        correlationId: request.id,
      });
      return { users };
    });

    app.patch("/admin/users/:id", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "admin");
      const { id } = identifier.parse(request.params);
      const { displayName } = z
        .object({ displayName: z.string().trim().min(1).max(80) })
        .parse(request.body);
      const user = requireResource(this.users.get(id), true);
      const before = { id: user.id, role: user.role, display_name: user.displayName };
      user.displayName = displayName;
      const after = { id: user.id, role: user.role, display_name: user.displayName };
      this.recordAudit({
        actor,
        action: "admin.user.updated",
        entity: "user",
        id,
        before,
        after,
        correlationId: request.id,
      });
      return after;
    });

    app.patch("/admin/responders/:id", async (request) => {
      const { actor } = await authenticate(request, this.config.JWT_SECRET);
      allowRole(actor, "admin");
      const { id } = identifier.parse(request.params);
      const { kind, capabilities, version } = z
        .object({
          kind: responderKind,
          capabilities: z
            .array(
              z
                .string()
                .trim()
                .regex(/^[a-z0-9_]{1,30}$/),
            )
            .max(20),
          version: z.number().int().nonnegative(),
        })
        .parse(request.body);
      const unit = requireResource(this.responders.get(id), true);
      if (
        unit.version !== version ||
        !["available", "offline"].includes(unit.status)
      ) {
        throw new ApiError(
          409,
          "UNIT_VERSION_CONFLICT",
          "Unit is assigned or its version changed",
        );
      }
      const before = {
        id: unit.id,
        kind: unit.kind,
        capabilities: unit.capabilities,
        version: unit.version,
      };
      unit.kind = kind;
      unit.capabilities = [...new Set(capabilities)];
      unit.version += 1;
      const after = {
        id: unit.id,
        kind: unit.kind,
        capabilities: unit.capabilities,
        version: unit.version,
      };
      this.recordAudit({
        actor,
        action: "admin.responder.updated",
        entity: "responder",
        id,
        before,
        after,
        correlationId: request.id,
      });
      return after;
    });

    app.get("/metrics", async (request, reply) => {
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip)) {
        return reply.code(404).send({ error: "Not found" });
      }
      const bounds = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10] as const;
      const allAssignments = [...this.assignments.values()];
      const firstSamples = allAssignments
        .filter((a) => a.attempt_no === 1)
        .map((a) => {
          const inc = this.incidents.get(a.incident_id);
          return inc
            ? (a.offered_at.getTime() - inc.created_at.getTime()) / 1000
            : 0;
        });
      const firstSum = firstSamples.reduce((a, b) => a + b, 0);
      const declines = allAssignments.filter((a) => a.status === "declined").length;
      const timeouts = allAssignments.filter((a) => a.status === "timed_out").length;
      const lines = [
        "# TYPE edltp_match_decision_seconds histogram",
        ...bounds.map(
          (b) =>
            `edltp_match_decision_seconds_bucket{le="${b}"} ${firstSamples.filter((s) => s <= b).length}`,
        ),
        `edltp_match_decision_seconds_bucket{le="+Inf"} ${firstSamples.length}`,
        `edltp_match_decision_seconds_count ${firstSamples.length}`,
        `edltp_match_decision_seconds_sum ${firstSum}`,
        "# TYPE edltp_offers_total counter",
        `edltp_offers_total ${allAssignments.length}`,
        "# TYPE edltp_declines_total counter",
        `edltp_declines_total ${declines}`,
        "# TYPE edltp_timeouts_total counter",
        `edltp_timeouts_total ${timeouts}`,
        "# TYPE edltp_outbox_lag_seconds gauge",
        "edltp_outbox_lag_seconds 0",
        "# TYPE edltp_websocket_connections gauge",
        `edltp_websocket_connections ${this.connectionCount}`,
        "# TYPE edltp_locations_ingested_total counter",
        `edltp_locations_ingested_total ${this.locationsIngested}`,
      ];
      return reply
        .type("text/plain; version=0.0.4; charset=utf-8")
        .send(lines.join("\n") + "\n");
    });
  }
}
