import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { MicrophoneIcon as Microphone } from "@phosphor-icons/react/dist/csr/Microphone";
import { MicrophoneSlashIcon as MicrophoneSlash } from "@phosphor-icons/react/dist/csr/MicrophoneSlash";
import { PhoneCallIcon as PhoneCall } from "@phosphor-icons/react/dist/csr/PhoneCall";
import { PhoneDisconnectIcon as PhoneDisconnect } from "@phosphor-icons/react/dist/csr/PhoneDisconnect";
import type {
  CallMessage,
  CallRole,
  CallSignal,
} from "../../../packages/shared/src/protocol.js";
import type { Api } from "./api.js";

const iceSchema = z.object({
  iceServers: z.array(
    z.object({
      urls: z.union([z.string(), z.array(z.string())]),
      username: z.string().optional(),
      credential: z.string().optional(),
    }),
  ),
});
const logSchema = z.object({
  calls: z.array(
    z.object({
      id: z.string(),
      callerName: z.string(),
      callerRole: z.string(),
      calleeName: z.string(),
      calleeRole: z.string(),
      status: z.string(),
      startedAt: z.string(),
      durationSeconds: z.number().nullable(),
    }),
  ),
});
type CallLog = z.infer<typeof logSchema>["calls"][number];
type Phase = "idle" | "outgoing" | "incoming" | "connecting" | "in-call";

export interface CallPeer {
  role: CallRole;
  label: string;
}

const fmtDuration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * In-app voice call for a matched incident. Render only after assignment
 * is accepted; the server re-checks that on every signal.
 */
