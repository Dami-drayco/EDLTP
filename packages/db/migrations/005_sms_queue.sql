ALTER TABLE sms_outbox ADD COLUMN kind text NOT NULL DEFAULT 'offer' CHECK (kind IN ('offer','check_in'));
ALTER TABLE sms_outbox ADD COLUMN expires_at timestamptz;
ALTER TABLE sms_outbox ADD COLUMN sent_at timestamptz;
CREATE UNIQUE INDEX sms_outbox_dedupe ON sms_outbox(assignment_id,kind);
CREATE UNIQUE INDEX sms_outbox_token_idx ON sms_outbox(token_hash);
CREATE INDEX sms_outbox_queue_idx ON sms_outbox(created_at) WHERE status='queued';
