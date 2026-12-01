CREATE TABLE offer_idempotency (
  actor_id uuid NOT NULL REFERENCES users(id),
  key text NOT NULL,
  assignment_id uuid NOT NULL REFERENCES assignments(id),
  action text NOT NULL CHECK (action IN ('accepted','declined')),
  PRIMARY KEY(actor_id,key)
);
ALTER TABLE incidents ADD COLUMN unmatched_since timestamptz;
ALTER TABLE incidents ADD COLUMN next_match_at timestamptz;
ALTER TABLE incidents ADD COLUMN escalated_at timestamptz;
