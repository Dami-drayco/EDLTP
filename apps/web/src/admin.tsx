import { useMemo, useState } from "react";
import { z } from "zod";
import { auditRows, dispatchSnapshot, smsRows, title } from "./models.js";
import { useQuery } from "./live.js";
import { LiveMap, type Marker } from "./map.js";
import { FloatingPanel } from "./floating-panel.js";
import { InstallAppCard } from "./install-app.js";
import type { Api } from "./api.js";
import { NIGERIA_LGA_COUNT, NIGERIA_STATES, NIGERIA_STATE_COUNT, areaLabel } from "../../../packages/shared/src/nigeria.js";
import { HOSPITAL_SEED, hospitalsForState } from "../../../packages/shared/src/hospitals.js";
import { AmbulanceIcon as Ambulance } from "@phosphor-icons/react/dist/csr/Ambulance";
import { BellIcon as Bell } from "@phosphor-icons/react/dist/csr/Bell";
import { CaretDownIcon as CaretDown } from "@phosphor-icons/react/dist/csr/CaretDown";
import { CarIcon as Car } from "@phosphor-icons/react/dist/csr/Car";
import { CheckIcon as Check } from "@phosphor-icons/react/dist/csr/Check";
import { CheckCircleIcon as CheckCircle } from "@phosphor-icons/react/dist/csr/CheckCircle";
import { FireIcon as Fire } from "@phosphor-icons/react/dist/csr/Fire";
import { ChatTextIcon as ChatText } from "@phosphor-icons/react/dist/csr/ChatText";
import { ClipboardTextIcon as ClipboardText } from "@phosphor-icons/react/dist/csr/ClipboardText";
import { GaugeIcon as Gauge } from "@phosphor-icons/react/dist/csr/Gauge";
import { HouseIcon as House } from "@phosphor-icons/react/dist/csr/House";
import { ListChecksIcon as ListChecks } from "@phosphor-icons/react/dist/csr/ListChecks";
import { MagnifyingGlassIcon as MagnifyingGlass } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PencilSimpleIcon as PencilSimple } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlusIcon as Plus } from "@phosphor-icons/react/dist/csr/Plus";
import { SirenIcon as Siren } from "@phosphor-icons/react/dist/csr/Siren";
import { TimerIcon as Timer } from "@phosphor-icons/react/dist/csr/Timer";
import { UserCircleIcon as UserCircle } from "@phosphor-icons/react/dist/csr/UserCircle";
import { UsersIcon as Users } from "@phosphor-icons/react/dist/csr/Users";
import { WarningIcon as Warning } from "@phosphor-icons/react/dist/csr/Warning";
import { ArrowsClockwiseIcon as ArrowsClockwise } from "@phosphor-icons/react/dist/csr/ArrowsClockwise";
import { ChartBarIcon as ChartBar } from "@phosphor-icons/react/dist/csr/ChartBar";
import { DownloadSimpleIcon as DownloadSimple } from "@phosphor-icons/react/dist/csr/DownloadSimple";
import { FirstAidIcon as FirstAid } from "@phosphor-icons/react/dist/csr/FirstAid";
import { GearIcon as Gear } from "@phosphor-icons/react/dist/csr/Gear";
import { ShieldCheckIcon as ShieldCheck } from "@phosphor-icons/react/dist/csr/ShieldCheck";
import { XIcon as X } from "@phosphor-icons/react/dist/csr/X";

const adminUsers = z.object({ users: z.array(z.object({ id: z.uuid(), email: z.string(), role: z.string(), display_name: z.string() })) });
const responderRows = z.object({ responders: z.array(z.object({
  id: z.uuid(), unit_code: z.string(), kind: z.string(), status: z.string(), conn_state: z.string(),
  last_seen_at: z.string().nullable().optional(), version: z.number(),
  capabilities: z.array(z.string()).optional().default([]),
})) });
type Unit = z.infer<typeof responderRows>["responders"][number];
type User = z.infer<typeof adminUsers>["users"][number];
const healthRows = z.object({ status: z.string(), service: z.string().optional() });
type Modal = { kind: "add-unit" } | { kind: "edit-unit"; unit: Unit } | { kind: "add-user" } | { kind: "edit-user"; user: User } | null;

