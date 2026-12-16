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
import {
  NIGERIA_LGA_COUNT,
  NIGERIA_STATES,
  NIGERIA_STATE_COUNT,
  areaLabel,
  stateById,
} from "../../../packages/shared/src/nigeria.js";
import { hospitalsForState } from "../../../packages/shared/src/hospitals.js";
import { useQuery, useStream } from "./live.js";
import { InstallAppCard } from "./install-app.js";
import { VoiceCall } from "./call.js";
import { AmbulanceIcon as Ambulance } from "@phosphor-icons/react/dist/csr/Ambulance";
import { BuildingsIcon as Buildings } from "@phosphor-icons/react/dist/csr/Buildings";
import { CameraIcon as Camera } from "@phosphor-icons/react/dist/csr/Camera";
import { CarIcon as Car } from "@phosphor-icons/react/dist/csr/Car";
import { ChatsIcon as ChatsIcon2 } from "@phosphor-icons/react/dist/csr/Chats";
import { CheckIcon as Check } from "@phosphor-icons/react/dist/csr/Check";
import { CrosshairIcon as Crosshair } from "@phosphor-icons/react/dist/csr/Crosshair";
import { FireIcon as Fire } from "@phosphor-icons/react/dist/csr/Fire";
import { FirstAidIcon as FirstAidIcon2 } from "@phosphor-icons/react/dist/csr/FirstAid";
import { HeadsetIcon as Headset } from "@phosphor-icons/react/dist/csr/Headset";
import { HospitalIcon as Hospital } from "@phosphor-icons/react/dist/csr/Hospital";
import { HouseIcon as House } from "@phosphor-icons/react/dist/csr/House";
import { MapPinIcon as MapPin } from "@phosphor-icons/react/dist/csr/MapPin";
import { MinusIcon as Minus } from "@phosphor-icons/react/dist/csr/Minus";
import { PaperPlaneTiltIcon as PaperPlaneTilt } from "@phosphor-icons/react/dist/csr/PaperPlaneTilt";
import { PhoneCallIcon as PhoneCall } from "@phosphor-icons/react/dist/csr/PhoneCall";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { ShieldPlusIcon as ShieldPlus } from "@phosphor-icons/react/dist/csr/ShieldPlus";
import { StethoscopeIcon as Stethoscope } from "@phosphor-icons/react/dist/csr/Stethoscope";
import { UserCircleIcon as UserCircle } from "@phosphor-icons/react/dist/csr/UserCircle";
import { WavesIcon as Waves } from "@phosphor-icons/react/dist/csr/Waves";

function statusTone(status: string) {
  if (["resolved", "on_scene", "en_route", "assigned"].includes(status))
    return "nominal";
  if (["offered", "matching", "unmatched"].includes(status)) return "warning";
  if (status === "cancelled") return "danger";
  return "";
}


const requestTypes = [
  { label: "Ambulance", code: "medical_general", tint: "rose", Icon: Ambulance },
  { label: "Fire Emergency", code: "fire_structure", tint: "amber", Icon: Fire },
  { label: "Rescue Ops", code: "crime_in_progress", tint: "slate", Icon: ShieldPlus },
  { label: "Road Accident", code: "accident_injury", tint: "pink", Icon: Car },
  { label: "Building Collapse", code: "fire_small", tint: "violet", Icon: Buildings },
  { label: "Flood / Water", code: "crime_report", tint: "blue", Icon: Waves },
] as const;

function timeAgo(iso: string) {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `${hrs} hr ago` : `${Math.round(hrs / 24)} d ago`;
}

function statusPill(status: string) {
  if (status === "resolved") return "resolved";
  if (["en_route", "assigned", "offered", "on_scene"].includes(status)) return "enroute";
  if (status === "cancelled") return "cancelled";
  return "pending";
}


export type ReqSection = "home" | "firstaid" | "chats" | "profile";

