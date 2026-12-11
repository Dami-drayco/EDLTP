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
import {
  formatDistance,
  formatDuration,
  searchAddresses,
  useAddress,
  useLiveLocation,
  useRoadRoutes,
  type SearchResult,
} from "./geo.js";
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
  const [pin, setPin] = useState<Point>(lagos);
  const [manualPin, setManualPin] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [note, setNote] = useState("");
  const [moving, setMoving] = useState<{ id: string; point: Point }>();
  const [busy, setBusy] = useState(false);
  const liveGps = useLiveLocation();

  useEffect(() => {
    if (liveGps.point && !manualPin && !selected) {
      setPin(liveGps.point);
    }
  }, [liveGps.point, manualPin, selected]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let activeReq = true;
    setSearching(true);
    const timer = setTimeout(() => {
      void searchAddresses(api, trimmed, liveGps.point ?? pin)
        .then((items) => {
          if (activeReq) {
            setSearchResults(items);
            setSearching(false);
          }
        })
        .catch(() => {
          if (activeReq) {
            setSearchResults([]);
            setSearching(false);
          }
        });
    }, 300);
    return () => {
      activeReq = false;
      clearTimeout(timer);
    };
  }, [api, searchQuery, liveGps.point, pin]);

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
  const destination = current?.location;
  const targetPoint = destination ?? pin;
  const incidentAddress = useAddress(api, targetPoint);

  const matchingPoint =
    tracked && moving?.id === tracked.id ? moving.point : pointOf(tracked);
  const unitAddress = useAddress(api, matchingPoint);

  const road = useRoadRoutes(
    api,
    tracked && matchingPoint && destination ? matchingPoint : null,
    destination ?? null,
  );

  const markers: Marker[] = [
    {
      ...targetPoint,
      id: "incident",
      label: current
        ? incidentAddress.shortAddress || "Incident location"
        : incidentAddress.shortAddress || "Request location",
      style: current ? "incident" : "pin",
    },
  ];
  if (tracked && matchingPoint)
    markers.push({
      ...matchingPoint,
      id: tracked.id,
      label: tracked.unitCode,
      style: "unit",
    });

  const fallbackEta =
    matchingPoint && destination
      ? Math.hypot(
          (matchingPoint.lat - destination.lat) * 111000,
          (matchingPoint.lng - destination.lng) *
            111000 *
            Math.cos((destination.lat * Math.PI) / 180),
        ) / 12
      : tracked?.etaSeconds;

  const etaLabel = road.selectedRoute
    ? formatDuration(road.selectedRoute.durationSeconds)
    : fallbackEta === undefined || fallbackEta === null
      ? "—"
      : `${Math.max(1, Math.ceil(fallbackEta / 60))} min`;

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
    setManualPin(false);
    if (liveGps.point) {
      setPin(liveGps.point);
      setSearchQuery("");
      setSearchResults([]);
    }
    liveGps.locate(report);
  }

  function pickOnMap(point: Point) {
    setManualPin(true);
    setPin(point);
    setSearchResults([]);
  }

  return (
    <>
      <div className="heading">
        <div>
          <h1>Get help</h1>
          <p className="muted">
            {liveGps.status === "live"
              ? "Live GPS connected. Pin an address or track incoming units."
              : "Search a street address, tap the map, or follow a live response."}
          </p>
        </div>
        <span className={`status-label ${socket.state}`}>
          {title(socket.state)}
        </span>
      </div>
      <div className="layout">
        <section className="map-frame">
          <LiveMap
            markers={markers}
            pick={current ? undefined : pickOnMap}
            userLocation={liveGps.point}
            routes={current && tracked ? road.routes : undefined}
            selectedRouteIndex={road.selectedIndex}
            onSelectRoute={current && tracked ? road.setSelectedIndex : undefined}
            focusKey={current?.id}
            onLocate={() => liveGps.locate(report)}
          />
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
                <div className="address-card">
                  <span className="address-kicker">Incident address</span>
                  <strong>{incidentAddress.address}</strong>
                </div>
                {tracked && (
                  <div className="route-summary">
                    <div className="meta-line">
                      <strong className="mono">{tracked.unitCode}</strong>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">ETA {etaLabel}</span>
                      {road.selectedRoute && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular">
                            {formatDistance(road.selectedRoute.distanceMeters)}
                          </span>
                        </>
                      )}
                    </div>
                    {matchingPoint && (
                      <span className="muted">
                        Unit near {unitAddress.shortAddress}
                      </span>
                    )}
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
                  <div className="search-field">
                    <label>
                      Incident street or landmark
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search street, hospital, or landmark"
                      />
                    </label>
                    {(searching || searchResults.length > 0) && (
                      <div className="search-results" role="listbox">
                        {searching && !searchResults.length ? (
                          <div className="search-status muted">
                            Searching places…
                          </div>
                        ) : (
                          searchResults.map((res) => (
                            <button
                              type="button"
                              className="search-option"
                              key={`${res.lat}-${res.lng}-${res.label}`}
                              onClick={() => {
                                setManualPin(true);
                                setPin({ lat: res.lat, lng: res.lng });
                                setSearchQuery(res.shortLabel);
                                setSearchResults([]);
                              }}
                            >
                              <strong>{res.shortLabel}</strong>
                              <span className="muted">{res.label}</span>
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                  <div className="address-card">
                    <span className="address-kicker">
                      {liveGps.status === "live" && !manualPin
                        ? "Using live location"
                        : "Selected address"}
                    </span>
                    <strong>{incidentAddress.address}</strong>
                  </div>
                  <label>
                    Optional note
                    <textarea
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={500}
                    />
                  </label>
                  <div className="row">
                    <button type="button" onClick={gps}>
                      Use my location
                    </button>
                    <span className="muted">
                      Or click anywhere on the map to move the pin.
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
