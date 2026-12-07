import { useEffect, useState } from "react";
import { z } from "zod";
import { LiveMap, lagos, type Marker } from "./map.js";
import {
  active,
  catalog,
  detail,
  incident,
  pointOf,
  title,
  type Point,
} from "./models.js";
import type { Api } from "./api.js";
import { useQuery, useStream } from "./live.js";

function statusTone(status: string) {
  if (["resolved", "on_scene", "en_route", "assigned"].includes(status))
    return "nominal";
  if (["offered", "matching", "unmatched"].includes(status)) return "warning";
  if (status === "cancelled") return "danger";
  return "";
}

export function Requester({
  api,
  report,
}: {
  api: Api;
  report: (msg: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const [type, setType] = useState("");
  const [pin, setPin] = useState(lagos);
  const [note, setNote] = useState("");
  const [moving, setMoving] = useState<{ id: string; point: Point }>();
  const [busy, setBusy] = useState(false);
  const types = useQuery(
    () => api.request(catalog, "/incident-types"),
    report,
    [api],
  );
  const list = useQuery(
    () =>
      api.request(
        z.object({ incidents: z.array(incident) }),
        "/incidents/mine",
      ),
    report,
    [api],
  );
  const view = useQuery(
    () =>
      selected
        ? api.request(detail, `/incidents/${selected}`)
        : Promise.resolve(undefined),
    report,
    [api, selected],
  );
  const socket = useStream(
    api,
    async (channel) => {
      const id = channel.slice(9);
      if (id === selected) return (await view.reload())?.asOfSeq ?? 0;
      return (await api.request(detail, `/incidents/${id}`)).asOfSeq;
    },
    (event) => {
      if (event.ch !== `incident:${selected}`) return;
      if ("locSeq" in event)
        setMoving({ id: event.data.responderId, point: event.data });
      else {
        view.schedule();
        list.schedule();
      }
    },
    report,
  );
  useEffect(() => {
    if (view.value?.id === selected && selected)
      socket.watch(`incident:${selected}`, view.value.asOfSeq);
  }, [selected, view.value, socket.watch]);
  const current = view.value?.id === selected ? view.value : undefined;
  const tracked = current?.tracking;
  const markers: Marker[] = [
    {
      ...(current?.location ?? pin),
      id: "incident",
      label: current ? "Incident location" : "Request location",
      style: current ? "incident" : "pin",
    },
  ];
  const matchingPoint =
    tracked && moving?.id === tracked.id ? moving.point : pointOf(tracked);
  if (tracked && matchingPoint)
    markers.push({
      ...matchingPoint,
      id: tracked.id,
      label: tracked.unitCode,
      style: "unit",
    });
  const destination = current?.location;
  const eta =
    matchingPoint && destination
      ? Math.hypot(
          (matchingPoint.lat - destination.lat) * 111000,
          (matchingPoint.lng - destination.lng) *
            111000 *
            Math.cos((destination.lat * Math.PI) / 180),
        ) / 12
      : tracked?.etaSeconds;
  const selectedType = type || types.value?.types[0]?.code || "";
  async function create() {
    setBusy(true);
    try {
      const item = await api.request(
        z.object({ id: z.uuid() }),
        "/incidents",
        "POST",
        { ...pin, note, typeCode: selectedType },
        crypto.randomUUID(),
      );
      setSelected(item.id);
      list.schedule();
    } catch (error) {
      report((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    try {
      await api.request(
        z.object({ id: z.uuid() }),
        `/incidents/${selected}/cancel`,
        "POST",
        {},
      );
      await view.reload();
    } catch (error) {
      report((error as Error).message);
    }
  }
  function gps() {
    navigator.geolocation?.getCurrentPosition(
      (p) => setPin({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => report("GPS unavailable. Choose a location on the map."),
    );
  }
  return (
    <>
      <div className="heading">
        <div>
          <h1>Get help</h1>
          <p className="muted">Report an incident or follow a response.</p>
        </div>
        <span className={`status-label ${socket.state}`}>
          {title(socket.state)}
        </span>
      </div>
      <div className="layout">
        <section className="map-frame">
          <LiveMap markers={markers} pick={current ? undefined : setPin} />
        </section>
        <div className="stack">
          <section className="panel">
            <div className="panel-header">
              <h2>{current ? "Incident status" : "New emergency"}</h2>
              {current && (
                <span className={`state-text ${statusTone(current.status)}`}>
                  {title(current.status)}
                </span>
              )}
            </div>
            {selected && !current && <p role="status">Loading incident…</p>}
            {current ? (
              <>
                {tracked && (
                  <div className="meta-line">
                    <strong className="mono">{tracked.unitCode}</strong>
                    <span aria-hidden="true">·</span>
                    <span className="tabular">
                      ETA{" "}
                      {eta === undefined || eta === null
                        ? "—"
                        : `${Math.max(0, Math.ceil(eta / 60))} min`}
                    </span>
                  </div>
                )}
                <ol className="timeline">
                  {current.history.map((event) => (
                    <li key={event.seq}>
                      <span>{title(String(event.data.status ?? event.type))}</span>
                      <time>
                        {new Date(event.created_at).toLocaleTimeString()}
                      </time>
                    </li>
                  ))}
                </ol>
                <div className="row divider">
                  {active(current.status) && current.status !== "on_scene" && (
                    <button
                      type="button"
                      className="danger"
                      onClick={() => void cancel()}
                    >
                      Cancel request
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelected("");
                      setMoving(undefined);
                    }}
                  >
                    New report
                  </button>
                </div>
              </>
            ) : (
              !selected && (
                <>
                  <label>
                    Emergency type
                    <select
                      value={selectedType}
                      onChange={(e) => setType(e.target.value)}
                    >
                      {types.value?.types.map((item) => (
                        <option key={item.code} value={item.code}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Optional note
                    <textarea
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={500}
                    />
                  </label>
                  <p className="muted">
                    Select a point on the map or use your current coordinates.
                  </p>
                  <div className="row">
                    <button type="button" onClick={gps}>
                      Use GPS
                    </button>
                    <span className="muted mono">
                      {pin.lat.toFixed(4)}, {pin.lng.toFixed(4)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={!selectedType || busy}
                    onClick={() => void create()}
                  >
                    Send help request
                  </button>
                </>
              )
            )}
          </section>
          <section className="panel">
            <div className="panel-header">
              <h2>Your incidents</h2>
              <span className="muted mono">
                {list.value?.incidents.length ?? 0}
              </span>
            </div>
            {list.value?.incidents.length ? (
              <div className="queue-list">
                {list.value.incidents.map((row) => (
                  <button
                    type="button"
                    className="queue-item"
                    aria-pressed={selected === row.id}
                    key={row.id}
                    onClick={() => setSelected(row.id)}
                  >
                    <strong>{title(row.type_code)}</strong>
                    <span>{title(row.status)}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted">
                {list.value ? "No incidents yet." : "Loading incidents…"}
              </p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
