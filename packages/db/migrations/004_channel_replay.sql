CREATE TABLE channel_cursors (
  channel text PRIMARY KEY,
  last_seq integer NOT NULL
);
CREATE TABLE channel_events (
  channel text NOT NULL REFERENCES channel_cursors(channel),
  seq integer NOT NULL,
  event_id bigint NOT NULL REFERENCES incident_events(id) ON DELETE CASCADE,
  PRIMARY KEY (channel, seq),
  UNIQUE (channel, event_id)
);
CREATE INDEX incident_events_outbox_idx ON incident_events(id) WHERE published_at IS NULL;
