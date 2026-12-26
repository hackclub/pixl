"use client";

import { useEffect, useRef, useState } from "react";
import { launchConfetti } from "@/app/_components/ReviewCelebration";
import Icon from "@/app/_ui/Icon";
import { Badge, Muted, buttonClass } from "@/app/_ui/ui";
import type { Entrant } from "@/lib/npsRaffle";
import { pickNpsWinner } from "./actions";

export interface PoolCounts {
  everyone: number;
  everyoneNoStaff: number;
  eligible: number;
  eligibleNoStaff: number;
}

// Slower and slower, about 2.4 seconds in all, so the reel visibly settles.
const delayAt = (i: number, total: number) => 45 + Math.round(330 * (i / total) ** 3);

export function RafflePicker({ wave, counts }: { wave: string | null; counts: PoolCounts }) {
  const [eligibleOnly, setEligibleOnly] = useState(false);
  const [skipStaff, setSkipStaff] = useState(true);
  const [drawn, setDrawn] = useState<Entrant[]>([]);
  const [spinning, setSpinning] = useState(false);
  const [reel, setReel] = useState<{ name: string; step: number } | null>(null);
  const [winner, setWinner] = useState<Entrant | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  const poolSize = eligibleOnly
    ? skipStaff ? counts.eligibleNoStaff : counts.eligible
    : skipStaff ? counts.everyoneNoStaff : counts.everyone;

  function reveal(entrant: Entrant, animate: boolean) {
    setReel(null);
    setWinner(entrant);
    setDrawn((list) => [entrant, ...list]);
    setSpinning(false);
    if (animate) launchConfetti();
  }

  function spin(names: string[], entrant: Entrant, step: number) {
    if (step >= names.length) return reveal(entrant, true);
    setReel({ name: names[step]!, step });
    timer.current = window.setTimeout(() => spin(names, entrant, step + 1), delayAt(step, names.length));
  }

  async function pick() {
    setSpinning(true);
    setWinner(null);
    setMessage(null);
    try {
      const out = await pickNpsWinner({ wave, eligibleOnly, skipStaff, exclude: drawn.map((e) => e.playerId) });
      if (!out.winner) {
        setSpinning(false);
        setMessage(drawn.length ? "Everyone in this pool has been picked. Start over to draw again." : "Nobody is in this pool yet.");
        return;
      }
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) reveal(out.winner, false);
      else spin([...out.reel, out.winner.name], out.winner, 0);
    } catch {
      setSpinning(false);
      setMessage("Could not pick anyone. Reload the page and try again.");
    }
  }

  function reset() {
    setDrawn([]);
    setWinner(null);
    setMessage(null);
  }

  // A different pool is a different draw: an old winner may not belong in it.
  function newDraw(change: () => void) {
    change();
    reset();
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={eligibleOnly} disabled={spinning} onChange={(e) => newDraw(() => setEligibleOnly(e.target.checked))} />
          Only players who can win the grant
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={skipStaff} disabled={spinning} onChange={(e) => newDraw(() => setSkipStaff(e.target.checked))} />
          Skip staff
        </label>
        <Muted>
          <span key={poolSize} className="nps-swap hc-mono font-bold">{poolSize}</span> in the pool
        </Muted>
      </div>

      <div className="nps-stage" data-state={spinning ? "spinning" : winner ? "won" : "idle"} aria-live="polite">
        {spinning ? (
          <div className="nps-reel" aria-hidden>
            <span key={reel?.step ?? -1} className="nps-reel-name">{reel?.name ?? "..."}</span>
          </div>
        ) : winner ? (
          <div key={winner.playerId} className="nps-winner">
            <span className="nps-winner-icon" aria-hidden>
              <Icon glyph="trophy" size={32} />
            </span>
            <div className="hc-title break-words">{winner.name}</div>
            {winner.slackId && <Muted className="hc-mono text-xs">{winner.slackId}</Muted>}
            <div className="flex flex-wrap justify-center gap-2">
              <Badge tone="cyan">{winner.score} / 10</Badge>
              <Badge tone={winner.shipped ? "success" : "danger"}>{winner.shipped ? "Shipped a project" : "No shipped project"}</Badge>
              <Badge tone={winner.realFeedback ? "success" : "warning"}>{winner.realFeedback ? "Real feedback" : "Little or no feedback"}</Badge>
              {winner.isStaff && <Badge outline>staff</Badge>}
            </div>
            {winner.reason && <p className="nps-quote">{winner.reason}</p>}
            {winner.fixText && (
              <p className="nps-quote">
                <Muted>Idea: </Muted>
                {winner.fixText}
              </p>
            )}
          </div>
        ) : (
          <Muted className="nps-idle">
            <span className="nps-dice" aria-hidden>
              <Icon glyph="party" size={32} />
            </span>
            {message ?? "Press the button to draw one player at random."}
          </Muted>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass("primary", "lg")} onClick={pick} disabled={spinning || poolSize === 0}>
          <Icon glyph="view-reload" size={20} className={spinning ? "nps-spin" : undefined} />
          {spinning ? "Picking..." : drawn.length ? "Pick another" : "Pick someone"}
        </button>
        {drawn.length > 0 && (
          <button type="button" className={buttonClass("ghost", "md")} onClick={reset} disabled={spinning}>
            Start over
          </button>
        )}
      </div>

      {drawn.length > 1 && (
        <div>
          <p className="hc-caption m-0 mb-2 text-xs">Picked so far, newest first. Nobody is picked twice until you start over.</p>
          <ol className="nps-history">
            {drawn.map((e, i) => (
              <li key={e.playerId}>
                <span className="hc-mono hc-caption">#{drawn.length - i}</span>
                <span className="font-bold">{e.name}</span>
                {e.slackId && <Muted className="hc-mono text-xs">{e.slackId}</Muted>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
