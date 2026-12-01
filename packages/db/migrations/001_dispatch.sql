CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE user_role AS ENUM ('requester','responder','dispatcher','admin');
CREATE TYPE responder_kind AS ENUM ('ambulance','fire','police');
CREATE TYPE responder_status AS ENUM ('offline','available','reserved','busy');
CREATE TYPE incident_status AS ENUM ('pending','matching','offered','assigned','en_route','on_scene','resolved','cancelled','unmatched');
CREATE TYPE assignment_status AS ENUM ('offered','accepted','declined','timed_out','en_route','on_scene','completed','cancelled','failed_offline');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role user_role NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE incident_types (
  code text PRIMARY KEY,                       -- e.g. medical_cardiac, fire_structure, crime_in_progress
  label text NOT NULL,
  responder_kind responder_kind NOT NULL,
  required_capabilities text[] NOT NULL DEFAULT '{}',
  preferred_capabilities text[] NOT NULL DEFAULT '{}',
  default_severity smallint NOT NULL CHECK (default_severity BETWEEN 1 AND 3)
);

CREATE TABLE responders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES users(id),
  unit_code text UNIQUE NOT NULL,
  kind responder_kind NOT NULL,
  capabilities text[] NOT NULL DEFAULT '{}',
  status responder_status NOT NULL DEFAULT 'offline',
  conn_state text NOT NULL DEFAULT 'disconnected',   -- connected | degraded | disconnected
  location geography(Point,4326),
  location_updated_at timestamptz,
  last_seen_at timestamptz,
  last_completed_at timestamptz,
  version integer NOT NULL DEFAULT 0
);
CREATE INDEX responders_location_gix ON responders USING GIST (location);
CREATE INDEX responders_caps_gin ON responders USING GIN (capabilities);
CREATE INDEX responders_avail_idx ON responders (status, conn_state);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES users(id),
  type_code text NOT NULL REFERENCES incident_types(code),
  severity smallint NOT NULL CHECK (severity BETWEEN 1 AND 3),
  note text,
  location geography(Point,4326) NOT NULL,
  status incident_status NOT NULL DEFAULT 'pending',
  current_assignment_id uuid,
  event_seq integer NOT NULL DEFAULT 0,          -- per-incident event counter
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (requester_id, idempotency_key)
);
CREATE INDEX incidents_location_gix ON incidents USING GIST (location);
CREATE INDEX incidents_active_idx ON incidents (status) WHERE status NOT IN ('resolved','cancelled');

CREATE TABLE assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id),
  responder_id uuid NOT NULL REFERENCES responders(id),
  status assignment_status NOT NULL,
  attempt_no integer NOT NULL,
  score numeric(6,2),
  distance_m numeric(10,1),
  score_breakdown jsonb,
  offered_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  decline_reason text
);
CREATE UNIQUE INDEX uniq_live_assignment_per_responder
  ON assignments (responder_id) WHERE status IN ('offered','accepted','en_route','on_scene');
CREATE UNIQUE INDEX uniq_live_assignment_per_incident
  ON assignments (incident_id) WHERE status IN ('offered','accepted','en_route','on_scene');

CREATE TABLE incident_events (                   -- replayable, per-incident ordered, doubles as outbox
  id bigserial PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES incidents(id),
  seq integer NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (incident_id, seq)
);

CREATE TABLE audit_log (                         -- append-only: revoke UPDATE/DELETE from the app role
  id bigserial PRIMARY KEY,
  actor_id uuid,
  actor_role user_role,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  before jsonb,
  after jsonb,
  ip inet,
  correlation_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity_idx ON audit_log (entity_type, entity_id, created_at);

CREATE TABLE sms_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  responder_id uuid NOT NULL REFERENCES responders(id),
  incident_id uuid REFERENCES incidents(id),
  assignment_id uuid REFERENCES assignments(id),
  body text NOT NULL,
  token_hash text NOT NULL,                      -- hash of single-use accept/decline token
  status text NOT NULL DEFAULT 'queued',         -- queued | sent | clicked | expired
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE location_breadcrumbs (              -- downsampled trail for replay, not every frame
  responder_id uuid NOT NULL,
  incident_id uuid,
  geom geography(Point,4326) NOT NULL,
  recorded_at timestamptz NOT NULL
);
CREATE INDEX breadcrumbs_idx ON location_breadcrumbs (incident_id, recorded_at);
