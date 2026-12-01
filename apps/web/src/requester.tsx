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
        <span className={`pill ${socket.state}`}>{title(socket.state)}</span>
      </div>
      <div className="layout">
        <section className="map-frame">
          <LiveMap markers={markers} pick={current ? undefined : setPin} />
        </section>
        <div className="stack">
          <section className="panel">
            <h2>{current ? "Incident status" : "New emergency"}</h2>
            {selected && !current && <p role="status">Loading incident…</p>}
            {current ? (
              <>
                <span className="pill">{title(current.status)}</span>
                {tracked && (
                  <p>
                    <strong>{tracked.unitCode}</strong> · ETA{" "}
                    {eta === undefined || eta === null
                      ? "—"
                      : `${Math.max(0, Math.ceil(eta / 60))} min`}
                  </p>
                )}
                <ol className="timeline">
                  {current.history.map((event) => (
                    <li key={event.seq}>
                      {title(String(event.data.status ?? event.type))}
                      <time>
                        {new Date(event.created_at).toLocaleTimeString()}
                      </time>
                    </li>
                  ))}
                </ol>
                {active(current.status) && current.status !== "on_scene" && (
                  <button onClick={() => void cancel()}>Cancel request</button>
                )}
                <button
                  onClick={() => {
                    setSelected("");
                    setMoving(undefined);
                  }}
                >
                  New report
                </button>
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
                    Choose a point on the map or use your current location.
                  </p>
                  <div className="row">
                    <button onClick={gps}>Use GPS</button>
                    <span className="muted">
                      {pin.lat.toFixed(4)}, {pin.lng.toFixed(4)}
                    </span>
                  </div>
                  <button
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
            <h2>Your incidents</h2>
            {list.value?.incidents.length ? (
              list.value.incidents.map((row) => (
                <button key={row.id} onClick={() => setSelected(row.id)}>
                  {title(row.type_code)} · {title(row.status)}
                </button>
              ))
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
