// The fulfillment queue's filters, carried entirely in the URL. Values within
// one group are OR'ed together, groups are AND'ed.
import { ELIGIBILITY_FILTERS, VERIFICATION_FILTERS } from "./eligibility/format";
import type { EligibilityStatus, VerificationLabel } from "./eligibility/engine";
import { SHOP_CATEGORIES, type ShopCategory } from "./shopCategories";
import { SHOP_REGIONS, type ShopRegion } from "./shopRegions";

export const FLAG_FILTERS = ["flagged", "beacon"] as const;
export type FlagFilter = (typeof FLAG_FILTERS)[number];
export const FLAG_LABEL: Record<FlagFilter, string> = { flagged: "Flagged", beacon: "Beacon reward" };

// Minimum age of an order, in days. Single choice: the thresholds nest.
export const WAIT_FILTERS = ["3", "7", "14"] as const;
export type WaitFilter = (typeof WAIT_FILTERS)[number];

const MAX_FULFILLERS = 25;

export interface FulfillmentFilters {
  elig: EligibilityStatus[];
  verify: VerificationLabel[];
  type: ShopCategory[];
  region: ShopRegion[];
  flag: FlagFilter[];
  by: string[];
  wait: WaitFilter | null;
}

export const EMPTY_FILTERS: FulfillmentFilters = {
  elig: [],
  verify: [],
  type: [],
  region: [],
  flag: [],
  by: [],
  wait: null,
};

type Param = string | string[] | undefined;
export type FilterSearchParams = Partial<Record<keyof FulfillmentFilters, Param>>;

function split(value: Param): string[] {
  return [value ?? []].flat().flatMap((v) => v.split(","));
}

// Canonical order, so the same selection always produces the same URL.
function pick<T extends string>(value: Param, allowed: readonly T[]): T[] {
  const wanted = new Set(split(value));
  return allowed.filter((a) => wanted.has(a));
}

export function parseFilters(params: FilterSearchParams): FulfillmentFilters {
  return {
    elig: pick(params.elig, ELIGIBILITY_FILTERS),
    verify: pick(params.verify, VERIFICATION_FILTERS),
    type: pick(params.type, SHOP_CATEGORIES),
    region: pick(params.region, SHOP_REGIONS),
    flag: pick(params.flag, FLAG_FILTERS),
    by: [...new Set(split(params.by).filter((v) => /^[A-Z0-9]{2,20}$/.test(v)))].slice(0, MAX_FULFILLERS),
    wait: pick(params.wait, WAIT_FILTERS)[0] ?? null,
  };
}

export function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export function filterParams(f: FulfillmentFilters): [string, string][] {
  const entries: [string, string][] = [
    ["elig", f.elig.join(",")],
    ["verify", f.verify.join(",")],
    ["type", f.type.join(",")],
    ["region", f.region.join(",")],
    ["flag", f.flag.join(",")],
    ["by", f.by.join(",")],
    ["wait", f.wait ?? ""],
  ];
  return entries.filter(([, v]) => v !== "");
}

export function activeFilterCount(f: FulfillmentFilters): number {
  return (
    f.elig.length + f.verify.length + f.type.length + f.region.length + f.flag.length + f.by.length + (f.wait ? 1 : 0)
  );
}

// Eligibility and verification are computed after an order is loaded; the rest
// are columns, so they must be applied in SQL before the page limit.
export function hasDbFilters(f: FulfillmentFilters): boolean {
  return f.type.length + f.region.length + f.flag.length + f.by.length > 0 || f.wait !== null;
}