export function VoiceCall({
  api,
  send,
  incidentId,
  peers,
  report,
}: {
  api: Api;
  send: (frame: object) => void;
  incidentId: string;
  peers: CallPeer[];
  report: (message: string) => void;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [peerName, setPeerName] = useState("");
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [logs, setLogs] = useState<CallLog[]>([]);
  const pc = useRef<RTCPeerConnection | null>(null);
  const local = useRef<MediaStream | null>(null);
  const remoteAudio = useRef<HTMLAudioElement>(null);
  const callId = useRef("");
  const peer = useRef<{ role: CallRole; userId?: string; label: string }>({
    role: "dispatcher",
    label: "",
  });
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const pendingIce = useRef<RTCIceCandidateInit[]>([]);
  const ringTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refreshLogs = useCallback(async () => {
    try {
      const data = await api.request(
        logSchema,
        `/calls?incidentId=${incidentId}`,
      );
      setLogs(data.calls);
    } catch {
      /* log is secondary; never block the call UI */
    }
  }, [api, incidentId]);

  useEffect(() => {
    void refreshLogs();
  }, [refreshLogs]);

  useEffect(() => {
    if (phase !== "in-call") return;
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const signal = useCallback(
    (sig: CallSignal) => {
      send({
        type: "call",
        incidentId,
        callId: callId.current,
        toRole: peer.current.role,
        ...(peer.current.userId ? { toUserId: peer.current.userId } : {}),
        signal: sig,
      });
    },
    [send, incidentId],
  );

  const cleanup = useCallback(() => {
    clearTimeout(ringTimer.current);
    pc.current?.close();
    pc.current = null;
    local.current?.getTracks().forEach((track) => track.stop());
    local.current = null;
    pendingIce.current = [];
    setMuted(false);
    setSeconds(0);
    setPhase("idle");
    void refreshLogs();
  }, [refreshLogs]);

  const endCall = useCallback(
    (notify = true) => {
      if (notify && phaseRef.current !== "idle") signal({ kind: "end" });
      cleanup();
    },
    [signal, cleanup],
  );

  const makePeer = useCallback(async () => {
    const { iceServers } = await api.request(iceSchema, "/calls/ice");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false,
    });
    local.current = stream;
    const conn = new RTCPeerConnection({ iceServers });
    pc.current = conn;
    for (const track of stream.getAudioTracks()) conn.addTrack(track, stream);
    conn.ontrack = (event) => {
      setPhase("in-call");
      if (remoteAudio.current) {
        remoteAudio.current.srcObject = event.streams[0] ?? null;
        void remoteAudio.current.play().catch(() => {});
      }
    };
    conn.onicecandidate = (event) => {
      signal({
        kind: "ice",
        candidate: event.candidate
          ? {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
              usernameFragment: event.candidate.usernameFragment,
            }
          : null,
      });
    };
    conn.oniceconnectionstatechange = () => {
      if (["connected", "completed"].includes(conn.iceConnectionState))
        setPhase("in-call");
    };
    conn.onconnectionstatechange = () => {
      if (conn.connectionState === "connected") setPhase("in-call");
      if (["failed", "closed"].includes(conn.connectionState)) cleanup();
    };
    return conn;
  }, [api, signal, cleanup]);

  const startCall = async (target: CallPeer) => {
    if (phase !== "idle") return;
    callId.current = crypto.randomUUID();
    peer.current = { role: target.role, label: target.label };
    setPeerName(target.label);
    setPhase("outgoing");
    try {
      await makePeer();
      signal({ kind: "invite" });
      ringTimer.current = setTimeout(() => endCall(), 30_000);
    } catch {
      report("Microphone unavailable. Allow mic access to call.");
      cleanup();
    }
  };

  const acceptCall = async () => {
    setPhase("connecting");
    try {
      await makePeer();
      signal({ kind: "accept" });
    } catch {
      report("Microphone unavailable. Allow mic access to call.");
      signal({ kind: "decline" });
      cleanup();
    }
  };

  useEffect(() => {
    const onCall = async (event: Event) => {
      const message = (event as CustomEvent<CallMessage>).detail;
      if (message.incidentId !== incidentId) return;
      const sig = message.signal;
      if (sig.kind === "invite") {
        if (phaseRef.current !== "idle") return;
        callId.current = message.callId;
        peer.current = {
          role: message.from.role,
          userId: message.from.id,
          label: message.from.name,
        };
        setPeerName(message.from.name);
        setPhase("incoming");
        return;
      }
      if (message.callId !== callId.current) return;
      if (!peer.current.userId) peer.current.userId = message.from.id;
      try {
        if (sig.kind === "accept" && pc.current) {
          clearTimeout(ringTimer.current);
          setPhase("connecting");
          const offer = await pc.current.createOffer();
          await pc.current.setLocalDescription(offer);
          signal({ kind: "offer", sdp: offer.sdp ?? "" });
        } else if (sig.kind === "offer" && pc.current) {
          await pc.current.setRemoteDescription({
            type: "offer",
            sdp: sig.sdp,
          });
          for (const candidate of pendingIce.current)
            await pc.current.addIceCandidate(candidate).catch(() => {});
          pendingIce.current = [];
          const answer = await pc.current.createAnswer();
          await pc.current.setLocalDescription(answer);
          signal({ kind: "answer", sdp: answer.sdp ?? "" });
        } else if (sig.kind === "answer" && pc.current) {
          await pc.current.setRemoteDescription({
            type: "answer",
            sdp: sig.sdp,
          });
          for (const candidate of pendingIce.current)
            await pc.current.addIceCandidate(candidate).catch(() => {});
          pendingIce.current = [];
        } else if (sig.kind === "ice" && sig.candidate) {
          if (pc.current?.remoteDescription)
            await pc.current.addIceCandidate(sig.candidate).catch(() => {});
          else pendingIce.current.push(sig.candidate);
        } else if (sig.kind === "decline" || sig.kind === "end") {
          cleanup();
        }
      } catch {
        report("Call connection failed. Try again.");
        endCall();
      }
    };
    window.addEventListener("edltp-call", onCall);
    return () => window.removeEventListener("edltp-call", onCall);
  }, [incidentId, signal, cleanup, endCall, report]);

  const endRef = useRef(endCall);
  endRef.current = endCall;
  useEffect(() => () => endRef.current(false), []);

  const toggleMute = () => {
    const track = local.current?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = muted;
    setMuted(!muted);
  };

  return (
    <div className="voice-call">
      <div className="call-buttons">
        {peers.map((target) => (
          <button
            type="button"
            key={target.role}
            className="call-btn"
            disabled={phase !== "idle"}
            aria-label={`Call ${target.label}`}
            onClick={() => void startCall(target)}
          >
            <PhoneCall aria-hidden="true" /> {target.label}
          </button>
        ))}
      </div>
      {logs.length > 0 && (
        <ul className="call-log" aria-label="Call log">
          {logs.slice(0, 4).map((log) => (
            <li key={log.id}>
              <PhoneCall aria-hidden="true" />
              <span>
                {log.callerName} → {log.calleeName}
              </span>
              <span className="muted">
                {new Date(log.startedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}{" "}
                · {log.status}
                {log.durationSeconds
                  ? ` · ${fmtDuration(log.durationSeconds)}`
                  : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {phase !== "idle" && (
        <div className="call-card" role="dialog" aria-label="Voice call">
          <audio ref={remoteAudio} autoPlay />
          <div className="call-card-copy">
            <strong>{peerName}</strong>
            <span className="muted">
              {phase === "incoming"
                ? "Incoming voice call"
                : phase === "outgoing"
                  ? "Calling…"
                  : phase === "connecting"
                    ? "Connecting…"
                    : fmtDuration(seconds)}
            </span>
          </div>
          <div className="call-card-actions">
            {phase === "incoming" ? (
              <>
                <button
                  type="button"
                  className="call-accept"
                  aria-label="Accept call"
                  onClick={() => void acceptCall()}
                >
                  <PhoneCall aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="call-end"
                  aria-label="Decline call"
                  onClick={() => {
                    signal({ kind: "decline" });
                    cleanup();
                  }}
                >
                  <PhoneDisconnect aria-hidden="true" />
                </button>
              </>
            ) : (
              <>
                {phase === "in-call" && (
                  <button
                    type="button"
                    className="call-mute"
                    aria-label={muted ? "Unmute" : "Mute"}
                    aria-pressed={muted}
                    onClick={toggleMute}
                  >
                    {muted ? (
                      <MicrophoneSlash aria-hidden="true" />
                    ) : (
                      <Microphone aria-hidden="true" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  className="call-end"
                  aria-label="End call"
                  onClick={() => endCall()}
                >
                  <PhoneDisconnect aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
