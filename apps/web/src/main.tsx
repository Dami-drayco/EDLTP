import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { Api, type Session } from "./api.js";
import { Requester } from "./requester.js";
import { Responder } from "./responder.js";
import { Dispatcher } from "./dispatcher.js";
import "./styles.css";

const router = (role: Session["actor"]["role"]) =>
  role === "admin" ? "/dispatcher" : `/${role}`;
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
        <div className="brand">
          <span aria-hidden="true">✚</span> Dispatch Control
        </div>
        <div className="row">
          <span className="tag">Simulation</span>
          <button onClick={() => setDark(!dark)}>
            {dark ? "Light mode" : "Dark mode"}
          </button>
          {session && (
            <button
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
            {error}{" "}
            <button aria-label="Dismiss message" onClick={() => setError("")}>
              Dismiss
            </button>
          </div>
        )}
        {!session ? (
          <section className="panel login">
            <h1>Dispatch workspace</h1>
            <p className="muted">Sign in with your simulated account.</p>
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
        ) : path !== allowed ? (
          <section className="panel">
            <h1>Workspace unavailable</h1>
            <p>Your account has access to the {allowed.slice(1)} workspace.</p>
            <button onClick={() => go(allowed)}>Open my workspace</button>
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
