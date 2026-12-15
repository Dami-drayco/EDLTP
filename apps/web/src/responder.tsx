import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  detail,
  pointOf,
  responderSnapshot,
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
import { lagos, LiveMap, type Marker } from "./map.js";
import { FloatingPanel } from "./floating-panel.js";
import { useQuery, useStream } from "./live.js";
import { VoiceCall } from "./call.js";
import type { Api } from "./api.js";
import { CheckCircleIcon as CheckCircle } from "@phosphor-icons/react/dist/csr/CheckCircle";
import { CrosshairIcon as Crosshair } from "@phosphor-icons/react/dist/csr/Crosshair";
import { GaugeIcon as Gauge } from "@phosphor-icons/react/dist/csr/Gauge";
import { MapPinIcon as MapPin } from "@phosphor-icons/react/dist/csr/MapPin";
import { PathIcon as Path } from "@phosphor-icons/react/dist/csr/Path";
import { PowerIcon as Power } from "@phosphor-icons/react/dist/csr/Power";
import { SirenIcon as Siren } from "@phosphor-icons/react/dist/csr/Siren";
import { TimerIcon as Timer } from "@phosphor-icons/react/dist/csr/Timer";
import { XCircleIcon as XCircle } from "@phosphor-icons/react/dist/csr/XCircle";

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
  const liveGps = useLiveLocation();

  useEffect(() => {
    if (liveGps.point && !simulate) {
      setPoint(liveGps.point);
    }
  }, [liveGps.point, simulate]);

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
  const position = point ?? liveGps.point ?? pointOf(unit, lagos) ?? lagos;
  const gps = useRef(position);
  gps.current = position;

  const road = useRoadRoutes(api, position, destination);
  const selectedRouteRef = useRef(road.selectedRoute);
  selectedRouteRef.current = road.selectedRoute;

  const unitAddress = useAddress(api, position);
  const destinationAddress = useAddress(api, destination);

  useEffect(() => {
    if (!unit || unit.status === "offline") return;

    const transmit = () => {
      const locSeq = Math.max(Date.now(), ++seq.current);
      seq.current = locSeq;
      send.current({
        type: "loc",
        ...gps.current,
        heading: 0,
        speed: simulate ? 12 : 0,
        accuracy: liveGps.accuracy ?? 10,
        locSeq,
      });
    };

    // Push immediate live coordinates on duty start or GPS update
    transmit();

    const timer = setInterval(() => {
      if (simulate && destination) {
        const old = gps.current;
        const coords = selectedRouteRef.current?.coordinates;
        if (coords && coords.length > 2) {
          let nearestIdx = 0;
          let bestDist = Infinity;
          for (let i = 0; i < coords.length; i += 1) {
            const c = coords[i];
            if (!c) continue;
            const d = (c.lat - old.lat) ** 2 + (c.lng - old.lng) ** 2;
            if (d < bestDist) {
              bestDist = d;
              nearestIdx = i;
            }
          }
          const stepAhead = Math.max(2, Math.ceil(coords.length * 0.08));
          const nextIdx = Math.min(coords.length - 1, nearestIdx + stepAhead);
          const nextPt = coords[nextIdx] ?? destination;
          gps.current = { lat: nextPt.lat, lng: nextPt.lng };
        } else {
          gps.current = {
            lat: old.lat + (destination.lat - old.lat) * 0.23,
            lng: old.lng + (destination.lng - old.lng) * 0.23,
          };
        }
        setPoint(gps.current);
      }
      transmit();
    }, 2500);

    return () => clearInterval(timer);
  }, [unit, simulate, destination, liveGps.point, liveGps.accuracy]);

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
      label: destinationAddress.shortAddress || "Requester location",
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
    setSimulate(false);
    if (liveGps.point) {
      setPoint(liveGps.point);
    }
    liveGps.locate(report);
  }

  return (
    <>
      <div className="heading">
        <div>
          <h1>{assignment?.status === "offered" ? "Incoming offer" : assignment ? "En route" : "Responder"}</h1>
          <p className="muted">
            <span className="mono">{unit?.unit_code ?? "Loading unit…"}</span>
            {unit && ` · ${unitAddress.shortAddress}`}
          </p>
        </div>
        <span className={`status-label ${socket.state}`}>
          {title(socket.state)}
        </span>
      </div>
      <div className="layout map-sheet-layout">
        <section className="map-frame">
          <LiveMap
            markers={markers}
            userLocation={liveGps.point ?? position}
            routes={destination ? road.routes : undefined}
            selectedRouteIndex={road.selectedIndex}
            onSelectRoute={destination ? road.setSelectedIndex : undefined}
            focusKey={incidentId}
            onLocate={() => liveGps.locate(report)}
          />
        </section>
        <FloatingPanel id="responder" label="Responder panel">
          <section className="panel">
            <div className="panel-header">
              <h2><Gauge aria-hidden="true" /> Duty status</h2>
              {unit && (
                <span className={`state-text ${unitTone(unit.status)}`}>
                  {title(unit.status)}
                </span>
              )}
            </div>
            {unit && (
              <>
                <div className="address-card">
                  <span className="address-kicker">
                    {liveGps.status === "live"
                      ? "Live GPS position"
                      : "Unit position"}
                  </span>
                  <strong>{unitAddress.address}</strong>
                </div>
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
                    <Power aria-hidden="true" /> {unit.status === "offline" ? "Go on duty" : "Go off duty"}
                  </button>
                  <button type="button" onClick={locate}>
                    <Crosshair aria-hidden="true" /> Use my location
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
          <section
            className={
              assignment?.status === "offered" ? "panel mission-first" : "panel"
            }
          >
            <div className="panel-header">
              <h2>
                <Siren aria-hidden="true" /> {assignment?.status === "offered"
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
                <div className="eta-hero">
                  <div>
                    <span className="address-kicker">
                      {assignment.status === "offered"
                        ? "New request near you"
                        : road.selectedRoute
                          ? "Time to requester"
                          : "Distance to requester"}
                    </span>
                    <div className="eta-big">
                      {road.selectedRoute
                        ? formatDuration(road.selectedRoute.durationSeconds)
                        : assignment.distance_m
                          ? `${(Number(assignment.distance_m) / 1000).toFixed(1)} km`
                          : "—"}
                    </div>
                    <span className="muted">
                      {road.selectedRoute
                        ? `${formatDistance(road.selectedRoute.distanceMeters)} · follow the red route`
                        : "Follow the route on the map"}
                    </span>
                  </div>
                  <span className="state-text nominal">
                    {title(assignment.status)}
                  </span>
                </div>
                {["accepted", "en_route", "on_scene"].includes(assignment.status) && (
                  <VoiceCall
                    api={api}
                    send={socket.send}
                    incidentId={assignment.incident_id}
                    report={report}
                    peers={[
                      { role: "requester", label: "Requester" },
                      { role: "dispatcher", label: "Dispatch desk" },
                    ]}
                  />
                )}
                <div className="meta-line">
                  <strong>{title(assignment.type_code)}</strong>
                  {road.selectedRoute ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">
                        {formatDuration(road.selectedRoute.durationSeconds)} (
                        {formatDistance(road.selectedRoute.distanceMeters)})
                      </span>
                    </>
                  ) : (
                    assignment.distance_m && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular">
                          {(Number(assignment.distance_m) / 1000).toFixed(1)} km
                          away
                        </span>
                      </>
                    )
                  )}
                </div>
                {destination && (
                  <div className="address-card">
                    <span className="address-kicker"><MapPin aria-hidden="true" /> Requester destination</span>
                    <strong>{destinationAddress.address}</strong>
                  </div>
                )}
                {assignment.status === "offered" ? (
                  <>
                    <div className="countdown-box">
                      <span className="muted"><Timer aria-hidden="true" /> Offer window</span>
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
                          {action === "accept" ? <CheckCircle aria-hidden="true" /> : <XCircle aria-hidden="true" />} {title(action)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    {next && (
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
                    )}
                    {road.routes.length > 0 && road.selectedRoute && (
                      <div className="divider">
                        <div className="panel-header">
                          <h3><Path aria-hidden="true" /> Turn-by-turn directions</h3>
                          <span className="muted tabular">
                            {formatDuration(road.selectedRoute.durationSeconds)}
                          </span>
                        </div>
                        {road.routes.length > 1 && (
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
                        )}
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
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </FloatingPanel>
      </div>
    </>
  );
}
