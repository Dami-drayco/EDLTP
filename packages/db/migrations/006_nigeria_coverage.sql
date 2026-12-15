-- Nigeria-wide coverage: all 36 states + FCT Abuja and all 774 LGAs.
-- Rows are seeded from packages/shared/src/nigeria.ts (see seed.ts).
CREATE TABLE nigeria_states (
  id text PRIMARY KEY,               -- e.g. lagos, fct-abuja
  name text NOT NULL UNIQUE,
  capital text NOT NULL,
  region text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL
);

CREATE TABLE nigeria_lgas (
  state_id text NOT NULL REFERENCES nigeria_states(id),
  name text NOT NULL,
  PRIMARY KEY (state_id, name)
);

CREATE TABLE hospitals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_id text NOT NULL REFERENCES nigeria_states(id),
  lga text,
  name text NOT NULL,
  area text NOT NULL,
  type text NOT NULL,
  is_demo boolean NOT NULL DEFAULT true,
  UNIQUE (state_id, name),
  FOREIGN KEY (state_id, lga) REFERENCES nigeria_lgas(state_id, name)
);
CREATE INDEX hospitals_state_idx ON hospitals (state_id);

ALTER TABLE incidents
  ADD COLUMN state_id text REFERENCES nigeria_states(id),
  ADD COLUMN lga text,
  ADD FOREIGN KEY (state_id, lga) REFERENCES nigeria_lgas(state_id, name);
CREATE INDEX incidents_state_idx ON incidents (state_id, status);

ALTER TABLE responders
  ADD COLUMN state_id text REFERENCES nigeria_states(id),
  ADD COLUMN lga text,
  ADD FOREIGN KEY (state_id, lga) REFERENCES nigeria_lgas(state_id, name);
CREATE INDEX responders_state_idx ON responders (state_id, status);
