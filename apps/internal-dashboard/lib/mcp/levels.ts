import { levelForRe, reForHours, reForProject } from "@/app/_generated/config";
import { EARNED_PROJECT_STATUSES, earnedCollaboratorHours, earnedProjectHours } from "../earnedProject";
import { finiteNumber, type McpQuery } from "./safe";

// There is no stored level on `users`: a level is a display of lifetime RE, and
// RE is derived from earned project hours, banked collaborations and flat Vault
// awards. This mirrors lib/db.ts lifetimeRe() (and the server's totalCommunityRe)
// but reads every player in three bulk queries instead of looping per player.

export interface LevelCount {
  level: number;
  players: number;
}

const STATUSES = EARNED_PROJECT_STATUSES;

export async function loadLevelDistribution(q: McpQuery): Promise<LevelCount[]> {
  const [users, owned, collabs, vault] = await Promise.all([
    q(`select id from users`),
    q(
      `select user_id, approved_hours, hackatime_seconds, level, sidequest_id, status, is_update, prior_approved_hours
         from projects
        where status = any($1) and banned_at is null`,
      [STATUSES],
    ),
    q(
      `select c.user_id, c.approved_hours, c.prior_approved_hours, p.status, p.is_update, p.level
         from project_collaborators c
         join projects p on p.id = c.project_id
        where c.status in ('accepted','removed')
          and p.status = any($1) and p.banned_at is null
          and p.user_id <> c.user_id`,
      [STATUSES],
    ),
    q(`select user_id, coalesce(sum(re_awarded), 0) as re from vault_chapter_awards group by user_id`),
  ]);

  const re = new Map<string, number>();
  const add = (userId: unknown, amount: number) => {
    const id = String(userId);
    re.set(id, (re.get(id) ?? 0) + amount);
  };

  for (const p of owned) {
    const hours = earnedProjectHours({
      status: String(p.status),
      is_update: p.is_update === true,
      approved_hours: p.approved_hours == null ? null : Number(p.approved_hours),
      prior_approved_hours: p.prior_approved_hours == null ? null : Number(p.prior_approved_hours),
      hackatime_seconds: p.hackatime_seconds == null ? null : Number(p.hackatime_seconds),
    });
    if (hours !== null) add(p.user_id, reForProject(hours, Number(p.level) || 1, p.sidequest_id != null));
  }

  for (const c of collabs) {
    const hours = earnedCollaboratorHours(
      { status: String(c.status), is_update: c.is_update === true },
      {
        approved_hours: c.approved_hours == null ? null : Number(c.approved_hours),
        prior_approved_hours: c.prior_approved_hours == null ? null : Number(c.prior_approved_hours),
      },
    );
    if (hours !== null && hours > 0) add(c.user_id, reForHours(hours, Number(c.level) || 1));
  }

  for (const v of vault) add(v.user_id, finiteNumber(v.re));

  // Same rounding as lifetimeRe(), so a player lands on the level the app shows.
  const byLevel = new Map<number, number>();
  for (const u of users) {
    const total = Math.round((re.get(String(u.id)) ?? 0) * 10) / 10;
    const level = levelForRe(total);
    byLevel.set(level, (byLevel.get(level) ?? 0) + 1);
  }
  return [...byLevel.entries()].sort((a, b) => a[0] - b[0]).map(([level, players]) => ({ level, players }));
}
