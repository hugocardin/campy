/**
 * Park-ops age-band form parsing (#162 slice 3).
 * UI ages are inclusive whole years; the RPC stores half-open `[age_min, age_max)`.
 * Empty array clears bands (legacy: every guest prices as an adult).
 */

import type { CampgroundAgeBand } from "@/lib/age-band-pricing";

export const AGE_BAND_CODE_MAX = 40;
export const AGE_BAND_COUNT_MAX = 18;
export const AGE_BAND_AGE_MIN = 0;
/** Inclusive child ages stop at 17 (`age_max` exclusive upper bound ≤ 18). */
export const AGE_BAND_AGE_TO_MAX = 17;
export const AGE_BAND_NIGHTLY_MAX = 999_999.99;

const CODE_RE = /^[a-z0-9][a-z0-9_-]*$/;

export type AgeBandParseReason =
  | "not_array"
  | "too_many"
  | "invalid_code"
  | "duplicate_code"
  | "invalid_age"
  | "must_start_at_zero"
  | "not_contiguous"
  | "invalid_amount"
  | "invalid_flag";

export type AgeBandWrite = {
  code: string;
  age_min: number;
  age_max: number;
  nightly_amount: number;
  counts_toward_capacity: boolean;
  counts_toward_included: boolean;
  sort_order: number;
};

export type AgeBandFormRow = {
  code: string;
  /** Inclusive start age, as entered in the form. */
  ageFrom: string;
  /** Inclusive end age, as entered in the form. */
  ageTo: string;
  nightlyAmount: string;
  countsTowardCapacity: boolean;
  countsTowardIncluded: boolean;
};

export type AgeBandParseResult =
  | { ok: true; bands: AgeBandWrite[] }
  | { ok: false; reason: AgeBandParseReason };

function parseIntegerToken(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return undefined;
    return value;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  if (!Number.isInteger(n)) return undefined;
  return n;
}

function parseNightlyAmount(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return undefined;
    const rounded = Math.round(value * 100) / 100;
    if (Math.abs(value - rounded) > 1e-9) return undefined;
    if (rounded > AGE_BAND_NIGHTLY_MAX) return undefined;
    return rounded;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  // Blank is invalid so a cleared price cannot silently become free.
  if (trimmed === "") return undefined;
  // Accept a French decimal comma (`8,50`) as well as a dot.
  if (!/^\d+([.,]\d{1,2})?$/.test(trimmed)) return undefined;
  const n = Number(trimmed.replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > AGE_BAND_NIGHTLY_MAX) return undefined;
  return Math.round(n * 100) / 100;
}

function parseBooleanFlag(value: unknown, fallback: boolean): boolean | undefined {
  if (value === undefined) return fallback;
  if (typeof value === "boolean") return value;
  return undefined;
}

/** Trimmed lowercase code, `""` when blank, or undefined when invalid. */
function readExplicitCode(value: unknown): string | undefined {
  if (value == null) return "";
  if (typeof value !== "string") return undefined;
  const code = value.trim().toLowerCase();
  if (code === "") return "";
  if (code.length > AGE_BAND_CODE_MAX || !CODE_RE.test(code)) {
    return undefined;
  }
  return code;
}

function nextUnusedBandCode(seen: Set<string>): string {
  let n = 1;
  while (seen.has(`band-${n}`)) n += 1;
  return `band-${n}`;
}

function readAgeBounds(row: Record<string, unknown>):
  | { ageMin: number; ageMax: number }
  | undefined {
  const inclusiveFrom = parseIntegerToken(row.ageFrom ?? row.age_from);
  const inclusiveTo = parseIntegerToken(row.ageTo ?? row.age_to);
  if (inclusiveFrom != null && inclusiveTo != null) {
    return { ageMin: inclusiveFrom, ageMax: inclusiveTo + 1 };
  }
  const ageMin = parseIntegerToken(row.age_min ?? row.ageMin);
  const ageMax = parseIntegerToken(row.age_max ?? row.ageMax);
  if (ageMin != null && ageMax != null) {
    return { ageMin, ageMax };
  }
  return undefined;
}

/**
 * Validate a park-ops band list for `set_campground_age_bands`.
 * Accepts inclusive form ages (`ageFrom`/`ageTo`) or RPC half-open bounds.
 */
