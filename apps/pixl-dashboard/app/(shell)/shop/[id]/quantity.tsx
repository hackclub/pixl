"use client";

import { useState } from "react";
import { smallCaps } from "../shop-styles";
import { parseQuantity, stepQuantity, MAX_QUANTITY } from "./item-lib";

const stepBtn = "min-w-[38px] border-2 border-stroke bg-panel-2 px-2 font-bold hover:bg-panel-deep disabled:opacity-40";

/**
 * Quantity stepper. The box keeps what the player typed while they edit, so it
 * can be cleared and retyped; the order quantity only follows valid numbers.
 */
export function Quantity({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);

  function step(by: number) {
    setDraft(null);
    onChange(stepQuantity(value, by));
  }

  return (
    <div className="flex items-center gap-[10px]">
      <label className={smallCaps} htmlFor="qty-input">
        QTY
      </label>
      <div className="flex min-h-[36px]">
        <button type="button" className={stepBtn} aria-label="One less" disabled={value <= 1} onClick={() => step(-1)}>
          −
        </button>
        <input
          id="qty-input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className="w-[64px] border-y-2 border-stroke bg-panel text-center text-ink tabular-nums pointer-coarse:text-[16px]"
          value={draft ?? String(value)}
          onChange={(e) => {
            const text = e.target.value.replace(/\D/g, "").slice(0, 3);
            setDraft(text);
            const n = parseQuantity(text);
            if (n !== null) onChange(n);
          }}
          onBlur={() => setDraft(null)}
        />
        <button
          type="button"
          className={stepBtn}
          aria-label="One more"
          disabled={value >= MAX_QUANTITY}
          onClick={() => step(1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
