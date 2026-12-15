-- In-app voice calls (WebRTC): one row per call attempt on a matched incident.
-- Media is peer-to-peer; only signaling metadata + outcome are stored.
CREATE TABLE call_logs (
  id uuid PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES incidents(id),
  caller_id uuid NOT NULL REFERENCES users(id),
  caller_name text NOT NULL,
  caller_role text NOT NULL CHECK (caller_role IN ('requester', 'responder', 'dispatcher')),
  callee_id uuid REFERENCES users(id),
  callee_name text NOT NULL,
  callee_role text NOT NULL CHECK (callee_role IN ('requester', 'responder', 'dispatcher')),
  status text NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'answered', 'completed', 'declined', 'missed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  duration_seconds integer
);
CREATE INDEX call_logs_incident_idx ON call_logs (incident_id, started_at DESC);
