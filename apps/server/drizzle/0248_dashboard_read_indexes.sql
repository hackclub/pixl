-- Indexes for the internal dashboard's hottest read paths. The dashboard is
-- deny-by-default and force-dynamic, so every navigation re-runs these
-- queries; without the indexes below the bigger tables (projects, users,
-- pixel_transactions, review_audits) fall back to sequential scans.
--
-- All partial indexes match the exact filters used by the review queues
-- (lib/db.ts listShippedProjects / countReviewTabs and friends).

-- Review queues: shipped projects oldest-first, and the two second-pass tabs.
create index if not exists projects_review_queue_idx
  on projects (status, shipped_at)
  where archived_at is null and rejected_at is null and banned_at is null;

create index if not exists projects_second_pass_queue_idx
  on projects (status, second_pass_verdict, first_pass_verdict)
  where archived_at is null and rejected_at is null and banned_at is null;

-- Projects list (newest first) and the overview's "projects this week" count.
create index if not exists projects_created_at_idx on projects (created_at desc);

-- Players list: newest 500, plus per-player counts.
create index if not exists users_created_at_idx on users (created_at desc);
create index if not exists bans_user_created_idx on bans (user_id, created_at desc);

-- Activity feed / pixel flow charts.
create index if not exists pixel_transactions_created_at_idx
  on pixel_transactions (created_at desc);
create index if not exists mod_actions_created_at_idx
  on mod_actions (created_at desc);

-- Fulfillment "All" tab pages by created_at without a status filter.
create index if not exists shop_orders_created_at_idx
  on shop_orders (created_at desc, id desc);

-- Review audit pages group by reviewer and deflation lookups filter by verdict.
create index if not exists review_audits_reviewer_idx on review_audits (reviewer);
create index if not exists review_audits_verdict_project_idx
  on review_audits (verdict, project_id, created_at);
