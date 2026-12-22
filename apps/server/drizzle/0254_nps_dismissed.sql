-- An owner can dismiss a junk NPS answer. It stays in the table and on the
-- results page (and can be restored), but no longer counts towards any number.
ALTER TABLE nps_responses ADD COLUMN IF NOT EXISTS dismissed_at timestamptz;
ALTER TABLE nps_responses ADD COLUMN IF NOT EXISTS dismissed_by text;
