"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Icon } from "@/app/_ui/ui";
import { EMPTY_FILTERS, activeFilterCount, filterParams, toggle, type FulfillmentFilters } from "@/lib/fulfillmentFilters";
import type { SortKey } from "@/lib/eligibility/format";

// Picks made within this window reload the queue once, not once per click.
const BATCH_MS = 220;

export type FilterKey = "elig" | "verify" | "type" | "region" | "flag" | "by" | "wait" | "sort";

export interface FilterGroup {
  key: FilterKey;
  title: string;
  hint: string;
  options: { value: string; label: string }[];
}

interface Selection {
  filters: FulfillmentFilters;
  sort: SortKey;
}

function selected(s: Selection, key: FilterKey): string[] {
  if (key === "sort") return [s.sort];
  if (key === "wait") return s.filters.wait ? [s.filters.wait] : [];
  return s.filters[key];
}

// value null is the group's "All" chip.
function pick(s: Selection, key: FilterKey, value: string | null): Selection {
  if (key === "sort") return { ...s, sort: (value ?? "newest") as SortKey };
  if (key === "wait") return { ...s, filters: { ...s.filters, wait: value as FulfillmentFilters["wait"] } };
  const next = value === null ? [] : toggle<string>(s.filters[key], value);
  return { ...s, filters: { ...s.filters, [key]: next } };
}

export function FilterBar({
  groups,
  filters,
  sort,
  base,
}: {
  groups: FilterGroup[];
  filters: FulfillmentFilters;
  sort: SortKey;
  // The URL params filtering doesn't touch: tab, my queue, search.
  base: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // What the user has picked but the server hasn't rendered yet.
  const [draft, setDraft] = useState<Selection | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const current = draft ?? { filters, sort };
  // Read by click handlers, so two picks in the same frame both count.
  const latest = useRef(current);
  latest.current = current;
  const serverKey = `${filterParams(filters).join()}|${sort}`;

  // Drop the draft once the server has caught up with it.
  useEffect(() => {
    if (!pending && !timer.current) setDraft(null);
  }, [pending, serverKey]);

  // Switching tab or searching abandons a batch that hasn't been sent.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      setDraft(null);
    },
    [base],
  );

  // "F" opens the panel; Escape or a click outside closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = details.current;
      if (!el) return;
      if (e.key === "Escape" && el.open) {
        el.open = false;
        el.querySelector("summary")?.focus();
        return;
      }
      const typing = (e.target as HTMLElement).closest("input, textarea, select, [contenteditable]");
      if (e.key.toLowerCase() !== "f" || typing || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      el.open = !el.open;
    };
    const onDown = (e: PointerEvent) => {
      const el = details.current;
      // Removing an active pill is part of filtering, so it keeps the panel open.
      const target = e.target as Element;
      if (el?.open && !el.contains(target) && !target.closest(".fw-filter-active")) el.open = false;
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, []);

  const apply = (change: (s: Selection) => Selection) => {
    const next = change(latest.current);
    latest.current = next;
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const params = new URLSearchParams(base);
      for (const [key, value] of filterParams(next.filters)) params.set(key, value);
      if (next.sort !== "newest") params.set("sort", next.sort);
      const qs = params.toString();
      start(() => router.push(qs ? `/fulfillment?${qs}` : "/fulfillment", { scroll: false }));
    }, BATCH_MS);
  };

  const count = activeFilterCount(current.filters) + Number(current.sort !== "newest");
  const busy = draft !== null || pending;
  const active = groups
    .filter((g) => g.key !== "sort")
    .flatMap((g) =>
      selected(current, g.key).map((value) => ({
        key: g.key,
        value,
        label: g.options.find((o) => o.value === value)?.label ?? value,
      })),
    );
  const clear = () => apply(() => ({ filters: EMPTY_FILTERS, sort: "newest" }));

  return (
    <>
      <div className="fw-filters-shell" data-filtering={busy ? "true" : undefined}>
        <details className="fw-filters" ref={details}>
          <summary className="fw-filter-toggle" aria-keyshortcuts="f" title="Filters (F)">
            <Icon glyph="settings" size={16} />
            <span>Filters</span>
            {count > 0 && (
              <span className="fw-filter-count" key={count}>
                {count} active
              </span>
            )}
          </summary>
          <div className="fw-filter-body">
            {groups.map((g, i) => {
              const on = selected(current, g.key);
              return (
                <div key={g.key} className="fw-filter-group" style={{ "--row": i } as React.CSSProperties}>
                  <div className="fw-filter-group-title">
                    <strong>{g.title}</strong>
                    <span>{g.hint}</span>
                  </div>
                  <div className="fw-chips" role="group" aria-label={g.title}>
                    {g.key !== "sort" && (
                      <button type="button" className="fw-chip" aria-pressed={on.length === 0} onClick={() => apply((s) => pick(s, g.key, null))}>
                        {g.key === "wait" ? "Any" : "All"}
                      </button>
                    )}
                    {g.options.map((o) => {
                      const isOn = on.includes(o.value);
                      // Single-choice groups: clicking the chosen chip again keeps or clears it.
                      const value = g.key === "wait" && isOn ? null : o.value;
                      return (
                        <button key={o.value} type="button" className="fw-chip" aria-pressed={isOn} onClick={() => apply((s) => pick(s, g.key, value))}>
                          {o.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {count > 0 && (
              <button type="button" className="fw-filter-reset" onClick={clear}>
                Clear extra filters
              </button>
            )}
          </div>
        </details>
      </div>
      {active.length > 0 && (
        <div className="fw-filter-active" aria-label="Active filters">
          {active.map((a) => (
            <button
              key={`${a.key}:${a.value}`}
              type="button"
              className="fw-filter-pill"
              aria-label={`Remove filter ${a.label}`}
              onClick={() => apply((s) => pick(s, a.key, a.key === "wait" ? null : a.value))}
            >
              {a.label}
              <span aria-hidden="true">×</span>
            </button>
          ))}
          <button type="button" className="fw-filter-reset" onClick={clear}>
            Clear all
          </button>
        </div>
      )}
    </>
  );
}