export function parseAgeBandsForWrite(raw: unknown): AgeBandParseResult {
  if (!Array.isArray(raw)) {
    return { ok: false, reason: "not_array" };
  }
  if (raw.length > AGE_BAND_COUNT_MAX) {
    return { ok: false, reason: "too_many" };
  }
  if (raw.length === 0) {
    return { ok: true, bands: [] };
  }

  const parsed: AgeBandWrite[] = [];
  const seen = new Set<string>();
  const rows: Record<string, unknown>[] = [];
  const explicitCodes: string[] = [];

  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (item == null || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, reason: "invalid_age" };
    }
    const row = item as Record<string, unknown>;
    const explicit = readExplicitCode(row.code);
    if (explicit == null) {
      return { ok: false, reason: "invalid_code" };
    }
    if (explicit !== "") {
      if (seen.has(explicit)) {
        return { ok: false, reason: "duplicate_code" };
      }
      seen.add(explicit);
    }
    rows.push(row);
    explicitCodes.push(explicit);
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    let code = explicitCodes[i]!;
    if (code === "") {
      code = nextUnusedBandCode(seen);
      seen.add(code);
    }

    const bounds = readAgeBounds(row);
    if (
      bounds == null ||
      bounds.ageMin < AGE_BAND_AGE_MIN ||
      bounds.ageMax > AGE_BAND_AGE_TO_MAX + 1 ||
      bounds.ageMin >= bounds.ageMax
    ) {
      return { ok: false, reason: "invalid_age" };
    }

    const amount = parseNightlyAmount(
      row.nightlyAmount ?? row.nightly_amount,
    );
    if (amount == null) {
      return { ok: false, reason: "invalid_amount" };
    }

    const countsTowardCapacity = parseBooleanFlag(
      row.countsTowardCapacity ?? row.counts_toward_capacity,
      true,
    );
    const countsTowardIncluded = parseBooleanFlag(
      row.countsTowardIncluded ?? row.counts_toward_included,
      true,
    );
    if (countsTowardCapacity == null || countsTowardIncluded == null) {
      return { ok: false, reason: "invalid_flag" };
    }

    parsed.push({
      code,
      age_min: bounds.ageMin,
      age_max: bounds.ageMax,
      nightly_amount: amount,
      counts_toward_capacity: countsTowardCapacity,
      counts_toward_included: countsTowardIncluded,
      sort_order: i + 1,
    });
  }

  parsed.sort((a, b) => a.age_min - b.age_min || a.code.localeCompare(b.code));

  if (parsed[0]!.age_min !== 0) {
    return { ok: false, reason: "must_start_at_zero" };
  }
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i]!.age_min !== parsed[i - 1]!.age_max) {
      return { ok: false, reason: "not_contiguous" };
    }
  }

  return {
    ok: true,
    bands: parsed.map((band, index) => ({ ...band, sort_order: index + 1 })),
  };
}

export function ageBandWriteToDomain(band: AgeBandWrite): CampgroundAgeBand {
  return {
    code: band.code,
    ageMin: band.age_min,
    ageMax: band.age_max,
    nightlyAmount: band.nightly_amount,
    countsTowardCapacity: band.counts_toward_capacity,
    countsTowardIncluded: band.counts_toward_included,
  };
}

export function ageBandToFormRow(band: CampgroundAgeBand): AgeBandFormRow {
  return {
    code: band.code,
    ageFrom: String(band.ageMin),
    ageTo: String(band.ageMax - 1),
    nightlyAmount: Number.isInteger(band.nightlyAmount)
      ? String(band.nightlyAmount)
      : band.nightlyAmount.toFixed(2),
    countsTowardCapacity: band.countsTowardCapacity,
    countsTowardIncluded: band.countsTowardIncluded,
  };
}

export function emptyAgeBandFormRow(previous?: AgeBandFormRow): AgeBandFormRow {
  const previousTo = previous ? parseIntegerToken(previous.ageTo) : undefined;
  const nextFrom =
    previousTo != null && previousTo < AGE_BAND_AGE_TO_MAX
      ? previousTo + 1
      : previous
        ? AGE_BAND_AGE_TO_MAX
        : AGE_BAND_AGE_MIN;
  return {
    code: "",
    ageFrom: String(nextFrom),
    ageTo: String(Math.max(nextFrom, previous ? nextFrom : 5)),
    nightlyAmount: "0",
    countsTowardCapacity: true,
    countsTowardIncluded: true,
  };
}
