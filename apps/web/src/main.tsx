import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Api, type Session } from "./api.js";
import { Requester } from "./requester.js";
import { Responder } from "./responder.js";
import { Dispatcher } from "./dispatcher.js";
import "./styles.css";

const router = (role: Session["actor"]["role"]) =>
  role === "admin" ? "/dispatcher" : `/${role}`;

const demoAccounts = [
  { role: "Requester", email: "requester1@dispatch.example.test" },
  { role: "Responder", email: "responder1@dispatch.example.test" },
  { role: "Dispatcher", email: "dispatcher1@dispatch.example.test" },
  { role: "Admin", email: "admin1@dispatch.example.test" },
] as const;

const workspaceTitle: Record<Session["actor"]["role"], string> = {
  requester: "Requester Desk",
  responder: "Responder Terminal",
  dispatcher: "Command Center",
  admin: "Command Center",
};

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [dark, setDark] = useState(
    () => localStorage.getItem("edltp-theme") === "dark",
  );
  const api = useMemo(() => new Api(setSession), []);
  const allowed = session ? router(session.actor.role) : "/";
  const [path, setPath] = useState(location.pathname);

  useEffect(() => {
    const sync = () => setPath(location.pathname);
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    localStorage.setItem("edltp-theme", dark ? "dark" : "light");
  }, [dark]);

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
      <header className="top">
        <span className="brand">Meridian Dispatch</span>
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
          <button type="button" onClick={() => setDark(!dark)}>
            {dark ? "Light theme" : "Dark theme"}
          </button>
          {session && (
            <button
              type="button"
              onClick={() => {
                void api.logout();
                go("/");
                setError("");
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </header>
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
        {!session ? (
          <div className="entry-grid">
            <section className="entry-intro">
              <div className="stack">
                <span className="entry-kicker">
                  Operational Dispatch Simulation
                </span>
                <h1 className="entry-title">
                  Emergency dispatch and live unit tracking.
                </h1>
                <p className="entry-lead">
                  Submit emergency requests, rank qualified units across
                  expanding search rings, and follow live responder routing from
                  intake to resolution.
                </p>
              </div>
              <div className="directory">
                <div className="directory-head">
                  <h2>Simulated operator accounts</h2>
                  <span className="muted mono">Password: example-demo-only</span>
                </div>
                <div className="directory-rows">
                  {demoAccounts.map((account) => (
                    <div className="directory-row" key={account.email}>
                      <span className="directory-role">{account.role}</span>
                      <span className="directory-email">{account.email}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEmail(account.email);
                          setPassword("example-demo-only");
                        }}
                      >
                        Fill
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>
            <section className="panel login">
              <div className="login-head">
                <h2>Dispatch workspace</h2>
                <p className="muted">Sign in with your simulated account.</p>
              </div>
              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  void login();
                }}
              >
                <label>
                  Email
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="username"
                    required
                  />
                </label>
                <label>
                  Password
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </label>
                <button className="primary" disabled={pending}>
                  {pending ? "Signing in…" : "Sign in"}
                </button>
              </form>
            </section>
          </div>
        ) : path !== allowed ? (
          <section className="panel">
            <h1>Workspace unavailable</h1>
            <p>Your account has access to the {allowed.slice(1)} workspace.</p>
            <div>
              <button type="button" className="primary" onClick={() => go(allowed)}>
                Open my workspace
              </button>
            </div>
          </section>
        ) : session.actor.role === "requester" ? (
          <Requester api={api} report={setError} />
        ) : session.actor.role === "responder" ? (
          <Responder api={api} report={setError} />
        ) : (
          <Dispatcher api={api} report={setError} />
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
