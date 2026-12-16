import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Api, type Session } from "./api.js";
import { Requester } from "./requester.js";
import { Responder } from "./responder.js";
import { Dispatcher } from "./dispatcher.js";
import { Admin } from "./admin.js";
import { BellIcon as Bell } from "@phosphor-icons/react/dist/csr/Bell";
import { AmbulanceIcon as AmbulanceIcon } from "@phosphor-icons/react/dist/csr/Ambulance";
import { AsteriskIcon as Asterisk } from "@phosphor-icons/react/dist/csr/Asterisk";
import { ChatsIcon as Chats } from "@phosphor-icons/react/dist/csr/Chats";
import { ClipboardTextIcon as ClipboardText } from "@phosphor-icons/react/dist/csr/ClipboardText";
import { EnvelopeSimpleIcon as EnvelopeSimple } from "@phosphor-icons/react/dist/csr/EnvelopeSimple";
import { EyeIcon as Eye } from "@phosphor-icons/react/dist/csr/Eye";
import { EyeSlashIcon as EyeSlash } from "@phosphor-icons/react/dist/csr/EyeSlash";
import { FingerprintIcon as Fingerprint } from "@phosphor-icons/react/dist/csr/Fingerprint";
import { FirstAidIcon as FirstAid } from "@phosphor-icons/react/dist/csr/FirstAid";
import { ChartBarIcon as ChartBar } from "@phosphor-icons/react/dist/csr/ChartBar";
import { GaugeIcon as Gauge } from "@phosphor-icons/react/dist/csr/Gauge";
import { GoogleLogoIcon as GoogleLogo } from "@phosphor-icons/react/dist/csr/GoogleLogo";
import { HouseIcon as House } from "@phosphor-icons/react/dist/csr/House";
import { ListChecksIcon as ListChecks } from "@phosphor-icons/react/dist/csr/ListChecks";
import { LockIcon as Lock } from "@phosphor-icons/react/dist/csr/Lock";
import { PathIcon as Path } from "@phosphor-icons/react/dist/csr/Path";
import { PhoneCallIcon as PhoneCall } from "@phosphor-icons/react/dist/csr/PhoneCall";
import { ShieldCheckIcon as ShieldCheck } from "@phosphor-icons/react/dist/csr/ShieldCheck";
import { ShieldPlusIcon as ShieldPlus } from "@phosphor-icons/react/dist/csr/ShieldPlus";
import { SignInIcon as SignIn } from "@phosphor-icons/react/dist/csr/SignIn";
import { SignOutIcon as SignOut } from "@phosphor-icons/react/dist/csr/SignOut";
import { UserIcon as User } from "@phosphor-icons/react/dist/csr/User";
import { UserCircleIcon as UserCircle } from "@phosphor-icons/react/dist/csr/UserCircle";
import { UsersIcon as Users } from "@phosphor-icons/react/dist/csr/Users";
import { MapPinIcon as MapPin } from "@phosphor-icons/react/dist/csr/MapPin";
import { IconContext } from "@phosphor-icons/react/dist/lib/context";
import { initInstallCapture, InstallSettings } from "./install-app.js";
import "./styles.css";

const router = (role: Session["actor"]["role"]) =>
  `/${role}`;

const demoAccounts = [
  { role: "Requester", email: "requester1@dispatch.example.test" },
  { role: "Responder", email: "responder1@dispatch.example.test" },
  { role: "Dispatcher", email: "dispatcher1@dispatch.example.test" },
  { role: "Admin", email: "admin1@dispatch.example.test" },
] as const;

const workspaceTitle: Record<Session["actor"]["role"], string> = {
  requester: "Requester",
  responder: "Responder",
  dispatcher: "Dispatcher",
  admin: "Admin",
};

