export const round1 = (n: number): number => Math.round(n * 10) / 10;

export interface JournalRow {
  hours: number | string;
  approved_hours?: number | string | null;
  user_id?: string;
}

function sumJournalHours(journals: JournalRow[], raw: boolean): number {
  return round1(
    journals.reduce((s, j) => s + (Number(raw ? j.hours : (j.approved_hours ?? j.hours)) || 0), 0),
  );
}

/**
 * The owner's claimed hours: their tracked Hackatime plus their own journal
 * entries (after per-entry deflation). With ownerUserId set, teammates'
 * journals are left out, so deflating a teammate's entry never changes the
 * owner's credit. Teammates are counted with computeMemberHours.
 */
export function computeClaimedHours(params: {
  hackatimeSeconds: number | null | undefined;
  kind?: string | null;
  /** Isolates the owner's own journal entries (and, for hardware, folds them out of Hackatime). */
  ownerUserId?: string;
  journals: JournalRow[];
  raw?: boolean;
}): number {
  const { hackatimeSeconds, kind, ownerUserId, journals, raw = false } = params;
  const ownerJournals = ownerUserId ? journals.filter((j) => j.user_id === ownerUserId) : journals;
  const journalHours = sumJournalHours(ownerJournals, raw);
  const rawTrackedHours = round1(((Number(hackatimeSeconds) || 0) / 3600));

  if (kind === "hardware") {
    const rawOwnerJournalHours = sumJournalHours(ownerJournals, true);
    const hackatimeOnlyHours = Math.max(0, round1(rawTrackedHours - rawOwnerJournalHours));
    return round1(hackatimeOnlyHours + journalHours);
  }

  return round1(rawTrackedHours + journalHours);
}

/**
 * A teammate's claimed hours, the same rule as the owner's: their own tracked
 * Hackatime plus their own journal entries after deflation. Pass only that
 * teammate's journals.
 */
export function computeMemberHours(params: {
  hackatimeSeconds: number | null | undefined;
  journals: JournalRow[];
}): number {
  const tracked = round1((Number(params.hackatimeSeconds) || 0) / 3600);
  return round1(tracked + sumJournalHours(params.journals, false));
}
