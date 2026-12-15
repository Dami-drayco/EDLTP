import { useCallback, useEffect, useRef, useState } from "react";
import { ReconnectingSocket } from "../../../packages/shared/src/reconnecting-socket.js";
import type { WireEvent } from "../../../packages/shared/src/protocol.js";
import type { Api } from "./api.js";

export function useStream(
  api: Api,
  snapshot: (channel: string) => Promise<number>,
  onEvent: (event: WireEvent) => void,
  onError: (msg: string) => void,
) {
  const handlers = useRef({ snapshot, onEvent, onError });
  handlers.current = { snapshot, onEvent, onError };
  const stream = useRef<ReconnectingSocket>(null);
  const [state, setState] = useState("connecting");
  useEffect(() => {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new ReconnectingSocket({
      url: `${protocol}//${location.host}/ws`,
      ticket: () => api.ticket(),
      refresh: () => api.refresh(),
      snapshot: (channel) => handlers.current.snapshot(channel),
      onEvent: (event) => handlers.current.onEvent(event),
      onCall: (message) =>
        window.dispatchEvent(new CustomEvent("edltp-call", { detail: message })),
      onState: setState,
      onError: (error) => handlers.current.onError(String(error)),
    });
    stream.current = socket;
    socket.start();
    return () => {
      socket.stop();
      stream.current = null;
    };
  }, [api]);
  const watch = useCallback(
    (channel: string, cursor: number) => stream.current?.watch(channel, cursor),
    [],
  );
  const send = useCallback(
    (frame: object) => stream.current?.send(frame),
    [],
  );
  return { state, watch, send };
}

export function useQuery<T>(
  read: () => Promise<T>,
  onError: (msg: string) => void,
  touch: readonly unknown[],
) {
  const current = useRef({ read, onError });
  current.current = { read, onError };
  const [value, setValue] = useState<T>();
  const version = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reload = useCallback(async () => {
    const seq = ++version.current;
    try {
      const next = await current.current.read();
      if (seq === version.current) setValue(next);
      return next;
    } catch (error) {
      if (seq === version.current)
        current.current.onError((error as Error).message);
      throw error;
    }
  }, []);
  const schedule = useCallback(() => {
    if (timer.current !== undefined) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void reload().catch(() => {});
    }, 100);
  }, [reload]);
  // Callers pass the stable identifiers that change the scope of the query.
  useEffect(() => {
    void reload().catch(() => {});
    return () => {
      version.current++;
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [reload, ...touch]);
  return { value, reload, schedule };
}