const sideNav: Record<Session["actor"]["role"], { label: string; Icon: typeof House }[]> = {
  requester: [{ label: "Home", Icon: House }, { label: "First Aid", Icon: FirstAid }, { label: "Chats", Icon: Chats }, { label: "Profile", Icon: UserCircle }],
  responder: [{ label: "Duty & mission", Icon: Gauge }],
  dispatcher: [{ label: "Queue", Icon: ListChecks }, { label: "Audit log", Icon: ClipboardText }, { label: "SMS outbox", Icon: EnvelopeSimple }],
  admin: [{ label: "Overview", Icon: Gauge }, { label: "Units", Icon: AmbulanceIcon }, { label: "Incidents", Icon: ListChecks }, { label: "Users", Icon: Users }, { label: "Hospitals", Icon: FirstAid }, { label: "Reports", Icon: ChartBar }, { label: "System", Icon: ShieldCheck }, { label: "Alerts", Icon: Bell }],
};

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [reqSection, setReqSection] = useState("home");
  const [adminSection, setAdminSection] = useState("overview");
  const api = useMemo(() => new Api(setSession), []);
  useEffect(() => { localStorage.removeItem("edltp-theme"); document.documentElement.removeAttribute("data-theme"); }, []);
  useEffect(() => {
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => {});
    // Capture the install prompt only; install UI lives in Profile.
    initInstallCapture();
  }, []);
  useEffect(() => {
    let live = true;
    void api.restore().finally(() => { if (live) setRestoring(false); });
    return () => { live = false; };
  }, [api]);
  const allowed = session ? router(session.actor.role) : "/";
  const [path, setPath] = useState(location.pathname);

  useEffect(() => {
    const sync = () => setPath(location.pathname);
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);


  function go(value: string) {
    history.replaceState(null, "", value);
    setPath(value);
  }

  async function login() {
    setPending(true);
    setError("");
    try {
      await api.login(email, password);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (session && path === "/") go(allowed);
  }, [session, path, allowed]);

  return (
    <>
      {session && (<header className="top">
        <span className="brand"><ShieldCheck className="brand-mark-icon" weight="fill" aria-hidden="true" />Rescue Dispatch</span>
        <nav className="top-nav" aria-label="Workspace context">
          {session ? (
            <>
              <span className="active-route">
                {workspaceTitle[session.actor.role]}
              </span>
              <span aria-hidden="true">·</span>
              <span>{session.actor.displayName}</span>
            </>
          ) : (
            <span>Emergency Coordination &amp; Live Tracking</span>
          )}
        </nav>
        <div className="top-actions">
          {session && <InstallSettings className="top-settings" />}
          {session && (
            <button
              aria-label="Sign out"
              type="button"
              onClick={() => {
                void api.logout();
                go("/");
                setError("");
              }}
            >
              <SignOut aria-hidden="true" /> <span className="signout-text">Sign out</span>
            </button>
          )}
        </div>
      </header>)}
      <div className={session ? "app-shell" : "app-shell entry-shell"}>
        {session && (
          <aside className="side-nav" aria-label="Workspace navigation">
            <div className="side-brand">
              <span className="side-shield" aria-hidden="true"><ShieldPlus weight="fill" /></span>
              <span>
                <strong>Rescue Dispatch</strong>
                <small>{workspaceTitle[session.actor.role]}</small>
              </span>
            </div>
            <nav className="side-links">
              {sideNav[session.actor.role].map(({ label: item, Icon }, i) => session.actor.role === "requester" || session.actor.role === "admin" ? (
                <button type="button" key={item} className={(session.actor.role === "admin" ? adminSection : reqSection) === item.toLowerCase().replace(" ", "") ? "side-link active" : "side-link"} onClick={() => (session.actor.role === "admin" ? setAdminSection : setReqSection)(item.toLowerCase().replace(" ", ""))}><Icon aria-hidden="true" />{item}</button>
              ) : (
                <span key={item} className={i === 0 ? "side-link active" : "side-link"}><Icon aria-hidden="true" />{item}</span>
              ))}
            </nav>
            <div className="side-foot">
              <span className="side-user"><UserCircle aria-hidden="true" /> {session.actor.displayName}</span>
              <InstallSettings className="side-settings" />
              <button type="button" className="side-signout" onClick={() => { void api.logout(); go("/"); setError(""); }}>
                <SignOut aria-hidden="true" /> Sign out
              </button>
              <span className="side-coverage">36 states + FCT · 774 LGAs</span>
            </div>
          </aside>
        )}
      <main className={session ? "workspace" : "entry"}>
        {error && (
          <div className="alert" role="alert">
            <span>{error}</span>
            <button
              type="button"
              aria-label="Dismiss message"
              onClick={() => setError("")}
            >
              Dismiss
            </button>
          </div>
        )}
        {!session && restoring ? (
          <section className="panel state-screen" aria-label="Restoring session">
            <span className="state-screen-icon" aria-hidden="true"><ShieldPlus weight="fill" /></span>
            <h1>Rescue Dispatch</h1>
            <p className="muted">Restoring session…</p>
            <span className="loading-progress" aria-hidden="true"><span /></span>
          </section>
        ) : !session ? (
          <section className="auth-split" aria-label={mode === "login" ? "Sign in" : "Sign up"}>
            <aside className="auth-panel">
              <div className="auth-brand">
                <span className="auth-shield" aria-hidden="true">
                  <ShieldCheck weight="fill" aria-hidden="true" />
                </span>
                <span><strong>Rescue Dispatch</strong><small>Emergency coordination</small></span>
                <span className="auth-112"><PhoneCall aria-hidden="true" /> 112</span>
              </div>
              <div className="auth-panel-copy">
                <p className="auth-kicker">Request · Dispatch · Track</p>
                <h2>Help, dispatched<br />in minutes.</h2>
                <p>One workspace for requesters, responders and the command desk — live from first call to arrival.</p>
              </div>
              <div className="auth-route" aria-hidden="true">
                <span className="auth-route-start"><MapPin aria-hidden="true" /></span>
                <span className="auth-route-line" />
                <span className="auth-route-mid"><Path aria-hidden="true" /></span>
                <span className="auth-route-line" />
                <span className="auth-route-end"><ShieldPlus weight="fill" aria-hidden="true" /></span>
              </div>
              <dl className="auth-stats">
                <div><dt>112</dt><dd>Emergency line</dd></div>
                <div><dt>Live</dt><dd>Unit tracking</dd></div>
                <div><dt>4</dt><dd>Role workspaces</dd></div>
              </dl>
            </aside>
            <div className="auth-main">
            <div className="demo-menu">
              <button type="button" className="demo-icon" aria-label="Demo accounts" aria-expanded={demoOpen} title="Demo accounts" onClick={() => setDemoOpen(!demoOpen)}>
                <Users aria-hidden="true" />
              </button>
              {demoOpen && (
                <div className="demo-dropdown" role="menu" aria-label="Demo accounts">
                  <p className="demo-title">Demo accounts</p>
                  {demoAccounts.map((account) => (
                    <button type="button" role="menuitem" key={account.email} className="demo-item" onClick={() => { setEmail(account.email); setPassword("example-demo-only"); setMode("login"); setDemoOpen(false); setNotice(""); }}>
                      <strong>{account.role}</strong>
                      <span>{account.email}</span>
                    </button>
                  ))}
                  <p className="demo-pass">Password fills automatically</p>
                </div>
              )}
            </div>
            <div className="mobile-auth-head">
              <span className="mobile-auth-logo" aria-hidden="true">
                <Asterisk aria-hidden="true" />
              </span>
              <h1>{mode === "login" ? "Welcome Back" : "Create Account"}</h1>
              <p>{mode === "login" ? "Sign in to access emergency services" : "Sign up to access emergency services"}</p>
            </div>
            <p className="auth-eyebrow">{mode === "login" ? "Operator sign in" : "New operator"}</p>
            <h1 className="auth-title">{mode === "login" ? "Sign in to dispatch" : "Create your account"}</h1>
            <p className="auth-sub">{mode === "login" ? "Use your work email to open your workspace." : "Register to request help and track units live."}</p>
            {notice && <p className="auth-notice" role="status">{notice}</p>}
            <form className="auth-form" onSubmit={(event) => { event.preventDefault(); if (mode === "signup") { setNotice("Sign-up is not enabled in this simulation yet — use a demo account from the icon above."); return; } void login(); }}>
              {mode === "signup" && (
                <label className="auth-label">Full name
                  <span className="auth-field">
                    <User aria-hidden="true" />
                    <input type="text" placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required aria-label="Full name" />
                  </span>
                </label>
              )}
              <label className="auth-label">Email address
                <span className="auth-field">
                  <EnvelopeSimple aria-hidden="true" />
                  <input type="email" placeholder="Email address" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required aria-label="Email address" />
                </span>
              </label>
              <label className="auth-label">Password
                <span className="auth-field">
                  <Lock aria-hidden="true" />
                  <input type={showPassword ? "text" : "password"} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === "login" ? "current-password" : "new-password"} required aria-label="Password" />
                  <button type="button" className="eye-btn" aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>
                    {showPassword ? <EyeSlash aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </button>
                </span>
              </label>
              <div className="auth-row">
                <span className="auth-secure">Simulated data only</span>
                {mode === "login" && (
                  <button type="button" className="forgot-link" onClick={() => setNotice("Password reset is not enabled in this simulation — use a demo account from the icon above.")}>Forgot Password?</button>
                )}
              </div>
              <div className="auth-actions">
                <button className="auth-submit" disabled={pending}>
                  <span className="desktop-label">{pending ? "Signing in…" : mode === "login" ? "Open my workspace" : "Create account"}</span>
                  <span className="mobile-label">{pending ? "Signing in…" : mode === "login" ? "Sign In" : "Sign Up"}</span>
                  <SignIn aria-hidden="true" />
                </button>
                <button type="button" className="fingerprint-btn" aria-label="Sign in with fingerprint" onClick={() => setNotice("Fingerprint sign-in is not enabled in this simulation — use a demo account from the icon above.")}>
                  <Fingerprint aria-hidden="true" />
                </button>
              </div>
            </form>
            <div className="mobile-only auth-or" aria-hidden="true"><span>OR</span></div>
            <button type="button" className="mobile-only google-btn" onClick={() => setNotice("Google sign-in is not enabled in this simulation — use a demo account from the icon above.")}>
              <GoogleLogo className="google-g" aria-hidden="true" /> Sign in with Google
            </button>
            <p className="auth-switch">
              {mode === "login" ? (<><span className="desktop-label">New to Rescue Dispatch? </span><span className="mobile-label">Don&apos;t have an account? </span><button type="button" onClick={() => { setMode("signup"); setNotice(""); }}><span className="desktop-label">Create an account</span><span className="mobile-label">Sign Up</span></button></>) : (<><span className="desktop-label">Already registered? </span><span className="mobile-label">Already have an account? </span><button type="button" onClick={() => { setMode("login"); setNotice(""); }}><span className="desktop-label">Sign in</span><span className="mobile-label">Sign In</span></button></>)}
            </p>
            </div>
          </section>
        ) : path !== allowed ? (
          <section className="panel state-screen">
            <h1>Workspace unavailable</h1>
            <p>Your account has access to the {allowed.slice(1)} workspace.</p>
            <div>
              <button type="button" className="primary" onClick={() => go(allowed)}>
                Open my workspace
              </button>
            </div>
          </section>
        ) : session.actor.role === "requester" ? (
          <Requester api={api} report={setError} section={reqSection} onSection={setReqSection} />
        ) : session.actor.role === "responder" ? (
          <Responder api={api} report={setError} />
        ) : session.actor.role === "admin" ? (
          <Admin api={api} report={setError} section={adminSection} onSection={setAdminSection} />
        ) : (
          <Dispatcher api={api} report={setError} />
        )}
      </main>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <IconContext.Provider value={{ size: 20, weight: "regular" }}>
    <App />
  </IconContext.Provider>,
);