const kindIcon = (kind: string) => kind === "fire" ? Fire : kind === "police" ? Car : Ambulance;
const pill = (status: string) => `admin-pill pill-${status.replace(/_/g, "-")}`;
const ago = (iso: string) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return mins < 1 ? "now" : mins < 60 ? `${mins}m ago` : mins < 1440 ? `${Math.round(mins / 60)}h ago` : `${Math.round(mins / 1440)}d ago`;
};

export function Admin({ api, report, section, onSection }: {
  api: Api; report: (msg: string) => void; section: string; onSection: (s: string) => void;
}) {
  const snap = useQuery(() => api.request(dispatchSnapshot, "/snapshots/dispatch"), report, [api]);
  const unitsQ = useQuery(() => api.request(responderRows, "/responders"), report, [api]);
  const usersQ = useQuery(() => api.request(adminUsers, "/admin/users?limit=100"), report, [api]);
  const auditQ = useQuery(() => api.request(auditRows, "/audit?limit=20"), report, [api]);
  const smsQ = useQuery(() => api.request(smsRows, "/sms/outbox"), report, [api]);
  const healthQ = useQuery(() => api.request(healthRows, "/healthz"), () => {}, [api]);
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [hospitalState, setHospitalState] = useState("lagos");
  const [roleFilter, setRoleFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [settings, setSettings] = useState(() => { try { return { unmatchedAlerts: true, smsAlerts: true, ...JSON.parse(localStorage.getItem("edltp-admin-settings") ?? "{}") }; } catch { return { unmatchedAlerts: true, smsAlerts: true }; } });
  const [modal, setModal] = useState<Modal>(null);
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [demoUnits, setDemoUnits] = useState<string[]>([]);
  const [demoUsers, setDemoUsers] = useState<string[]>([]);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({ units: true });
  const acc = (id: string) => `panel admin-card admin-acc${openSections[id] ? " open" : ""}`;
  const toggleSection = (id: string) => setOpenSections((old) => ({ ...old, [id]: !old[id] }));
  const Chevron = ({ id, label }: { id: string; label: string }) => (
    <button type="button" className="admin-chevron" aria-expanded={!!openSections[id]} aria-label={`${openSections[id] ? "Collapse" : "Expand"} ${label}`} onClick={() => toggleSection(id)}>
      <CaretDown aria-hidden="true" />
    </button>
  );

  const incidents = snap.value?.incidents ?? [];
  const units = unitsQ.value?.responders ?? [];
  const users = usersQ.value?.users ?? [];
  const q = query.trim().toLowerCase();
  const shownUnits = units.filter((u) => !q || `${u.unit_code} ${u.kind} ${u.status}`.toLowerCase().includes(q));
  const shownUsers = users.filter((u) => (!roleFilter || u.role === roleFilter) && (!q || `${u.display_name} ${u.email} ${u.role}`.toLowerCase().includes(q)));
  const shownIncidents = incidents.filter((i) =>
    (!stateFilter || i.state_id === stateFilter) && (!statusFilter || i.status === statusFilter) &&
    (!q || `${i.type_code} ${i.status} ${areaLabel(i.state_id, i.lga)}`.toLowerCase().includes(q)));
  const unmatched = incidents.filter((i) => i.status === "unmatched");
  const notifications = useMemo(() => [
    ...(settings.unmatchedAlerts ? unmatched : []).map((i) => ({ id: `u-${i.id}`, tone: "alert", head: "Unmatched incident", body: `${title(i.type_code)} · severity ${i.severity} needs a unit`, time: i.created_at })),
    ...(settings.smsAlerts ? (smsQ.value?.messages ?? []) : []).slice(0, 4).map((m) => ({ id: m.id, tone: "sms", head: `SMS ${title(m.status)}`, body: m.body.replace(/https?:\/\/\S+|\/sms\/r\/[\w.-]+/g, "").trim() || "Simulated offer sent", time: m.created_at })),
    ...(auditQ.value?.entries ?? []).slice(0, 5).map((e) => ({ id: e.id, tone: "audit", head: title(e.action), body: title(e.entity_type), time: e.created_at })),
  ].sort((a, b) => +new Date(b.time) - +new Date(a.time)).slice(0, 8), [unmatched, smsQ.value, auditQ.value, settings]);

  const kpis = [
    { label: "Active incidents", value: incidents.length, Icon: Siren, sub: `${unmatched.length} unmatched` },
    { label: "Available units", value: units.filter((u) => u.status === "available").length, Icon: Ambulance, sub: `${units.length} total units` },
    { label: "People", value: users.length, Icon: Users, sub: `${users.filter((u) => u.role === "responder").length} responders` },
    { label: "Avg. assignment", value: snap.value?.averageAssignmentSeconds != null ? `${snap.value.averageAssignmentSeconds.toFixed(1)}s` : "—", Icon: Timer, sub: "first offer" },
  ];
  const markers: Marker[] = [
    ...(snap.value?.responders ?? []).filter((u) => u.lat != null && u.lng != null).map((u) => ({
      id: u.id, lat: u.lat as number, lng: u.lng as number,
      label: `${u.unit_code} · ${title(u.status)}`,
      style: (u.status === "offline" ? "offline" : u.status === "reserved" ? "reserved" : "unit") as Marker["style"],
    })),
    ...incidents.filter((i) => i.lat != null && i.lng != null).map((i) => ({
      id: i.id, lat: i.lat as number, lng: i.lng as number,
      label: `${title(i.type_code)} · Severity ${i.severity}`, style: "incident" as const, size: i.severity + 6,
    })),
  ];
  const show = (s: string) => section === "overview" || section === s;

  function open(next: Modal) {
    setNotice("");
    if (next?.kind === "edit-unit") setForm({ kind: next.unit.kind, capabilities: (next.unit.capabilities ?? []).join(", ") });
    else if (next?.kind === "edit-user") setForm({ displayName: next.user.display_name });
    else setForm({ kind: "ambulance", role: "responder" });
    setModal(next);
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!modal) return;
    setSaving(true);
    try {
      if (modal.kind === "edit-unit") {
        const capabilities = (form.capabilities ?? "").split(",").map((c) => c.trim().toLowerCase().replace(/\s+/g, "_")).filter(Boolean);
        if (!capabilities.length) throw new Error("Add at least one capability");
        await api.request(z.unknown(), `/admin/responders/${modal.unit.id}`, "PATCH", { kind: form.kind ?? "ambulance", capabilities, version: modal.unit.version });
        await unitsQ.reload();
        setNotice(`${modal.unit.unit_code} updated.`);
      } else if (modal.kind === "edit-user") {
        await api.request(z.unknown(), `/admin/users/${modal.user.id}`, "PATCH", { displayName: (form.displayName ?? "").trim() });
        await usersQ.reload();
        setNotice("User updated.");
      } else if (modal.kind === "add-unit") {
        setDemoUnits((old) => [`${form.unitCode || "NEW-UNIT"} · ${title(form.kind ?? "ambulance")}`, ...old]);
        setNotice("Demo only — unit creation is not enabled in this simulation, nothing was saved to the backend.");
      } else {
        setDemoUsers((old) => [`${form.displayName || "New user"} · ${title(form.role ?? "responder")}`, ...old]);
        setNotice("Demo only — user creation is not enabled in this simulation, nothing was saved to the backend.");
      }
      setModal(null);
    } catch (error) { report((error as Error).message); } finally { setSaving(false); }
  }

  const hospitals = hospitalsForState(hospitalState);
  const hospitalTotals = Object.values(HOSPITAL_SEED).flat();
  const auditShown = (auditQ.value?.entries ?? []).filter((e) => !q || `${e.action} ${e.entity_type}`.toLowerCase().includes(q));
  const countBy = (rows: string[]) => rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r]: (acc[r] ?? 0) + 1 }), {});
  function downloadCsv(name: string, rows: Record<string, string | number>[]) {
    const cols = rows.length ? Object.keys(rows[0]!) : ["empty"];
    const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const blob = new Blob([[cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c] ?? "")).join(","))].join("\n")], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
    setNotice(`Exported ${name} (${rows.length} rows).`);
  }
  function saveSettings(next: typeof settings) { setSettings(next); localStorage.setItem("edltp-admin-settings", JSON.stringify(next)); }
  const nav = [["overview", "Home", House], ["units", "Units", Ambulance], ["incidents", "Incidents", ListChecks], ["alerts", "Alerts", Bell]] as const;

  return (
    <div className="admin-page">
      <div className="admin-head">
        <div>
          <h1>Admin dashboard</h1>
          <p className="muted">Units, people and incidents across {NIGERIA_STATE_COUNT} states/FCT · {NIGERIA_LGA_COUNT} LGAs.</p>
        </div>
        <div className="admin-head-actions">
          <label className="admin-search"><MagnifyingGlass aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search units, people…" aria-label="Search admin dashboard" />
          </label>
          <button type="button" className="admin-bell" aria-label={`${notifications.length} notifications`} onClick={() => onSection("alerts")}>
            <Bell aria-hidden="true" />{notifications.length > 0 && <span>{notifications.length}</span>}
          </button>
          <button type="button" className="primary admin-add" onClick={() => open({ kind: "add-unit" })}><Plus aria-hidden="true" /> Add unit</button>
        </div>
      </div>
      {notice && <p className="auth-notice" role="status">{notice}</p>}

      <section className="panel admin-map-card" aria-label="Live map">
        <div className="panel-header"><h2><Siren aria-hidden="true" /> Live map</h2>
          <span className="muted mono">{markers.length} on map · {incidents.length} active</span></div>
        <div className="admin-map">
          <LiveMap markers={markers} />
          <FloatingPanel id="admin" label="Map summary" className="admin-map-panel" defaultWidth={300}>
            <section className="panel">
              <p className="admin-map-summary"><strong>{markers.length}</strong> units on map</p>
              <p className="admin-map-summary"><strong>{incidents.length}</strong> active incidents</p>
              
            </section>
          </FloatingPanel>
        </div>
      </section>

      {show("overview") && (
        <section className="admin-kpis" aria-label="Key numbers">
          {kpis.map(({ label, value, Icon, sub }) => (
            <article className="admin-kpi" key={label}>
              <span className="admin-kpi-icon"><Icon aria-hidden="true" /></span>
              <div><strong>{value}</strong><span>{label}</span><small>{sub}</small></div>
            </article>
          ))}
        </section>
      )}

      <div className="admin-grid">
        {show("units") && (
          <section className={acc("units") + ""}>
            <div className="panel-header"><h2><Ambulance aria-hidden="true" /> Units</h2>
              <button type="button" className="admin-mini" onClick={() => open({ kind: "add-unit" })}><Plus aria-hidden="true" /> Add</button><Chevron id="units" label="Units" /></div>
            {demoUnits.map((d) => <div className="admin-row" key={d}><span className="admin-avatar"><Ambulance aria-hidden="true" /></span><div className="admin-row-main"><strong>{d}</strong><small>Demo preview — not saved</small></div><span className="admin-pill pill-demo">Demo</span></div>)}
            {shownUnits.slice(0, section === "units" ? 30 : 6).map((u) => { const Icon = kindIcon(u.kind); return (
              <div className="admin-row" key={u.id}>
                <span className="admin-avatar"><Icon aria-hidden="true" /></span>
                <div className="admin-row-main"><strong>{u.unit_code}</strong>
                  <small>{title(u.kind)} · {title(u.conn_state)}{u.capabilities?.length ? ` · ${u.capabilities.map(title).join(", ")}` : ""}</small></div>
                <span className={pill(u.status)}>{title(u.status)}</span>
                <button type="button" className="admin-icon-btn" aria-label={`Edit ${u.unit_code}`} onClick={() => open({ kind: "edit-unit", unit: u })}><PencilSimple aria-hidden="true" /></button>
              </div>); })}
            {!unitsQ.value && <p className="muted">Loading units…</p>}
            {unitsQ.value && !shownUnits.length && <p className="muted">No units match.</p>}
          </section>
        )}

        {show("users") && (
          <section className={acc("users") + ""}>
            <div className="panel-header"><h2><Users aria-hidden="true" /> Responders &amp; people</h2>
              <button type="button" className="admin-mini" onClick={() => open({ kind: "add-user" })}><Plus aria-hidden="true" /> Add</button><Chevron id="users" label="Responders and people" /></div>
            <label className="admin-state-filter">Role<select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter people by role"><option value="">All roles</option>{["requester","responder","dispatcher","admin"].map((r)=><option key={r} value={r}>{title(r)}</option>)}</select></label>
            {demoUsers.map((d) => <div className="admin-row" key={d}><span className="admin-avatar"><UserCircle aria-hidden="true" /></span><div className="admin-row-main"><strong>{d}</strong><small>Demo preview — not saved</small></div><span className="admin-pill pill-demo">Demo</span></div>)}
            {shownUsers.slice(0, section === "users" ? 40 : 6).map((u) => (
              <div className="admin-row" key={u.id}>
                <span className="admin-avatar admin-initials" aria-hidden="true">{u.display_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("")}</span>
                <div className="admin-row-main"><strong>{u.display_name}</strong><small>{u.email}</small></div>
                <span className={pill(u.role)}>{title(u.role)}</span>
                <button type="button" className="admin-icon-btn" aria-label={`Edit ${u.display_name}`} onClick={() => open({ kind: "edit-user", user: u })}><PencilSimple aria-hidden="true" /></button>
              </div>))}
            {!usersQ.value && <p className="muted">Loading people…</p>}
            {usersQ.value && !shownUsers.length && <p className="muted">No people match.</p>}
          </section>
        )}

        {show("incidents") && (
          <section className={acc("incidents") + " admin-wide"}>
            <div className="panel-header"><h2><ListChecks aria-hidden="true" /> Incidents</h2><span className="muted mono">{shownIncidents.length} active</span><Chevron id="incidents" label="Incidents" /></div>
            <label className="admin-state-filter">State
              <select value={stateFilter} onChange={(e) => setStateFilter(e.target.value)} aria-label="Filter incidents by state">
                <option value="">All 36 states + FCT</option>
                {NIGERIA_STATES.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.lgas.length} LGAs)</option>)}
              </select>
            </label>
            <label className="admin-state-filter">Status<select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter incidents by status"><option value="">All statuses</option>{[...new Set(incidents.map((i)=>i.status))].map((st)=><option key={st} value={st}>{title(st)}</option>)}</select></label>
            <div className="admin-table-wrap"><table className="admin-table">
              <thead><tr><th>Incident</th><th>Area</th><th>Severity</th><th>Status</th><th>Created</th></tr></thead>
              <tbody>
                {shownIncidents.slice(0, section === "incidents" ? 40 : 8).map((i) => (
                  <tr key={i.id}>
                    <td><strong>{title(i.type_code)}</strong><small className="mono">{i.id.slice(0, 8)}</small></td>
                    <td>{i.state_id ? areaLabel(i.state_id, i.lga) : "—"}</td>
                    <td><span className={`admin-pill pill-sev-${i.severity}`}>S{i.severity}</span></td>
                    <td><span className={pill(i.status)}>{title(i.status)}</span></td>
                    <td>{ago(i.created_at)}</td>
                  </tr>))}
              </tbody>
            </table></div>
            {snap.value && !shownIncidents.length && <p className="muted admin-empty empty-state"><CheckCircle aria-hidden="true" /> No active incidents. All clear.</p>}
            {!snap.value && <p className="muted">Loading incidents…</p>}
          </section>
        )}

        {show("alerts") && (
          <section className={acc("notifications") + ""}>
            <div className="panel-header"><h2><Bell aria-hidden="true" /> Notifications</h2><span className="muted mono">{notifications.length}</span><Chevron id="notifications" label="Notifications" /></div>
            {notifications.map((n, i) => (
              <div className="admin-row admin-note" key={n.id} style={{ animationDelay: `${Math.min(i, 8) * 60}ms` }}>
                <span className={`admin-avatar ${n.tone === "alert" ? "admin-avatar-alert" : ""}`}>{n.tone === "alert" ? <Warning aria-hidden="true" /> : <Bell aria-hidden="true" />}</span>
                <div className="admin-row-main"><strong>{n.head}</strong><small>{n.body}</small></div>
                <time>{ago(n.time)}</time>
              </div>))}
            {!notifications.length && <p className="muted empty-state">No notifications yet.</p>}
            <div className="admin-health"><Gauge aria-hidden="true" /> System health: {units.filter((u) => u.conn_state === "connected").length}/{units.length} units connected</div>
          </section>
        )}
        {show("alerts") && (
          <section className={acc("audit") + ""}>
            <div className="panel-header"><h2><ClipboardText aria-hidden="true" /> Audit log</h2><span className="muted mono">{auditQ.value?.entries.length ?? 0}</span><Chevron id="audit" label="Audit log" /></div>
            {auditShown.slice(0, 8).map((e) => (
              <div className="admin-row admin-note" key={e.id}>
                <span className="admin-avatar"><ClipboardText aria-hidden="true" /></span>
                <div className="admin-row-main"><strong>{title(e.action)}</strong><small>{title(e.entity_type)}</small></div>
                <time>{ago(e.created_at)}</time>
              </div>))}
            {auditQ.value && !auditQ.value.entries.length && <p className="muted">No audit entries yet.</p>}
            {!auditQ.value && <p className="muted">Loading audit log…</p>}
          </section>
        )}

        {show("alerts") && (
          <section className={acc("sms") + ""}>
            <div className="panel-header"><h2><ChatText aria-hidden="true" /> SMS outbox</h2><span className="muted mono">{smsQ.value?.messages.length ?? 0}</span><Chevron id="sms" label="SMS outbox" /></div>
            {(smsQ.value?.messages ?? []).slice(0, 8).map((m) => (
              <div className="admin-row admin-note" key={m.id}>
                <span className="admin-avatar"><ChatText aria-hidden="true" /></span>
                <div className="admin-row-main"><strong>SMS {title(m.status)}</strong><small>{m.body.replace(/https?:\/\/\S+|\/sms\/r\/[\w.-]+/g, "").trim() || "Simulated offer sent"}</small></div>
                <time>{ago(m.created_at)}</time>
              </div>))}
            {smsQ.value && !smsQ.value.messages.length && <p className="muted">No SMS sent yet.</p>}
            {!smsQ.value && <p className="muted">Loading SMS outbox…</p>}
          </section>
        )}

        {show("hospitals") && (
          <section className={acc("hospitals") + ""}>
            <div className="panel-header"><h2><FirstAid aria-hidden="true" /> Hospitals</h2><span className="muted mono">{hospitalTotals.filter((h)=>!h.demo).length} verified · {hospitalTotals.filter((h)=>h.demo).length} demo</span><Chevron id="hospitals" label="Hospitals" /></div>
            <label className="admin-state-filter">State<select value={hospitalState} onChange={(e)=>setHospitalState(e.target.value)} aria-label="Hospital state">{NIGERIA_STATES.map((st)=><option key={st.id} value={st.id}>{st.name}</option>)}</select></label>
            {hospitals.map((h)=>(<div className="admin-row" key={h.name}><span className="admin-avatar"><FirstAid aria-hidden="true" /></span><div className="admin-row-main"><strong>{h.name}</strong><small>{h.area} · {h.type}</small></div><span className={h.demo?"admin-pill pill-demo":"admin-pill pill-available"}>{h.demo?"Demo":"Verified"}</span></div>))}
            <p className="muted">Demo listings must be verified before operational use. No bed/availability data yet.</p>
          </section>
        )}
        {show("system") && (
          <section className={acc("system") + ""}>
            <div className="panel-header"><h2><Gauge aria-hidden="true" /> System health</h2><button type="button" className="admin-mini" onClick={()=>{void Promise.allSettled([snap.reload(),unitsQ.reload(),usersQ.reload(),auditQ.reload(),smsQ.reload(),healthQ.reload()]);}}><ArrowsClockwise aria-hidden="true" /> Refresh</button><Chevron id="system" label="System health" /></div>
            {[["API", healthQ.value ? `${title(healthQ.value.status)}${healthQ.value.service?` · ${healthQ.value.service}`:""}` : "Checking…"],["Coverage",`${NIGERIA_STATE_COUNT} states/FCT · ${NIGERIA_LGA_COUNT} LGAs`],["Units connected",`${units.filter((u)=>u.conn_state==="connected").length}/${units.length}`],["Unmatched incidents",String(unmatched.length)],["SMS queued/failed",`${(smsQ.value?.messages??[]).filter((m)=>m.status==="queued").length} / ${(smsQ.value?.messages??[]).filter((m)=>m.status==="failed").length}`],["Audit entries loaded",String(auditQ.value?.entries.length??0)],["Avg. assignment",snap.value?.averageAssignmentSeconds!=null?`${snap.value.averageAssignmentSeconds.toFixed(1)}s`:"—"]].map(([k,v])=>(<div className="admin-row" key={k}><div className="admin-row-main"><strong>{k}</strong></div><span className="admin-pill pill-available">{v}</span></div>))}
          </section>
        )}
        {show("reports") && (
          <section className={acc("reports") + ""}>
            <div className="panel-header"><h2><ChartBar aria-hidden="true" /> Reports &amp; export</h2><Chevron id="reports" label="Reports and export" /></div>
            <p className="muted">Incidents by status: {Object.entries(countBy(incidents.map((i)=>i.status))).map(([k,v])=>`${title(k)} ${v}`).join(" · ")||"none"}</p>
            <p className="muted">People by role: {Object.entries(countBy(users.map((u)=>u.role))).map(([k,v])=>`${title(k)} ${v}`).join(" · ")||"none"}</p>
            <div className="admin-export-row">
              <button type="button" onClick={()=>downloadCsv("edltp-incidents.csv",incidents.map((i)=>({id:i.id,type:i.type_code,status:i.status,severity:i.severity,state:i.state_id??"",lga:i.lga??"",created_at:i.created_at})))}><DownloadSimple aria-hidden="true" /> Incidents CSV</button>
              <button type="button" onClick={()=>downloadCsv("edltp-users.csv",users.map((u)=>({id:u.id,name:u.display_name,email:u.email,role:u.role})))}><DownloadSimple aria-hidden="true" /> Users CSV</button>
              <button type="button" onClick={()=>downloadCsv("edltp-units.csv",units.map((u)=>({id:u.id,unit:u.unit_code,kind:u.kind,status:u.status,connection:u.conn_state})))}><DownloadSimple aria-hidden="true" /> Units CSV</button>
              <button type="button" onClick={()=>downloadCsv("edltp-audit.csv",(auditQ.value?.entries??[]).map((e)=>({id:e.id,action:e.action,entity:e.entity_type,created_at:e.created_at})))}><DownloadSimple aria-hidden="true" /> Audit CSV</button>
            </div>
          </section>
        )}
        {show("system") && (
          <section className={acc("permissions") + " admin-wide"}>
            <div className="panel-header"><h2><ShieldCheck aria-hidden="true" /> Permissions</h2><Chevron id="permissions" label="Permissions" /></div>
            <div className="admin-table-wrap"><table className="admin-table"><thead><tr><th>Capability</th><th>Requester</th><th>Responder</th><th>Dispatcher</th><th>Admin</th></tr></thead><tbody>
            {[["Create SOS",1,0,1,1],["Accept / update assignment",0,1,1,1],["Assign / reassign / force-assign",0,0,1,1],["View dispatch snapshot & units",0,0,1,1],["Audit log & SMS outbox",0,0,1,1],["Manage users & units",0,0,0,1]].map((r)=>(<tr key={String(r[0])}><td><strong>{r[0]}</strong></td>{r.slice(1).map((v,i)=><td key={i}>{v?<Check aria-label="Yes" />:"—"}</td>)}</tr>))}
            </tbody></table></div>
            <p className="muted">Enforced by backend role guards. Role changes / account disable are not enabled yet.</p>
          </section>
        )}
        {show("system") && (
          <section className={acc("settings") + ""}>
            <div className="panel-header"><h2><Gear aria-hidden="true" /> Settings</h2><Chevron id="settings" label="Settings" /></div>
            <label className="admin-setting"><input type="checkbox" checked={settings.unmatchedAlerts} onChange={(e)=>saveSettings({...settings,unmatchedAlerts:e.target.checked})} /> Unmatched incident alerts</label>
            <label className="admin-setting"><input type="checkbox" checked={settings.smsAlerts} onChange={(e)=>saveSettings({...settings,smsAlerts:e.target.checked})} /> SMS notifications in feed</label>
            <p className="muted">Device-only demo settings. Server-wide thresholds/settings API not enabled yet.</p>
            <InstallAppCard />
          </section>
        )}
      </div>

      <nav className="bottom-nav admin-bottom-nav" aria-label="Admin sections">
        {nav.map(([id, label, Icon]) => (
          <button type="button" key={id} className={section === id ? "active" : ""} aria-pressed={section === id} onClick={() => onSection(id)}>
            <Icon aria-hidden="true" />{label}{id === "alerts" && notifications.length > 0 ? ` (${notifications.length})` : ""}
          </button>
        ))}
      </nav>

      {modal && (
        <div className="admin-modal-backdrop" role="presentation" onClick={() => setModal(null)}>
          <form className="admin-modal" role="dialog" aria-modal="true" aria-label="Admin form" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void submit(e)}>
            <div className="panel-header">
              <h2>{modal.kind === "add-unit" ? "Add unit" : modal.kind === "edit-unit" ? `Edit ${modal.unit.unit_code}` : modal.kind === "add-user" ? "Add user" : `Edit ${modal.user.display_name}`}</h2>
              <button type="button" className="admin-icon-btn" aria-label="Close" onClick={() => setModal(null)}><X aria-hidden="true" /></button>
            </div>
            {(modal.kind === "add-unit" || modal.kind === "add-user") && (
              <p className="auth-notice">Demo only — creation is not enabled in this simulation yet. This shows the flow; nothing is saved to the backend.</p>)}
            {modal.kind === "add-unit" && (<>
              <label>Unit code<input required value={form.unitCode ?? ""} onChange={(e) => setForm({ ...form, unitCode: e.target.value })} placeholder="AMBULANCE-21" /></label>
              <label>Kind<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="ambulance">Ambulance</option><option value="fire">Fire</option><option value="police">Police</option></select></label>
            </>)}
            {modal.kind === "edit-unit" && (<>
              <label>Kind<select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="ambulance">Ambulance</option><option value="fire">Fire</option><option value="police">Police</option></select></label>
              <label>Capabilities (comma separated)<input required value={form.capabilities ?? ""} onChange={(e) => setForm({ ...form, capabilities: e.target.value })} placeholder="oxygen, stretcher" /></label>
              <p className="muted">Saved to the backend. Only available/offline units can be edited.</p>
            </>)}
            {modal.kind === "add-user" && (<>
              <label>Full name<input required value={form.displayName ?? ""} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></label>
              <label>Email<input required type="email" value={form.email ?? ""} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
              <label>Role<select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                <option value="responder">Responder</option><option value="dispatcher">Dispatcher</option><option value="requester">Requester</option><option value="admin">Admin</option></select></label>
            </>)}
            {modal.kind === "edit-user" && (
              <label>Display name<input required maxLength={80} value={form.displayName ?? ""} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></label>)}
            <div className="row admin-modal-actions">
              <button type="button" onClick={() => setModal(null)}>Cancel</button>
              <button type="submit" className="primary" disabled={saving}>{saving ? "Saving…" : modal.kind.startsWith("add") ? "Add (demo)" : "Save changes"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
