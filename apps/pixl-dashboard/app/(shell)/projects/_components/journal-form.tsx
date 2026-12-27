"use client";

import { useId, useRef, useState } from "react";
import { Button, field, panel } from "@/components/ui/primitives";
import { cn } from "@/lib/cn";
import { MdEditor } from "./md-editor";
import { hint } from "./styles";

export interface JournalDraft {
  title: string;
  content: string;
  hours: number;
}

/** Title + markdown body + extra hours, used for both new and edited entries. */
export function JournalForm({
  initial,
  submitLabel,
  pending,
  disabled,
  onSubmit,
  onCancel,
  onDraft,
}: {
  initial: JournalDraft;
  submitLabel: string;
  pending?: boolean;
  disabled?: boolean;
  onSubmit: (d: JournalDraft) => Promise<boolean>;
  onCancel?: () => void;
  onDraft?: (d: JournalDraft) => void;
}) {
  const [d, setD] = useState<JournalDraft>(initial);
  // The box keeps what was typed ("", "1.") while the entry holds the number.
  const [hoursText, setHoursText] = useState(String(initial.hours));
  // Read through a ref: an image upload calls back long after the render it
  // started in, and must not put the older title, text or hours back.
  const latest = useRef(d);
  const update = (patch: Partial<JournalDraft>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setD(next);
    onDraft?.(next);
  };

  const hoursId = useId();

  return (
    <div className={cn(panel, "flex flex-col gap-2 p-3")}>
      <input
        aria-label="Entry title (optional)"
        className={field}
        maxLength={120}
        placeholder="Title (optional)"
        value={d.title}
        disabled={disabled}
        onChange={(e) => update({ title: e.target.value })}
      />
      <MdEditor value={d.content} onChange={(content) => update({ content })} hours={d.hours} disabled={disabled} />
      <div className="mt-[8px] flex flex-wrap items-center gap-[10px]">
        <label htmlFor={hoursId} className={hint()} title="Only hours Hackatime didn't already track, it logs your coding time automatically.">
          extra hours (not tracked by Hackatime):
        </label>
        <input
          id={hoursId}
          inputMode="decimal"
          className={cn(field, "w-[90px]")}
          type="number"
          min={0}
          max={100}
          step={0.5}
          value={hoursText}
          disabled={disabled}
          onChange={(e) => {
            setHoursText(e.target.value);
            update({ hours: Math.min(Math.max(Number(e.target.value) || 0, 0), 100) });
          }}
          onBlur={() => setHoursText(String(latest.current.hours))}
        />
        <span className="ml-auto flex gap-2">
          {onCancel ? (
            <Button variant="ghost" onClick={onCancel} disabled={pending}>
              CANCEL
            </Button>
          ) : null}
          <Button
            disabled={disabled || pending || !d.content.trim()}
            onClick={async () => {
              if (await onSubmit({ ...d, title: d.title.trim(), content: d.content.trim() }) && !onCancel) {
                const empty = { title: "", content: "", hours: 0 };
                latest.current = empty;
                setD(empty);
                setHoursText("0");
              }
            }}
          >
            {pending ? "SAVING..." : submitLabel}
          </Button>
        </span>
      </div>
    </div>
  );
}
