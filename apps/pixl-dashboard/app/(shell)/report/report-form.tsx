"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Input, Label, Notice, Textarea } from "@/components/ui/primitives";
import { useAction } from "@/components/use-action";
import { fileReport, searchPlayers, type PlayerHit } from "./actions";
import { ANON_DEFAULT, ANON_LABEL } from "./copy";

export function ReportForm() {
  const [q, setQ] = useState("");
  // null: nothing searched yet, so "no match" only shows after a real answer.
  const [hits, setHits] = useState<PlayerHit[] | null>(null);
  const [picked, setPicked] = useState<PlayerHit | null>(null);
  const [reason, setReason] = useState("");
  const [anonymous, setAnonymous] = useState(ANON_DEFAULT);
  const [done, setDone] = useState(false);
  const search = useAction(searchPlayers);
  const submit = useAction(fileReport);
  const { run: runSearch, setError: setSearchError } = search;

  useEffect(() => {
    setHits(null);
    setSearchError(null);
    const term = q.trim();
    if (picked || term.length < 2) return;
    // A slow answer to an earlier term must not replace the current one.
    let stale = false;
    const timer = setTimeout(async () => {
      const res = await runSearch({ q: term });
      if (!stale && res.ok) setHits(res.data);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q, picked, runSearch, setSearchError]);

  async function onSubmit() {
    if (!picked) return;
    setDone(false);
    const res = await submit.run({ targetId: picked.id, reason: reason.trim(), anonymous });
    if (res.ok) {
      setDone(true);
      setReason("");
      setPicked(null);
      setQ("");
    }
  }

  const submitError =
    submit.error && submit.error.toLowerCase().includes("slow down")
      ? "You're reporting too often, try again later."
      : submit.error;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Label htmlFor="report-q">Who are you reporting?</Label>
        {picked ? (
          <div className="flex flex-wrap items-center gap-2.5 text-sm">
            Reporting: <Badge tone="gold">{picked.display_name}</Badge>
            <Button size="sm" variant="dark" onClick={() => setPicked(null)}>
              change
            </Button>
          </div>
        ) : (
          <div className="relative">
            <Input
              id="report-q"
              autoComplete="off"
              placeholder="Search a player's name..."
              value={q}
              maxLength={64}
              onChange={(e) => setQ(e.target.value)}
            />
            {hits?.length ? (
              <div
                className="absolute right-0 left-0 z-10 mt-[2px] max-h-[220px] overflow-y-auto border-2 border-stroke bg-panel-deep"
                role="group"
                aria-label="Matching players"
              >
                {hits.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="block w-full border-0 bg-transparent px-[12px] py-[9px] text-left text-ink [font:inherit] hover:bg-panel-2 focus-visible:outline-offset-[-3px]"
                    onClick={() => setPicked(p)}
                  >
                    {p.display_name}
                  </button>
                ))}
              </div>
            ) : null}
            <p role="status" className="mt-[4px] min-h-[1.5em] text-[12.5px] text-faint">
              {search.pending
                ? "Searching..."
                : search.error
                  ? <span className="text-bad">{search.error}</span>
                  : hits === null
                    ? ""
                    : hits.length === 0
                      ? "No player by that name."
                      : `${hits.length} player${hits.length === 1 ? "" : "s"} found, pick one.`}
            </p>
          </div>
        )}
      </div>

      <div>
        <Label htmlFor="report-reason">What happened? (optional but helps a lot)</Label>
        <Textarea
          id="report-reason"
          maxLength={500}
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. they kept insulting me in chat near the village..."
        />
      </div>

      <label className="flex items-start gap-2.5 text-sm leading-normal">
        <input
          type="checkbox"
          className="mt-1"
          checked={anonymous}
          onChange={(e) => setAnonymous(e.target.checked)}
        />
        <span>{ANON_LABEL}</span>
      </label>

      {done ? <Notice tone="good">Report filed, thanks for keeping Pixl safe.</Notice> : null}
      {submitError ? <Notice tone="bad">{submitError}</Notice> : null}

      <div>
        <Button onClick={onSubmit} disabled={!picked || submit.pending}>
          {submit.pending ? "SUBMITTING..." : "SUBMIT REPORT"}
        </Button>
      </div>
    </div>
  );
}
