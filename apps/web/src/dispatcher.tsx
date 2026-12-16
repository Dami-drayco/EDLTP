import { useEffect, useState } from "react";
import { z } from "zod";
import {
  detail,
  dispatchSnapshot,
  pointOf,
  auditRows,
  smsRows,
  title,
  type Point,
} from "./models.js";
import {
  formatDistance,
  formatDuration,
  useAddress,
  useLiveLocation,
  useRoadRoutes,
} from "./geo.js";
import { LiveMap, type Marker } from "./map.js";
import { FloatingPanel } from "./floating-panel.js";
import { useQuery, useStream } from "./live.js";
import { VoiceCall } from "./call.js";
import type { Api } from "./api.js";
import { NIGERIA_STATES, areaLabel } from "../../../packages/shared/src/nigeria.js";
import { AmbulanceIcon as Ambulance } from "@phosphor-icons/react/dist/csr/Ambulance";
import { ChatTextIcon as ChatText } from "@phosphor-icons/react/dist/csr/ChatText";
import { ClipboardTextIcon as ClipboardText } from "@phosphor-icons/react/dist/csr/ClipboardText";
import { ListChecksIcon as ListChecks } from "@phosphor-icons/react/dist/csr/ListChecks";
import { SirenIcon as Siren } from "@phosphor-icons/react/dist/csr/Siren";
import { TimerIcon as Timer } from "@phosphor-icons/react/dist/csr/Timer";
import { WarningIcon as Warning } from "@phosphor-icons/react/dist/csr/Warning";

function AddressLine({ api, point }: { api: Api; point?: Point }) {
  const { shortAddress } = useAddress(api, point);
  if (!point) return null;
  return <span className="queue-address">{shortAddress}</span>;
}

type RouteSource = "auto" | "my_location" | "assigned" | "selected_unit";

const liveAssignmentStatuses = ["offered", "accepted", "en_route", "on_scene"];

function assignmentDistance(distanceM: string | null | undefined) {
  if (!distanceM) return undefined;
  const metres = Number(distanceM);
  return Number.isFinite(metres) ? formatDistance(metres) : undefined;
}

function assignmentTime(value: string | null | undefined) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleTimeString();
}

const scoreLabels: Record<string, string> = {
  D: "Distance",
  C: "Capability match",
  F: "Location freshness",
  L: "Idle time",
};

function ScoreBreakdown({ value }: { value: unknown }) {
  if (typeof value !== "object" || value === null) return null;
  const entries = Object.entries(value).filter(
    ([key, entry]) => key !== "weights" && typeof entry === "number",
  ) as [string, number][];
  if (!entries.length)
    return <pre>{JSON.stringify(value, null, 2)}</pre>;
  return (
    <dl className="score-breakdown">
      {entries.map(([key, entry]) => (
        <div key={key}>
          <dt>{scoreLabels[key] ?? title(key)}</dt>
          <dd>{Math.round(entry * 100)}%</dd>
        </div>
      ))}
    </dl>
  );
}