const firstAid = [
  { title: "CPR — not breathing", mins: "2 min", steps: ["Call 112 first, or send someone to call.", "Push hard and fast in the centre of the chest, 100–120 pushes a minute.", "Push about 5 cm deep. Let the chest come back up each time.", "Keep going until help arrives or the person breathes normally."] },
  { title: "Heavy bleeding", mins: "1 min", steps: ["Press firmly on the wound with a clean cloth.", "Keep pressing — do not lift to check.", "If blood soaks through, add another cloth on top.", "Raise the limb if you can. Call 112."] },
  { title: "Burns", mins: "1 min", steps: ["Cool the burn under running water for 20 minutes.", "Remove jewellery near the burn if it comes off easily.", "Cover loosely with cling film or a clean cloth.", "Do not apply butter, oil or toothpaste."] },
  { title: "Choking", mins: "1 min", steps: ["Ask: can you cough or speak? Encourage coughing.", "Give up to 5 firm back blows between the shoulder blades.", "Then up to 5 abdominal thrusts, pulling in and up.", "Call 112 if the blockage does not clear."] },
  { title: "Broken bone / fracture", mins: "2 min", steps: ["Keep the injured part still and supported.", "Do not try to straighten it.", "Cover any wound with a clean dressing.", "Call 112, especially for leg, hip or back injuries."] },
  { title: "Fainting / collapse", mins: "1 min", steps: ["Lay the person flat and raise their legs.", "Loosen tight clothing, keep them warm.", "If not breathing normally, start CPR and call 112.", "Do not give food or drink until fully recovered."] },
] as const;

export interface Area { stateId: string; lga: string }
const defaultArea: Area = { stateId: "lagos", lga: "Ikeja" };
function loadArea(): Area {
  try {
    const saved = JSON.parse(localStorage.getItem("edltp-area") ?? "{}") as Partial<Area>;
    const state = stateById(saved.stateId);
    if (state && saved.lga && state.lgas.includes(saved.lga))
      return { stateId: state.id, lga: saved.lga };
  } catch { /* fall through */ }
  return defaultArea;
}
function saveArea(area: Area) {
  try { localStorage.setItem("edltp-area", JSON.stringify(area)); } catch { /* demo */ }
}

