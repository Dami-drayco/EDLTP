import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  detail,
  pointOf,
  responderSnapshot,
  title,
  type Point,
} from "./models.js";
import { lagos, LiveMap, type Marker } from "./map.js";
import { useQuery, useStream } from "./live.js";
import type { Api } from "./api.js";

function unitTone(status: string) {
  if (status === "available") return "nominal";
  if (status === "reserved" || status === "busy") return "warning";
  return "danger";
}

export function Responder({
  api,
  report,
}: {
  api: Api;
  report: (msg: string) => void;
}) {
  const view = useQuery(
    () => api.request(responderSnapshot, "/snapshots/responder"),
    report,
    [api],
  );
  const unit = view.value?.responder;
  const assignment = view.value?.assignment;
  const incidentId =
    assignment?.status !== "offered" ? assignment?.incident_id : undefined;
  const item = useQuery(
    () =>
      incidentId
        ? api.request(detail, `/incidents/${incidentId}`)
        : Promise.resolve(undefined),
    report,
    [api, incidentId],
  );
  const [point, setPoint] = useState<Point>();
  const [simulate, setSimulate] = useState(false);
  const [now, setNow] = useState(Date.now());
  const seq = useRef(0);
  const socket = useStream(
    api,
    async (channel) => {
      if (channel.startsWith("responder:"))
        return (await view.reload()).asOfSeq;
      if (channel.slice(9) === incidentId)
        return (await item.reload())?.asOfSeq ?? 0;
      return (await api.request(detail, `/incidents/${channel.slice(9)}`))
        .asOfSeq;
    },
    (event) => {
      if ("locSeq" in event) return;
      if (event.type === "assignment.failed_offline")
        report("Stand down. This incident was reassigned.");
      view.schedule();
      item.schedule();
    },
    report,
  );
  const send = useRef(socket.send);
  send.current = socket.send;
  useEffect(() => {
    if (unit) socket.watch(`responder:${unit.id}`, view.value?.asOfSeq ?? 0);
    if (incidentId && item.value?.id === incidentId)
      socket.watch(`incident:${incidentId}`, item.value.asOfSeq);
  }, [unit, view.value, incidentId, item.value, socket.watch]);
  // The responder feed reports offers and cancellations. Refresh duty and
  // mission state periodically to reflect actions made on a different device.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (
        assignment?.status === "offered" &&
        Date.now() > Date.parse(assignment.expires_at)
      )
        view.schedule();
    }, 250);
    return () => clearInterval(timer);
  }, [assignment, view.schedule]);
  const destination =
    item.value?.id === incidentId ? item.value?.location : undefined;
  const position = point ?? pointOf(unit, lagos) ?? lagos;
  const gps = useRef(position);
  gps.current = position;
  useEffect(() => {
    if (!unit || unit.status === "offline") return;
    const timer = setInterval(() => {
      if (simulate && destination) {
        const old = gps.current;
        gps.current = {
          lat: old.lat + (destination.lat - old.lat) * 0.23,
          lng: old.lng + (destination.lng - old.lng) * 0.23,
        };
        setPoint(gps.current);
      }
      const locSeq = Math.max(Date.now(), ++seq.current);
      seq.current = locSeq;
      send.current({
        type: "loc",
        ...gps.current,
        heading: 0,
        speed: simulate ? 12 : 0,
        accuracy: 10,
        locSeq,
      });
    }, 3000);
    return () => clearInterval(timer);
  }, [unit, simulate, destination]);
  const markers: Marker[] = [
    {
      ...position,
      id: "unit",
      label: unit?.unit_code ?? "Your unit",
      style: unit?.status === "offline" ? "offline" : "unit",
    },
  ];
  if (destination)
    markers.push({
      ...destination,
      id: "incident",
      label: "Incident",
      style: "incident",
    });
  const next =
    assignment?.status === "accepted"
      ? "en_route"
      : assignment?.status === "en_route"
        ? "on_scene"
        : assignment?.status === "on_scene"
          ? "completed"
          : undefined;
  const seconds =
    assignment?.status === "offered"
      ? Math.max(0, Math.ceil((Date.parse(assignment.expires_at) - now) / 1000))
      : 0;
  async function act(
    path: string,
    body: object,
    method = "POST",
    key?: string,
  ) {
    try {
      await api.request(z.unknown(), path, method, body, key);
      await view.reload();
    } catch (error) {
      report((error as Error).message);
    }
  }
  function locate() {
    navigator.geolocation?.getCurrentPosition(
      (p) => setPoint({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => report("GPS unavailable. Enable simulated movement."),
    );
  }
  return (
    <>
      <div className="heading">
        <div>
          <h1>Responder terminal</h1>
          <p className="muted mono">{unit?.unit_code ?? "Loading unit…"}</p>
        </div>
        <span className={`status-label ${socket.state}`}>
          {title(socket.state)}
        </span>
      </div>
      <div className="layout">
        <section className="map-frame">
          <LiveMap
            markers={markers}
            line={destination ? [position, destination] : undefined}
          />
        </section>
        <div className="stack">
          <section className="panel">
            <div className="panel-header">
              <h2>Duty status</h2>
              {unit && (
                <span className={`state-text ${unitTone(unit.status)}`}>
                  {title(unit.status)}
                </span>
              )}
            </div>
            {unit && (
              <>
                <div className="row">
                  <button
                    type="button"
                    className={unit.status === "offline" ? "primary" : ""}
                    disabled={!["available", "offline"].includes(unit.status)}
                    onClick={() =>
                      void act(
                        "/responders/me/availability",
                        { available: unit.status === "offline" },
                        "PUT",
                      )
                    }
                  >
                    {unit.status === "offline" ? "Go on duty" : "Go off duty"}
                  </button>
                  <button type="button" onClick={locate}>
                    Use GPS
                  </button>
                </div>
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={simulate}
                    onChange={(e) => setSimulate(e.target.checked)}
                  />
                  <span>Simulate movement</span>
                </label>
              </>
            )}
          </section>
          <section className="panel">
            <div className="panel-header">
              <h2>
                {assignment?.status === "offered"
                  ? "Incoming offer"
                  : "Active mission"}
              </h2>
              {assignment && assignment.status !== "offered" && (
                <span className="state-text nominal">
                  {title(assignment.status)}
                </span>
              )}
            </div>
            {!assignment ? (
              <p className="muted">
                {unit ? "No active assignment." : "Loading assignment…"}
              </p>
            ) : (
              <>
                <div className="meta-line">
                  <strong>{title(assignment.type_code)}</strong>
                  {assignment.distance_m && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">
                        {(Number(assignment.distance_m) / 1000).toFixed(1)} km
                        away
                      </span>
                    </>
                  )}
                </div>
                {assignment.status === "offered" ? (
                  <>
                    <div className="countdown-box">
                      <span className="muted">Offer window</span>
                      <div className="countdown" role="timer">
                        {seconds} s
                      </div>
                    </div>
                    <div className="row">
                      {["accept", "decline"].map((action) => (
                        <button
                          type="button"
                          key={action}
                          className={action === "accept" ? "primary" : ""}
                          disabled={!seconds}
                          onClick={() =>
                            void act(
                              `/offers/${assignment.id}/${action}`,
                              {},
                              "POST",
                              crypto.randomUUID(),
                            )
                          }
                        >
                          {title(action)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  next && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        void act(`/assignments/${assignment.id}/status`, {
                          status: next,
                        })
                      }
                    >
                      {title(next)}
                    </button>
                  )
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
