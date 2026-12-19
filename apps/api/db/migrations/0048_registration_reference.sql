-- Registration form: an optional "Reference" field beside "Total professional experience" (2026-12-12) —
-- who referred the person to SGK. Partners registered earlier have NULL.
ALTER TABLE partner.registration_details ADD COLUMN IF NOT EXISTS reference varchar(120);