export function Dispatcher({
  api,
  report,
}: {
  api: Api;
  report: (msg: string) => void;
}) {
  const view = useQuery(
    () => api.request(dispatchSnapshot, "/snapshots/dispatch"),
    report,
    [api],
  );
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [severity, setSeverity] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [tab, setTab] = useState("incidents");
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  const [routeSource, setRouteSource] = useState<RouteSource>("auto");
  const [live, setLive] = useState<Record<string, Point>>({});
  const liveGps = useLiveLocation();

  const item = useQuery(
    () =>
      selected
        ? api.request(detail, `/incidents/${selected}`)
        : Promise.resolve(undefined),
    report,
    [api, selected],
  );
  const history = useQuery(
    () =>
      tab === "audit"
        ? api.request(auditRows, "/audit?limit=30")
        : Promise.resolve(undefined),
    report,
    [api, tab],
  );
  const messages = useQuery(
    () =>
      tab === "sms"
        ? api.request(smsRows, "/sms/outbox")
        : Promise.resolve(undefined),
    report,
    [api, tab],
  );
  const socket = useStream(
    api,
    async () => (await view.reload()).asOfSeq,
    (event) => {
      if ("locSeq" in event)
        setLive((old) => ({ ...old, [event.data.responderId]: event.data }));
      else {
        view.schedule();
        if (event.data.incidentId === selected) item.schedule();
        history.schedule();
        messages.schedule();
      }
    },
    report,
  );
  useEffect(() => {
    if (view.value) socket.watch("dispatch:all", view.value.asOfSeq);
  }, [view.value, socket.watch]);
  useEffect(() => {
    const timer = setInterval(view.schedule, 5000);
    return () => clearInterval(timer);
  }, [view.schedule]);

  const units = view.value?.responders ?? [];
  const incidents = view.value?.incidents ?? [];
  const filtered = incidents.filter(
    (row) =>
      (!status || row.status === status) &&
      (!type || row.type_code === type) &&
      (!severity || row.severity === +severity) &&
      (!stateFilter || row.state_id === stateFilter),
  );

  const markers: Marker[] = [];
  for (const row of units) {
    const location = live[row.id] ?? pointOf(row);
    if (location)
      markers.push({
        ...location,
        id: row.id,
        label: `${row.unit_code} · ${title(row.status)}`,
        style:
          row.status === "offline"
            ? "offline"
            : row.status === "reserved"
              ? "reserved"
              : "unit",
      });
  }
  for (const row of filtered) {
    const location = pointOf(row);
    if (location)
      markers.push({
        ...location,
        id: row.id,
        label: `${title(row.type_code)} · Severity ${row.severity}`,
        style: "incident",
        size: row.severity + 6,
      });
  }

  const current = item.value?.id === selected ? item.value : undefined;
  const currentAssignment = [...(current?.assignments ?? [])]
    .reverse()
    .find((row) => liveAssignmentStatuses.includes(row.status));
  const incidentPoint = current?.location;
  const incidentAddress = useAddress(api, incidentPoint);

  const trackedUnitPoint = current?.tracking
    ? (live[current.tracking.id] ?? pointOf(current.tracking))
    : undefined;
  const selectedUnitRow = units.find((u) => u.id === target);
  const selectedUnitPoint = selectedUnitRow
    ? (live[selectedUnitRow.id] ?? pointOf(selectedUnitRow))
    : undefined;

  let resolvedOrigin: Point | undefined;
  let originDescription = "";
  if (incidentPoint) {
    if (routeSource === "my_location") {
      resolvedOrigin = liveGps.point ?? undefined;
      originDescription = "Your live location";
    } else if (routeSource === "assigned") {
      resolvedOrigin = trackedUnitPoint;
      originDescription = current?.tracking?.unitCode ?? "Assigned unit";
    } else if (routeSource === "selected_unit") {
      resolvedOrigin = selectedUnitPoint;
      originDescription = selectedUnitRow?.unit_code ?? "Selected unit";
    } else {
      if (liveGps.point && !trackedUnitPoint) {
        resolvedOrigin = liveGps.point;
        originDescription = "Your live location";
      } else if (trackedUnitPoint) {
        resolvedOrigin = trackedUnitPoint;
        originDescription = current?.tracking?.unitCode ?? "Assigned unit";
      } else if (selectedUnitPoint) {
        resolvedOrigin = selectedUnitPoint;
        originDescription = selectedUnitRow?.unit_code ?? "Selected unit";
      } else if (liveGps.point) {
        resolvedOrigin = liveGps.point;
        originDescription = "Your live location";
      }
    }
  }

  const road = useRoadRoutes(api, resolvedOrigin ?? null, incidentPoint ?? null);
  const originAddress = useAddress(api, resolvedOrigin);

  async function act(action: "cancel" | "reassign" | "force-assign") {
    const unit = units.find((row) => row.id === target);
    const body =
      action === "force-assign"
        ? { reason, responderId: target, version: unit?.version }
        : { reason };
    try {
      await api.request(
        z.unknown(),
        `/incidents/${selected}/${action}`,
        "POST",
        body,
      );
      await Promise.all([view.reload(), item.reload()]);
    } catch (error) {
      report((error as Error).message);
    }
  }

  async function resolveIncident() {
    const assignment = current?.assignments?.find(
      (row) => row.status === "on_scene",
    );
    if (!assignment) return;
    try {
      await api.request(
        z.unknown(),
        `/assignments/${assignment.id}/status`,
        "POST",
        { status: "completed", reason },
      );
      await Promise.all([view.reload(), item.reload()]);
    } catch (error) {
      report((error as Error).message);
    }
  }

  return (
    <>
      <div className="heading">
        <div>
          <h1>Dispatch queue</h1>
          <p className="muted">Filter by state / LGA · 36 states + FCT · 774 LGAs</p>
        </div>
        <span className={`status-label ${socket.state}`}>
          {title(socket.state)}
        </span>
      </div>
      <div className="metrics">
        <div>
          <strong>{incidents.length}</strong>
          <span><Siren aria-hidden="true" /> Active incidents</span>
        </div>
        <div>
          <strong>
            {units.filter((row) => row.status === "available").length}
          </strong>
          <span><Ambulance aria-hidden="true" /> Available units</span>
        </div>
        <div>
          <strong>
            {incidents.filter((row) => row.status === "unmatched").length}
          </strong>
          <span><Warning aria-hidden="true" /> Unmatched</span>
        </div>
        <div>
          <strong>
            {view.value?.averageAssignmentSeconds?.toFixed(2) ?? "—"}
          </strong>
          <span><Timer aria-hidden="true" /> Avg. assignment (s)</span>
        </div>
      </div>
      <nav aria-label="Dispatcher views" className="tabs">
        {([
          ["incidents", "Incidents", ListChecks],
          ["audit", "Audit log", ClipboardText],
          ["sms", "SMS outbox", ChatText],
        ] as const).map(([id, name, Icon]) => (
          <button
            type="button"
            key={id}
            aria-pressed={tab === id}
            onClick={() => setTab(id ?? "incidents")}
          >
            <Icon aria-hidden="true" /> {name}
          </button>
        ))}
      </nav>
      {tab === "incidents" && (
        <div className="layout map-sheet-layout">
          <section className="map-frame">
            <LiveMap
              markers={markers}
              userLocation={liveGps.point}
              routes={incidentPoint && resolvedOrigin ? road.routes : undefined}
              selectedRouteIndex={road.selectedIndex}
              onSelectRoute={road.setSelectedIndex}
              focusKey={
                selected
                  ? `${selected}:${routeSource}:${originDescription}`
                  : undefined
              }
              onLocate={() => liveGps.locate(report)}
            />
          </section>
          <FloatingPanel id="dispatcher" label="Dispatcher panel">
            <section className="panel">
              <div className="panel-header">
                <h2><ListChecks aria-hidden="true" /> Incident queue</h2>
                <span className="muted mono">{filtered.length}</span>
              </div>
              <div className="filters">
                <label>
                  Status
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value)}
                  >
                    <option value="">All</option>
                    {[...new Set(incidents.map((row) => row.status))].map(
                      (s) => (
                        <option key={s} value={s}>
                          {title(s)}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  Type
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value)}
                  >
                    <option value="">All</option>
                    {[...new Set(incidents.map((row) => row.type_code))].map(
                      (t) => (
                        <option key={t} value={t}>
                          {title(t)}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <label>
                  State
                  <select
                    value={stateFilter}
                    onChange={(e) => setStateFilter(e.target.value)}
                    aria-label="Filter incidents by state"
                  >
                    <option value="">All states</option>
                    {NIGERIA_STATES.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Severity
                  <select
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value)}
                  >
                    <option value="">All</option>
                    {[1, 2, 3].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
              {!filtered.length ? (
                <p className="muted empty-state">
                  {view.value ? "No incidents match." : "Loading incidents…"}
                </p>
              ) : (
                <div className="queue-list">
                  {filtered.map((row) => (
                    <button
                      type="button"
                      className="queue-item"
                      key={row.id}
                      aria-pressed={selected === row.id}
                      onClick={() => {
                        setSelected(row.id);
                        setTarget("");
                        setReason("");
                        setRouteSource("auto");
                      }}
                    >
                      <div className="queue-title">
                        <strong>{title(row.type_code)}</strong>
                        <span className="queue-address">{row.state_id ? areaLabel(row.state_id, row.lga) : "Area not set"}</span>
                        <AddressLine api={api} point={pointOf(row)} />
                      </div>
                      <span className={`status-pill status-${row.status}`}>
                        {title(row.status).toUpperCase()}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
            {selected && (
              <section className="panel">
                <div className="panel-header">
                  <h2><Siren aria-hidden="true" /> Incident detail</h2>
                  {current && (
                    <span className="muted">{title(current.status)}</span>
                  )}
                </div>
                {!current ? (
                  <p>Loading incident…</p>
                ) : (
                  <>
                    <div className="meta-line">
                      <strong>{title(current.typeCode)}</strong>
                      <span aria-hidden="true">·</span>
                      <span className="mono">S{current.severity}</span>
                      <span aria-hidden="true">·</span>
                      <span>{title(current.status)}</span>
                    </div>
                    <div className="assignment-card">
                      <span className="address-kicker">
                        {currentAssignment?.status === "offered"
                          ? "Offered to"
                          : "Assigned unit"}
                      </span>
                      {currentAssignment ? (
                        <>
                          <strong className="mono">
                            {currentAssignment.unit_code}
                          </strong>
                          <span className="muted">
                            {title(currentAssignment.status)} · Attempt{" "}
                            {currentAssignment.attempt_no}
                            {assignmentDistance(
                              currentAssignment.distance_m,
                            ) &&
                              ` · ${assignmentDistance(currentAssignment.distance_m)} away`}
                            {currentAssignment.score &&
                              ` · Score ${Number(currentAssignment.score).toFixed(1)}`}
                          </span>
                        </>
                      ) : (
                        <span className="muted">
                          No unit assigned yet —{" "}
                          {current.status === "unmatched"
                            ? "no available unit found"
                            : "matching in progress"}
                          .
                        </span>
                      )}
                    </div>
                    {currentAssignment &&
                      ["accepted", "en_route", "on_scene"].includes(currentAssignment.status) && (
                        <VoiceCall
                          api={api}
                          send={socket.send}
                          incidentId={current.id}
                          report={report}
                          peers={[
                            { role: "requester", label: "Requester" },
                            { role: "responder", label: currentAssignment.unit_code },
                          ]}
                        />
                      )}
                    {incidentPoint && (
                      <div className="address-card">
                        <span className="address-kicker">
                          Requester location
                        </span>
                        <strong>{incidentAddress.address}</strong>
                      </div>
                    )}
                    {incidentPoint && (
                      <div className="divider">
                        <div className="panel-header">
                          <h3>Route to requester</h3>
                          {road.selectedRoute && (
                            <span className="muted tabular">
                              {formatDuration(
                                road.selectedRoute.durationSeconds,
                              )}{" "}
                              ·{" "}
                              {formatDistance(
                                road.selectedRoute.distanceMeters,
                              )}
                            </span>
                          )}
                        </div>
                        <div className="row">
                          <button
                            type="button"
                            className={
                              routeSource === "my_location" ||
                              (routeSource === "auto" &&
                                originDescription === "Your live location")
                                ? "primary"
                                : ""
                            }
                            onClick={() => {
                              setRouteSource("my_location");
                              if (!liveGps.point) liveGps.locate(report);
                            }}
                          >
                            From my location
                          </button>
                          {trackedUnitPoint && (
                            <button
                              type="button"
                              className={
                                routeSource === "assigned" ||
                                (routeSource === "auto" &&
                                  originDescription ===
                                    current.tracking?.unitCode)
                                  ? "primary"
                                  : ""
                              }
                              onClick={() => setRouteSource("assigned")}
                            >
                              From {current.tracking?.unitCode}
                            </button>
                          )}
                          {selectedUnitPoint && (
                            <button
                              type="button"
                              className={
                                routeSource === "selected_unit" ? "primary" : ""
                              }
                              onClick={() => setRouteSource("selected_unit")}
                            >
                              From {selectedUnitRow?.unit_code}
                            </button>
                          )}
                        </div>
                        {resolvedOrigin ? (
                          <>
                            <span className="muted">
                              From {originDescription} ({originAddress.shortAddress})
                            </span>
                            {road.routes.length > 0 && road.selectedRoute && (
                              <>
                                <div className="route-options">
                                  {road.routes.map((r, idx) => (
                                    <button
                                      type="button"
                                      key={r.id}
                                      className="route-option"
                                      aria-pressed={idx === road.selectedIndex}
                                      onClick={() => road.setSelectedIndex(idx)}
                                    >
                                      <span>{r.summary}</span>
                                      <strong className="tabular">
                                        {formatDuration(r.durationSeconds)} ·{" "}
                                        {formatDistance(r.distanceMeters)}
                                      </strong>
                                    </button>
                                  ))}
                                </div>
                                <ol className="directions-list">
                                  {road.selectedRoute.steps.map((step, idx) => (
                                    <li key={`${step.instruction}-${idx}`}>
                                      <span>{step.instruction}</span>
                                      {step.distanceMeters > 0 && (
                                        <span className="muted tabular">
                                          {formatDistance(step.distanceMeters)}
                                        </span>
                                      )}
                                    </li>
                                  ))}
                                </ol>
                              </>
                            )}
                          </>
                        ) : (
                          <p className="muted">
                            Enable live GPS or select an available unit to view road directions.
                          </p>
                        )}
                      </div>
                    )}
                    <ol className="timeline">
                      {current.history.map((event) => (
                        <li key={event.seq}>
                          <span>{title(event.type)}</span>
                          <time>
                            {new Date(event.created_at).toLocaleTimeString()}
                          </time>
                        </li>
                      ))}
                    </ol>
                    <div className="divider">
                      <h3>Assignment history</h3>
                      {current.assignments?.length ? (
                        <div>
                          {current.assignments.map((a) => (
                            <details
                              className="assignment-row"
                              key={a.id}
                              open={a.id === currentAssignment?.id}
                            >
                              <summary>
                                Attempt {a.attempt_no} ·{" "}
                                <span className="mono">{a.unit_code}</span> ·{" "}
                                {title(a.status)}
                                {a.score && (
                                  <span className="mono">
                                    {" "}
                                    · Score {Number(a.score).toFixed(1)}
                                  </span>
                                )}
                              </summary>
                              <dl className="assignment-details">
                                {assignmentDistance(a.distance_m) && (
                                  <div>
                                    <dt>Distance</dt>
                                    <dd>{assignmentDistance(a.distance_m)}</dd>
                                  </div>
                                )}
                                {assignmentTime(a.offered_at) && (
                                  <div>
                                    <dt>Offered</dt>
                                    <dd>{assignmentTime(a.offered_at)}</dd>
                                  </div>
                                )}
                                {assignmentTime(a.responded_at) && (
                                  <div>
                                    <dt>Responded</dt>
                                    <dd>{assignmentTime(a.responded_at)}</dd>
                                  </div>
                                )}
                              </dl>
                              <ScoreBreakdown value={a.score_breakdown} />
                            </details>
                          ))}
                        </div>
                      ) : (
                        <p className="muted">No assignment attempts.</p>
                      )}
                    </div>
                    {!["resolved", "cancelled"].includes(current.status) && (
                      <div className="divider">
                        <label>
                          Reason
                          <textarea
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            maxLength={500}
                          />
                        </label>
                        <label>
                          Available unit
                          <select
                            value={target}
                            onChange={(e) => setTarget(e.target.value)}
                          >
                            <option value="">Select unit</option>
                            {units
                              .filter(
                                (row) =>
                                  row.status === "available" &&
                                  row.conn_state === "connected",
                              )
                              .map((row) => (
                                <option key={row.id} value={row.id}>
                                  {row.unit_code}
                                </option>
                              ))}
                          </select>
                        </label>
                        <div className="row">
                          {current.status === "on_scene" && (
                            <button
                              type="button"
                              className="primary"
                              disabled={!reason.trim()}
                              onClick={() => void resolveIncident()}
                            >
                              Resolve
                            </button>
                          )}
                          {(
                            ["force-assign", "reassign", "cancel"] as const
                          ).map((action) => (
                            <button
                              type="button"
                              key={action}
                              className={action === "cancel" ? "danger" : ""}
                              disabled={
                                !reason.trim() ||
                                (action === "force-assign" && !target)
                              }
                              onClick={() => void act(action)}
                            >
                              {title(action.replace("-", " "))}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </section>
            )}
          </FloatingPanel>
        </div>
      )}
      {tab === "audit" && (
        <section className="panel">
          <div className="panel-header">
            <h2><ClipboardText aria-hidden="true" /> Audit log</h2>
            <span className="muted mono">
              {history.value?.entries.length ?? 0} entries
            </span>
          </div>
          {history.value?.entries.length ? (
            <div>
              {history.value.entries.map((row) => (
                <div className="list-row" key={row.id}>
                  <strong>{title(row.action)}</strong>
                  <span className="muted">{title(row.entity_type)}</span>
                  <time>{new Date(row.created_at).toLocaleString()}</time>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">
              {history.value ? "No audit events." : "Loading audit log…"}
            </p>
          )}
        </section>
      )}
      {tab === "sms" && (
        <section className="panel">
          <div className="panel-header">
            <h2><ChatText aria-hidden="true" /> Simulated SMS outbox</h2>
            <span className="muted mono">
              {messages.value?.messages.length ?? 0} messages
            </span>
          </div>
          {messages.value?.messages.length ? (
            <div>
              {messages.value.messages.map((row) => {
                const match = row.body.match(
                  /(?:http:\/\/127\.0\.0\.1:\d+)?(\/sms\/r\/[\w.-]+)/,
                );
                const full = match?.[0];
                const link = match?.[1];
                return (
                  <div className="sms-row" key={row.id}>
                    <div className="meta-line">
                      <span className="state-text">{title(row.status)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {full ? row.body.replace(full, "") : row.body}
                      </span>
                    </div>
                    <div className="row">
                      {link && (
                        <a href={link} target="_blank" rel="noreferrer">
                          Open simulated offer
                        </a>
                      )}
                      <time>
                        {new Date(row.created_at).toLocaleTimeString()}
                      </time>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="muted">
              {messages.value
                ? "No simulated messages."
                : "Loading SMS outbox…"}
            </p>
          )}
        </section>
      )}
    </>
  );
}
