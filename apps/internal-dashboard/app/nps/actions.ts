"use server";

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { guardedAction } from "@/lib/guard";
import { listNpsRows, setNpsDismissed } from "@/lib/nps";
import { isWave } from "@/lib/npsMath";
import { rafflePool, type Entrant } from "@/lib/npsRaffle";

export const toggleNpsDismissed = guardedAction("nps.dismiss", "owner", async (access, formData: FormData) => {
  const id = Number(formData.get("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return;
  await setNpsDismissed(id, formData.get("dismiss") === "1", access.session.slackId);
  revalidatePath("/nps");
});

const pickInput = z.object({
  wave: z.string().refine(isWave).nullable(),
  eligibleOnly: z.boolean(),
  skipStaff: z.boolean(),
  /** Players already drawn, so one person cannot win twice in a row of picks. */
  exclude: z.array(z.string().max(64)).max(5000),
});

export interface PickResult {
  winner: Entrant | null;
  /** Players still in the pool before this draw. */
  poolSize: number;
  /** Names that flash past while the reel spins. */
  reel: string[];
}

// The draw happens on the server: it uses a fair random source, and every
// winner leaves an audit row, so a redraw is never silent.
export const pickNpsWinner = guardedAction("nps.raffle_pick", "owner", async (access, input: z.input<typeof pickInput>): Promise<PickResult> => {
  const { wave, eligibleOnly, skipStaff, exclude } = pickInput.parse(input);
  const rows = (await listNpsRows()).filter((r) => wave === null || r.wave === wave);
  const drawn = new Set(exclude);
  const pool = rafflePool(rows, { eligibleOnly, skipStaff }).filter((e) => !drawn.has(e.playerId));
  if (pool.length === 0) return { winner: null, poolSize: 0, reel: [] };

  const winner = pool[randomInt(pool.length)]!;
  await audit({
    action: "nps.raffle_winner",
    result: "ok",
    slackId: access.session.slackId,
    target: `nps_response:${winner.answerId}`,
    meta: { wave: wave ?? "all", eligibleOnly, skipStaff, poolSize: pool.length, redraws: drawn.size },
  });
  const reel = Array.from({ length: 24 }, () => pool[randomInt(pool.length)]!.name);
  return { winner, poolSize: pool.length, reel };
});