function AreaSelector({ area, onChange, compact = false }: {
  area: Area; onChange: (area: Area) => void; compact?: boolean;
}) {
  const state = stateById(area.stateId) ?? NIGERIA_STATES[0]!;
  return (
    <div className={compact ? "area-selector compact" : "area-selector"}>
      <label>
        State
        <select
          aria-label="State"
          value={area.stateId}
          onChange={(e) => {
            const next = stateById(e.target.value);
            if (next) onChange({ stateId: next.id, lga: next.lgas[0] ?? "" });
          }}
        >
          {NIGERIA_STATES.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </label>
      <label>
        LGA
        <select
          aria-label="Local Government Area"
          value={area.lga}
          onChange={(e) => onChange({ stateId: area.stateId, lga: e.target.value })}
        >
          {state.lgas.map((lga) => (
            <option key={lga} value={lga}>{lga}</option>
          ))}
        </select>
      </label>
      <p className="muted area-coverage">
        Covering all {NIGERIA_STATE_COUNT} states/FCT · {NIGERIA_LGA_COUNT} LGAs · {state.name} capital {state.capital}
      </p>
    </div>
  );
}

type Medical = { name: string; blood: string; allergies: string; conditions: string; meds: string; contact: string; height: string; weight: string; bp: string; pulse: string };
const emptyMedical: Medical = { name: "", blood: "", allergies: "", conditions: "", meds: "", contact: "", height: "", weight: "", bp: "", pulse: "" };
function loadMedical(): Medical {
  try { return { ...emptyMedical, ...(JSON.parse(localStorage.getItem("edltp-medical-id") ?? "{}") as Partial<Medical>) }; } catch { return emptyMedical; }
}

function FirstAid() {
  const [open, setOpen] = useState(0);
  return (
    <div className="feature-wrap">
      <div className="feature-head"><h2>First Aid guides</h2><p className="muted">Simple steps while help is on the way. In a life-threatening emergency, call <strong>112</strong> first.</p></div>
      <div className="guide-grid">
        {firstAid.map((g, i) => (
          <section className="panel guide-card" key={g.title}>
            <button type="button" className="guide-toggle" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
              <span><strong>{g.title}</strong><small>{g.mins} read</small></span><span aria-hidden="true">{open === i ? <Minus /> : <Plus />}</span>
            </button>
            {open === i && <ol className="guide-steps">{g.steps.map((step) => <li key={step}>{step}</li>)}</ol>}
          </section>
        ))}
      </div>
      <p className="demo-note">Guides are general information, not medical advice.</p>
    </div>
  );
}

function Chats() {
  const threads = [
    { id: "dispatch", name: "Dispatch desk", role: "Emergency coordination", preview: "Your request is with the nearest unit." },
    { id: "medic", name: "Medic consult", role: "Demo consult — not a real clinician", preview: "Tell me what happened and when it started." },
  ] as const;
  const [activeThread, setActiveThread] = useState<string>("dispatch");
  const [messages, setMessages] = useState<Record<string, { from: string; text: string }[]>>({
    dispatch: [{ from: "them", text: "Hello, this is the dispatch desk (demo). Send your location and what happened." }],
    medic: [{ from: "them", text: "Demo consult only — for real emergencies call 112. What symptoms are you seeing?" }],
  });
  const [draft, setDraft] = useState("");
  function send() {
    const text = draft.trim(); if (!text) return;
    setDraft("");
    setMessages((m) => ({ ...m, [activeThread]: [...(m[activeThread] ?? []), { from: "me", text }] }));
    setTimeout(() => setMessages((m) => ({ ...m, [activeThread]: [...(m[activeThread] ?? []), { from: "them", text: "Received (demo auto-reply — no real operator is connected yet). Keep the person safe and stay on this screen." }] })), 700);
  }
  return (
    <div className="feature-wrap">
      <div className="feature-head"><h2>Chats / Consult</h2><p className="muted">Demo chat — messages stay on this device, no real operator yet.</p></div>
      <div className="chat-layout">
        <div className="panel chat-threads">
          {threads.map((t) => (
            <button type="button" key={t.id} className="chat-thread" aria-pressed={activeThread === t.id} onClick={() => setActiveThread(t.id)}>
              <span className="chat-avatar" aria-hidden="true">{t.id === "medic" ? <Stethoscope /> : <Headset />}</span>
              <span><strong>{t.name}</strong><small>{t.role}</small><small>{t.preview}</small></span>
            </button>
          ))}
        </div>
        <section className="panel chat-box" aria-label="Chat messages">
          <div className="chat-msgs">
            {(messages[activeThread] ?? []).map((m, i) => <p key={i} className={`chat-bubble ${m.from}`}>{m.text}</p>)}
          </div>
          <div className="chat-send">
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Type a message…" aria-label="Chat message" onKeyDown={(e) => { if (e.key === "Enter") send(); }} />
            <button type="button" className="primary" onClick={send}><PaperPlaneTilt aria-hidden="true" /> Send</button>
          </div>
        </section>
      </div>
    </div>
  );
}

function Profile({ area, onArea }: { area: Area; onArea: (area: Area) => void }) {
  const [med, setMed] = useState<Medical>(loadMedical);
  const [saved, setSaved] = useState(false);
  const field = (label: string, key: keyof Medical, placeholder: string) => (
    <label>{label}<input value={med[key]} placeholder={placeholder} onChange={(e) => { setMed({ ...med, [key]: e.target.value }); setSaved(false); }} /></label>
  );
  return (
    <div className="feature-wrap">
      <div className="feature-head"><h2>Profile &amp; Medical ID</h2><p className="muted">Saved only on this device (demo). Shown to responders only in a real deployment.</p></div>
      <div className="profile-grid">
        <section className="panel medical-card" aria-label="Medical ID card">
          <span className="address-kicker">Medical ID</span>
          <strong className="medical-name">{med.name || "Your name"}</strong>
          <dl className="medical-dl">
            <div><dt>Blood</dt><dd>{med.blood || "—"}</dd></div>
            <div><dt>Allergies</dt><dd>{med.allergies || "—"}</dd></div>
            <div><dt>Conditions</dt><dd>{med.conditions || "—"}</dd></div>
            <div><dt>Medication</dt><dd>{med.meds || "—"}</dd></div>
            <div><dt>Emergency contact</dt><dd>{med.contact || "—"}</dd></div>
            <div><dt>Area</dt><dd>{areaLabel(area.stateId, area.lga)}</dd></div>
          </dl>
          <div className="vitals-row">
            <span>Height<strong>{med.height || "—"}</strong></span>
            <span>Weight<strong>{med.weight || "—"}</strong></span>
            <span>Blood pressure<strong>{med.bp || "—"}</strong></span>
            <span>Pulse<strong>{med.pulse || "—"}</strong></span>
          </div>
        </section>
        <section className="panel profile-form">
          <h3>Your area</h3>
          <AreaSelector area={area} onChange={onArea} />
          <div className="form-2col">
            {field("Full name", "name", "e.g. Adaeze Okafor")}
            {field("Blood group", "blood", "e.g. O+")}
            {field("Allergies", "allergies", "e.g. Penicillin")}
            {field("Conditions", "conditions", "e.g. Asthma")}
            {field("Medication", "meds", "e.g. Inhaler")}
            {field("Emergency contact", "contact", "Name + phone")}
            {field("Height", "height", "e.g. 172 cm")}
            {field("Weight", "weight", "e.g. 68 kg")}
            {field("Blood pressure", "bp", "e.g. 120/80")}
            {field("Pulse", "pulse", "e.g. 72 bpm")}
          </div>
          <button type="button" className="send-help" onClick={() => { localStorage.setItem("edltp-medical-id", JSON.stringify(med)); setSaved(true); }}>{saved ? <><Check aria-hidden="true" /> Saved</> : "Save Medical ID"}</button>
        </section>
      </div>
      <InstallAppCard />
    </div>
  );
}

function Hospitals({ area }: { area: Area }) {
  const state = stateById(area.stateId);
  const list = hospitalsForState(area.stateId);
  return (
    <section className="panel hospitals-panel">
      <div className="panel-header"><h2>Hospitals in {state?.name ?? "Nigeria"}</h2><span className="muted">{area.lga}</span></div>
      <div className="queue-list">
        {list.map((h) => (
          <div className="hospital-row" key={h.name}>
            <span className="hospital-icon" aria-hidden="true"><Hospital /></span>
            <span className="dispatch-main"><strong>{h.name}</strong><span className="muted">{h.area} · {h.type}</span></span>
            <span className="hospital-dist">{h.demo ? "Demo" : state?.capital}</span>
          </div>
        ))}
      </div>
      <p className="demo-note">Filtered to {state?.name}. Demo listings are labelled — not live bed/availability data.</p>
    </section>
  );
}

export function Requester({
  api,
  report,
  section = "home",
  onSection,
}: {
  api: Api;
  report: (msg: string) => void;
  section?: string;
  onSection?: (section: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const [type, setType] = useState("medical_general");
  const [category, setCategory] = useState("Ambulance");
  const [pin, setPin] = useState<Point>(lagos);
  const [manualPin, setManualPin] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [note, setNote] = useState("");
  const [moving, setMoving] = useState<{ id: string; point: Point }>();
  const [busy, setBusy] = useState(false);
  const [forWhom, setForWhom] = useState<"myself" | "someone">("myself");
  const [otherName, setOtherName] = useState("");
  const [otherPhone, setOtherPhone] = useState("");
  const [media, setMedia] = useState<{ url: string; kind: string; name: string }[]>([]);
  const [area, setArea] = useState<Area>(loadArea);
  const [showArea, setShowArea] = useState(false);
  function changeArea(next: Area) {
    setArea(next);
    saveArea(next);
    const state = stateById(next.stateId);
    // Only recentre on the state centroid when there is no live GPS pin;
    // never override a real GPS location just because the area changed.
    if (state && !liveGps.point) {
      setManualPin(true);
      setPin({ lat: state.lat, lng: state.lng });
    }
  }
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
        { ...pin, stateId: area.stateId, lga: area.lga, note: [`${area.lga}, ${stateById(area.stateId)?.name ?? area.stateId}`, forWhom === "someone" ? `For someone else: ${otherName || "unnamed"} ${otherPhone}`.trim() : "For myself", note].filter(Boolean).join(" — "), typeCode: selectedType },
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

  const home = !selected && section === "home";
  return (
    <>
      {home || (!selected && section !== "home") ? (
        <div className="rescue-head">
          <div className="rescue-brand">
            <span>
              <h1><span className="mobile-title">Rescue Dispatch</span><span className="desktop-title">Request help</span></h1>
              <span className="rescue-sub">{areaLabel(area.stateId, area.lga)}</span>
            </span>
          </div>
          <span className="call-pill" aria-label="Emergency number 112"><PhoneCall aria-hidden="true" /> 112</span>
        </div>
      ) : (
        <div className="heading">
          <div>
            <h1>Your request</h1>
            <p className="muted">Follow your unit live on the map.</p>
          </div>
          <span className={`status-label ${socket.state}`}>
            {title(socket.state)}
          </span>
        </div>
      )}
      {!selected && section !== "home" ? (
        <div className="rescue-home"><div className="feature-scroll">
          {section === "firstaid" && <FirstAid />}
          {section === "chats" && <Chats />}
          {section === "profile" && <Profile area={area} onArea={changeArea} />}
        </div></div>
      ) : (
      <div className={home ? "rescue-home" : "layout map-sheet-layout"}>
        {!home && (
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
        )}
        <div className={home ? "stack rescue-home-stack" : "stack sheet"}>
          <section className="panel home-panel">
            {!home && (
            <div className="panel-header">
              <h2>{current ? "Incident status" : "New emergency"}</h2>
              {current && (
                <span className={`state-text ${statusTone(current.status)}`}>
                  {title(current.status)}
                </span>
              )}
            </div>
            )}
            {selected && !current && <p role="status">Loading incident…</p>}
            {current ? (
              <>
                <div className="eta-hero">
                  <div>
                    <span className="address-kicker">
                      {tracked ? `${tracked.unitCode} is coming to you` : "Finding the nearest unit"}
                    </span>
                    <div className="eta-big">
                      {tracked ? etaLabel : "…"}
                    </div>
                    <span className="muted">
                      {tracked
                        ? road.selectedRoute
                          ? `${formatDistance(road.selectedRoute.distanceMeters)} away · live on the map`
                          : "Live on the map above"
                        : "We will show your unit here"}
                    </span>
                  </div>
                  <span className={`state-text ${statusTone(current.status)}`}>
                    {title(current.status)}
                  </span>
                </div>
                {current.status === "resolved" && (
                  <div className="resolved-banner" role="status">
                    <span className="resolved-check" aria-hidden="true"><Check weight="bold" /></span>
                    <div><strong>Help arrived</strong><p className="muted">This incident is resolved. Thank you for staying reachable.</p></div>
                  </div>
                )}
                {tracked && (
                  <VoiceCall
                    api={api}
                    send={socket.send}
                    incidentId={current.id}
                    report={report}
                    peers={[
                      { role: "responder", label: tracked.firstName ?? tracked.unitCode },
                      { role: "dispatcher", label: "Dispatch desk" },
                    ]}
                  />
                )}
                {!tracked && active(current.status) && (
                  <div className="awaiting" role="status">
                    <span className="awaiting-pulse" aria-hidden="true" />
                    <div><strong>Awaiting responder</strong><p className="muted">We are matching the nearest unit. Stay where you are if it is safe.</p></div>
                  </div>
                )}
                <div className="media-add">
                  <label className="media-btn">
                    <Camera aria-hidden="true" /> Add Photo / Video
                    <input type="file" accept="image/*,video/*" multiple hidden onChange={(e) => { const files = Array.from(e.target.files ?? []); setMedia((m) => [...m, ...files.map((f) => ({ url: URL.createObjectURL(f), kind: f.type.startsWith("video") ? "video" : "image", name: f.name }))]); }} />
                  </label>
                  <span className="muted">Preview only (demo) — not uploaded yet.</span>
                  {media.length > 0 && <div className="media-grid">{media.map((m) => m.kind === "video" ? <video key={m.url} src={m.url} controls /> : <img key={m.url} src={m.url} alt={m.name} />)}</div>}
                </div>
                <ol className="stages" aria-label="Request progress">
                  {["Sent", "Assigned", "En route", "On scene", "Done"].map(
                    (label, i) => {
                      const stage =
                        current.status === "resolved"
                          ? 4
                          : current.status === "on_scene"
                            ? 3
                            : current.status === "en_route"
                              ? 2
                              : ["assigned", "offered"].includes(current.status)
                                ? 1
                                : 0;
                      return (
                        <li
                          key={label}
                          className={
                            i < stage ? "done" : i === stage ? "current" : ""
                          }
                        >
                          {label}
                        </li>
                      );
                    },
                  )}
                </ol>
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
                  <div className="location-card">
                    <span className="location-icon" aria-hidden="true"><MapPin /></span>
                    <span className="location-copy">
                      <span className="location-kicker">Sending from</span>
                      <strong>{incidentAddress.shortAddress || areaLabel(area.stateId, area.lga)}</strong>
                      <span className="muted">{areaLabel(area.stateId, area.lga)}</span>
                    </span>
                    <button type="button" className="change-btn" aria-expanded={showArea} onClick={() => setShowArea(!showArea)}>Change</button>
                  </div>
                  {showArea && <AreaSelector area={area} onChange={changeArea} compact />}
                  <button
                    type="button"
                    className="sos-hero"
                    disabled={!selectedType || busy}
                    onClick={() => void create()}
                  >
                    <span className="sos-title">Emergency SOS</span>
                    <span className="sos-sub">Tap once. Help is dispatched to your location.</span>
                    <span className="sos-cta" aria-hidden="true">SEND SOS</span>
                  </button>
                  <div className="request-head">
                    <h3>Request by type</h3>
                    <span className="muted">6 services</span>
                  </div>
                  <div className="type-grid" role="group" aria-label="Request by type">
                    {requestTypes.map((item) => (
                      <button
                        type="button"
                        key={item.label}
                        className={`type-tile tint-${item.tint}`}
                        aria-pressed={category === item.label}
                        onClick={() => {
                          setCategory(item.label);
                          setType(item.code);
                        }}
                      >
                        <span className="type-icon"><item.Icon aria-hidden="true" /></span>
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                  <div className="detail-card">
                  <div className="for-whom" role="group" aria-label="Who is this request for?">
                    <button type="button" aria-pressed={forWhom === "myself"} onClick={() => setForWhom("myself")}>Myself</button>
                    <button type="button" aria-pressed={forWhom === "someone"} onClick={() => setForWhom("someone")}>Someone Else</button>
                  </div>
                  {forWhom === "someone" && (
                    <div className="form-2col for-other">
                      <label>Their name<input value={otherName} onChange={(e) => setOtherName(e.target.value)} placeholder="Person's name" /></label>
                      <label>Their phone<input value={otherPhone} onChange={(e) => setOtherPhone(e.target.value)} placeholder="Phone (optional)" inputMode="tel" /></label>
                    </div>
                  )}
                  <label htmlFor="emergency-detail">
                    Emergency detail
                    <select
                      id="emergency-detail"
                      aria-label="Emergency detail"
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
                  </div>
                  <details className="more-details">
                    <summary>Add street, landmark or note</summary>
                  <div className="search-field">
                    <label>
                      Incident street or landmark
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search street, hospital, or landmark"
                        autoComplete="street-address"
                        enterKeyHint="search"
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
                      placeholder="What happened? Any landmark nearby?"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={500}
                    />
                  </label>
                  <div className="row">
                    <button type="button" onClick={gps}>
                      <Crosshair aria-hidden="true" /> Use my location
                    </button>
                    <span className="muted">
                      Search above to change the pin.
                    </span>
                  </div>
                  </details>
                  <button
                    type="button"
                    className="primary send-help"
                    disabled={!selectedType || busy}
                    onClick={() => void create()}
                  >
                    <PaperPlaneTilt aria-hidden="true" /> Send help request
                  </button>
                </>
              )
            )}
          </section>
          <section className="panel recent-panel">
            <div className="panel-header">
              <h2>Recent dispatches</h2>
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
                    <span className="dispatch-main">
                      <strong>{title(row.type_code)}</strong>
                      <span className="muted">{row.state_id ? `${areaLabel(row.state_id, row.lga)} · ` : ""}{timeAgo(row.created_at)}</span>
                    </span>
                    <span className={`status-pill ${statusPill(row.status)}`}>
                      {title(row.status).toUpperCase()}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="muted">
                {list.value ? "No dispatches yet." : "Loading incidents…"}
              </p>
            )}
          </section>
          {home && <Hospitals area={area} />}
        </div>
      </div>
      )}
      <nav className="bottom-nav" aria-label="Requester sections">
        {([['home','Home',House],['firstaid','First Aid',FirstAidIcon2],['chats','Chats',ChatsIcon2],['profile','Profile',UserCircle]] as const).map(([key,label,Icon]) => (
          <button type="button" key={key} aria-pressed={section === key && !selected} className={section === key && !selected ? 'active' : ''} onClick={() => { setSelected(''); onSection?.(key); }}><Icon aria-hidden="true" /><span>{label}</span></button>
        ))}
      </nav>
    </>
  );
}
