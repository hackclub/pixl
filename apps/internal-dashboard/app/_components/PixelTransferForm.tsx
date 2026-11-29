"use client";

import { useState } from "react";
import { transferPlayerPixels, type PlayerHit } from "@/app/actions";
import { config } from "@/app/_generated/config";
import { ActionButton, Details, Field, Input, Textarea } from "@/app/_ui/ui";
import { PlayerPicker } from "./PlayerPicker";

const PX_PER_DOLLAR = 1 / config.economy.pixelValueUsd;

function fmtPx(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toLocaleString("en-US") : rounded.toFixed(1)} px`;
}

// Owner-only player-to-player transfer. The current player can send pixels to
// another player, or receive pixels from them; either way the other side is
// picked with the same typeahead as the rest of the dashboard.
export function PixelTransferForm({
  player,
  balance,
  back,
}: {
  player: { id: string; name: string };
  balance: number;
  back: string;
}) {
  const [direction, setDirection] = useState<"out" | "in">("out");
  const [other, setOther] = useState<PlayerHit | null>(null);
  const [amount, setAmount] = useState("");
  const [dollars, setDollars] = useState("");

  const numeric = Number(amount);
  const validAmount = Number.isFinite(numeric) && numeric > 0;
  const overBalance = direction === "out" && validAmount && numeric > balance;
  const otherName = other?.name ?? "the other player";
  const fromName = direction === "out" ? player.name : otherName;
  const toName = direction === "out" ? otherName : player.name;

  // Live old → new preview. The other player's balance comes from the
  // typeahead hit, so treat it as a hint: the transfer action re-reads both
  // wallets under a row lock before moving anything.
  const previewAmount = validAmount ? Math.round(numeric) : 0;
  const otherBalance = other?.pixels ?? null;
  const senderBalance = direction === "out" ? balance : otherBalance;
  const receiverBalance = direction === "out" ? otherBalance : balance;
  const otherShort =
    direction === "in" && previewAmount > 0 && otherBalance !== null && previewAmount > otherBalance;
  const preview = [
    {
      key: "from",
      name: fromName,
      before: senderBalance,
      after: senderBalance !== null && previewAmount > 0 ? senderBalance - previewAmount : null,
    },
    {
      key: "to",
      name: toName,
      before: receiverBalance,
      after: receiverBalance !== null && previewAmount > 0 ? receiverBalance + previewAmount : null,
    },
  ];

  return (
    <Details summary="Transfer pixels with another player">
      <form action={transferPlayerPixels} className="flex flex-col gap-4">
        <input type="hidden" name="here" value={player.id} />
        <input type="hidden" name="back" value={back} />
        <input type="hidden" name="direction" value={direction} />

        <div className="grid items-end gap-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
          <div className="hc-segmented" role="tablist" aria-label="Direction">
            {(["out", "in"] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={direction === d}
                className="hc-segmented-item px-3"
                onClick={() => {
                  setDirection(d);
                  setOther(null);
                }}
              >
                {d === "out" ? "Send" : "Receive"}
              </button>
            ))}
          </div>

          <PlayerPicker
            key={direction}
            name="other"
            label={direction === "out" ? "Send to" : "Receive from"}
            placeholder={direction === "out" ? "Search the receiving player" : "Search the sending player"}
            excludeId={player.id}
            onSelect={setOther}
          />

          <div className="flex items-center gap-2">
            <Input
              name="amount"
              type="number"
              min="1"
              step="1"
              required
              placeholder="Pixels"
              aria-label="Pixels"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                setDollars("");
              }}
              className="w-24"
            />
            <span className="hc-muted text-xs">=</span>
            <Input
              type="number"
              min="0"
              step="0.01"
              placeholder="$"
              title="Convert dollars to pixels"
              aria-label="Dollars"
              value={dollars}
              onChange={(e) => {
                const v = e.target.value;
                setDollars(v);
                const n = Number(v);
                setAmount(v && Number.isFinite(n) && n >= 0 ? String(Math.round(n * PX_PER_DOLLAR)) : "");
              }}
              className="w-20"
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="hc-label">Balances</span>
          {preview.map((row) => (
            <div key={row.key} className="flex flex-wrap items-baseline gap-x-2 text-sm">
              <span className="font-bold">{row.name}</span>
              {row.before === null ? (
                <span className="hc-muted">Pick a player to see their balance.</span>
              ) : (
                <span className="tabular-nums">
                  <span className="hc-muted">{fmtPx(row.before)}</span>
                  {row.after !== null && (
                    <>
                      <span className="hc-muted"> → </span>
                      <strong style={{ color: row.after < row.before ? "var(--hc-red)" : "var(--hc-green)" }}>
                        {fmtPx(row.after)}
                      </strong>
                    </>
                  )}
                </span>
              )}
            </div>
          ))}
        </div>

        <p className="hc-caption text-sm">
          A transfer can&apos;t take the sending balance below zero. Player-to-player transfers are logged in the pixel
          log and shown to both players.
        </p>

        {overBalance && (
          <p className="hc-caption text-sm" style={{ color: "var(--hc-red)" }}>
            That&apos;s more than {player.name} has.
          </p>
        )}

        {otherShort && (
          <p className="hc-caption text-sm" style={{ color: "var(--hc-red)" }}>
            That&apos;s more than {otherName} had when you picked them. The transfer will fail unless their balance has
            grown since.
          </p>
        )}

        <Field label="Reason" hint="Required. Shown to both players and in the pixel log.">
          <Textarea name="reason" required rows={2} placeholder="e.g. Moving pixels to the right account" />
        </Field>

        <div>
          <ActionButton
            variant="primary"
            pendingLabel="Transferring..."
            disabled={!other || !validAmount || overBalance}
            confirm={
              other && validAmount
                ? `Move ${amount} pixels from ${fromName} to ${toName}?`
                : undefined
            }
          >
            {validAmount ? `Transfer ${amount} pixels` : "Transfer pixels"}
          </ActionButton>
        </div>
      </form>
    </Details>
  );
}
