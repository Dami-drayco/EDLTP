import { useEffect, useState } from "react";
import { DownloadSimpleIcon as DownloadSimple } from "@phosphor-icons/react/dist/csr/DownloadSimple";
import { GearIcon as Gear } from "@phosphor-icons/react/dist/csr/Gear";
import { XIcon as X } from "@phosphor-icons/react/dist/csr/X";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// Captured globally (no UI) so the deferred prompt is still available
// when the user later opens Profile — the only place install UI lives.
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed =
  typeof window !== "undefined" &&
  (window.matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator &&
      Boolean((navigator as { standalone?: boolean }).standalone)));
let listening = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

export function initInstallCapture() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    installed = true;
    deferredPrompt = null;
    notify();
  });
}

function useInstallState() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((tick) => tick + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return { prompt: deferredPrompt, installed };
}

export function InstallAppCard() {
  const { prompt, installed: isInstalled } = useInstallState();
  const [showHelp, setShowHelp] = useState(false);
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);

  useEffect(() => {
    if (!showHelp) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowHelp(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHelp]);

  // Already installed (standalone): no install UI anywhere.
  if (isInstalled) return null;

  async function install() {
    if (prompt) {
      await prompt.prompt();
      await prompt.userChoice;
      deferredPrompt = null;
      notify();
    } else {
      setShowHelp(true);
    }
  }

  return (
    <section className="panel install-card" aria-label="Install app">
      <span className="install-card-icon" aria-hidden="true">
        <DownloadSimple />
      </span>
      <div className="install-card-copy">
        <h3>Install app</h3>
        <p className="muted">
  Add Rescue Dispatch to your home screen for quick access in an emergency.
        </p>
      </div>
      <button type="button" className="primary install-card-btn" onClick={() => void install()}>
        <DownloadSimple aria-hidden="true" /> Install app
      </button>
      {showHelp && (
        <div className="install-modal-backdrop" onClick={() => setShowHelp(false)}>
          <div
            className="install-modal"
            role="dialog"
            aria-modal="true"
            aria-label="How to install the app"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="install-modal-close"
              aria-label="Close install instructions"
              onClick={() => setShowHelp(false)}
            >
              <X aria-hidden="true" />
            </button>
            <h3>Add to Home Screen</h3>
            {isIos ? (
              <ol className="install-steps">
                <li>Tap the <strong>Share</strong> button in Safari.</li>
                <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
                <li>Tap <strong>Add</strong> — Rescue Dispatch appears like an app.</li>
              </ol>
            ) : (
              <ol className="install-steps">
                <li>Open your browser menu.</li>
                <li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>
                <li>Confirm — Rescue Dispatch appears like an app.</li>
              </ol>
            )}
            <button type="button" className="primary install-card-btn" onClick={() => setShowHelp(false)}>
              Got it
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Settings entry (gear) + pop-up holding the install card.
 *  Used by every role; install UI never sits on a main page. */
export function InstallSettings({ className = "" }: { className?: string }) {
  const { installed: isInstalled } = useInstallState();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open ]);
  if (isInstalled) return null;
  return (
    <>
      <button type="button" className={`settings-btn ${className}`} aria-label="Settings" title="Settings" onClick={() => setOpen(true)}>
        <Gear aria-hidden="true" /> <span>Settings</span>
      </button>
      {open && (
        <div className="install-modal-backdrop" onClick={() => setOpen(false)}>
          <div className="install-modal settings-modal" role="dialog" aria-modal="true" aria-label="Settings" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="install-modal-close" aria-label="Close settings" onClick={() => setOpen(false)}>
              <X aria-hidden="true" />
            </button>
            <h3>Settings</h3>
            <InstallAppCard />
          </div>
        </div>
      )}
    </>
  );
}
