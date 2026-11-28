/**
 * Fixed site electricity amp options (never free text).
 * Guest search "None" is a filter token only — sites store `{}` for no power.
 *
 * `ELECTRICITY_AMP_15_20` (stored as 15) is the combined 15/20A low-tier outlet
 * — never plain "15A". Keeping the numeric `15` avoids rewriting most existing
 * rows that already stored 15 for that plug class.
 *
 * Keep in sync with SQL `public.electricity_amp_values()`
 * (`supabase/migrations/20261128184001_merge_electricity_amps_15_20.sql`
 * + `20261128184549_amps_15_20_review_fix.sql`).
 */
export const ELECTRICITY_AMP_15_20 = 15 as const;

export const ELECTRICITY_AMP_VALUES = [
  ELECTRICITY_AMP_15_20,
  30,
  50,
] as const;

export type ElectricityAmp = (typeof ELECTRICITY_AMP_VALUES)[number];

/** Guest filter token for sites with no electricity (`{}`). */
export const ELECTRICITY_AMP_NONE = "none" as const;

export type ElectricityAmpFilterOption =
  | typeof ELECTRICITY_AMP_NONE
  | ElectricityAmp;

/** Sentinel sent to search RPCs for the "None" filter option. */
export const ELECTRICITY_AMP_NONE_RPC = 0;

/** i18n message keys under `sites.electricityAmps.*`. */
export const ELECTRICITY_AMP_MESSAGE_KEYS = {
  [ELECTRICITY_AMP_15_20]: "amp15",
  30: "amp30",
  50: "amp50",
} as const satisfies Record<ElectricityAmp, string>;

/** Default joiner for plugs on one pedestal (exact outlet list). */
export const ELECTRICITY_AMP_OUTLET_JOINER = " + ";

/** Joiner for park-level union (amps available somewhere, not one pedestal). */
export const ELECTRICITY_AMP_SUMMARY_JOINER = ", ";

const AMP_SET = new Set<number>(ELECTRICITY_AMP_VALUES);

export function isElectricityAmp(value: number): value is ElectricityAmp {
  return AMP_SET.has(value);
}

/**
 * Parse a single amp. Strings must be plain decimal digits (`/^\d+$/`).
 * Numbers must be integers in the allowed set.
 */
export function parseElectricityAmp(value: unknown): ElectricityAmp | undefined {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return undefined;
    if (!isElectricityAmp(value)) return undefined;
    return value;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  if (!isElectricityAmp(n)) return undefined;
  return n;
}

/** Dedupe + keep fixed list order. Drops invalid values. */
export function normalizeElectricityAmps(
  values: readonly unknown[],
): ElectricityAmp[] {
  const selected = new Set<ElectricityAmp>();
  for (const value of values) {
    const amp = parseElectricityAmp(value);
    if (amp != null) selected.add(amp);
  }
  return ELECTRICITY_AMP_VALUES.filter((amp) => selected.has(amp));
}

/**
 * Strict parse for admin writes: reject non-arrays and any invalid/duplicate
 * entries (do not silently drop junk). Empty array = no electricity.
 */
export function parseElectricityAmpsInput(
  value: unknown,
):
  | { ok: true; amps: ElectricityAmp[] }
  | { ok: false; reason: "missing" | "invalid" } {
  if (value == null) {
    return { ok: false, reason: "missing" };
  }
  if (!Array.isArray(value)) {
    return { ok: false, reason: "invalid" };
  }
  const parsed: ElectricityAmp[] = [];
  for (const entry of value) {
    const amp = parseElectricityAmp(entry);
    if (amp == null) {
      return { ok: false, reason: "invalid" };
    }
    parsed.push(amp);
  }
  const normalized = normalizeElectricityAmps(parsed);
  // Reject duplicates (e.g. [15, 15]).
  if (parsed.length !== normalized.length) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, amps: normalized };
}

/**
 * Guest filter options: none / 15 (15/20A) / 30 / 50.
 * Dedupes, drops junk, keeps stable order (none first).
 */
export function normalizeElectricityAmpFilters(
  values: readonly unknown[],
): ElectricityAmpFilterOption[] {
  let wantNone = false;
  const amps: unknown[] = [];
  for (const value of values) {
    if (value === ELECTRICITY_AMP_NONE || value === "0" || value === 0) {
      wantNone = true;
      continue;
    }
    amps.push(value);
  }
  const normalized = normalizeElectricityAmps(amps);
  return wantNone
    ? [ELECTRICITY_AMP_NONE, ...normalized]
    : normalized;
}

/**
 * Join localized outlet labels (already include the unit).
 * Default joiner is `" + "` for one pedestal's exact plugs
 * (e.g. "15/20 A + 30 A"). Use {@link ELECTRICITY_AMP_SUMMARY_JOINER} for
 * park-level unions so it does not read as one pedestal.
 * Empty → null.
 */
export function formatElectricityAmpsWithLabels(
  amps: readonly ElectricityAmp[] | null | undefined,
  labelFor: (amp: ElectricityAmp) => string,
  joiner: string = ELECTRICITY_AMP_OUTLET_JOINER,
): string | null {
  const normalized = normalizeElectricityAmps(amps ?? []);
  if (normalized.length === 0) return null;
  return normalized.map(labelFor).join(joiner);
}

/** Union of amp options across sites (campground-level summary). */
export function unionElectricityAmps(
  siteAmps: readonly (readonly ElectricityAmp[] | null | undefined)[],
): ElectricityAmp[] {
  const selected = new Set<ElectricityAmp>();
  for (const amps of siteAmps) {
    for (const amp of normalizeElectricityAmps(amps ?? [])) {
      selected.add(amp);
    }
  }
  return ELECTRICITY_AMP_VALUES.filter((amp) => selected.has(amp));
}

/** Drop the guest "None" token; keep ordered amp tiers. */
export function ampsWithoutNone(
  filters: readonly ElectricityAmpFilterOption[],
): ElectricityAmpFilterOption[] {
  return normalizeElectricityAmpFilters(filters).filter(
    (opt) => opt !== ELECTRICITY_AMP_NONE,
  );
}

/**
 * Map filter options to RPC `require_amps` (0 = none).
 * Empty filter → null (no electricity restriction).
 */
export function electricityAmpsToRpcArg(
  filters: readonly ElectricityAmpFilterOption[],
): number[] | null {
  const normalized = normalizeElectricityAmpFilters(filters);
  if (normalized.length === 0) return null;
  return normalized.map((opt) =>
    opt === ELECTRICITY_AMP_NONE ? ELECTRICITY_AMP_NONE_RPC : opt,
  );
}
