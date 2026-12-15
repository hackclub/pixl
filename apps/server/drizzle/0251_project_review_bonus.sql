-- Extra pixels paid to whoever gives the final (second pass) approval on this
-- project, on top of the normal reviewer rate from review_payout_settings.
-- 0 for almost every project. An owner sets it on a project that has been
-- sitting in the queue or has no usable first-pass justification, so the
-- reviewer who picks it up gets paid for the extra work.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS review_bonus_px NUMERIC NOT NULL DEFAULT 0;
