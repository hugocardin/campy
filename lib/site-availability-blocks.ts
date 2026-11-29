/**
 * Site availability blocks (D4) — half-open [starts_on, ends_on) nights,
 * same calendar semantics as bookings.check_in / check_out.
 */

export const SITE_AVAILABILITY_NOTE_MAX = 500;

/** Max nights in one block (admin sanity; ~3 years). */
export const SITE_AVAILABILITY_MAX_NIGHTS = 1096;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type SiteAvailabilityBlockInput = {
  startsOn: string;
  endsOn: string;
  note?: string | null;
};

export type ParseSiteAvailabilityBlockOk = {
  ok: true;
  startsOn: string;
  endsOn: string;
  note: string | null;
  nights: number;
};

export type ParseSiteAvailabilityBlockErr = {
  ok: false;
  reason:
    | "invalid_start"
    | "invalid_end"
    | "range"
    | "too_long"
    | "note_too_long"
    | "note_control";
};

export type ParseSiteAvailabilityBlockResult =
  | ParseSiteAvailabilityBlockOk
  | ParseSiteAvailabilityBlockErr;

/** True when `value` is a real calendar YYYY-MM-DD (rejects 2026-02-31). */
export function isIsoDateString(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) {
    return false;
  }
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/** Inclusive start → exclusive end night count (UTC calendar dates). */
export function nightsBetween(startsOn: string, endsOn: string): number {
  const [ys, ms, ds] = startsOn.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const [ye, me, de] = endsOn.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const start = Date.UTC(ys, ms - 1, ds);
  const end = Date.UTC(ye, me - 1, de);
  return Math.round((end - start) / 86_400_000);
}

export function normalizeAvailabilityNote(
  raw: string | null | undefined,
):
  | { ok: true; note: string | null }
  | { ok: false; reason: "note_too_long" | "note_control" } {
  if (raw == null) {
    return { ok: true, note: null };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, note: null };
  }
  if (trimmed.length > SITE_AVAILABILITY_NOTE_MAX) {
    return { ok: false, reason: "note_too_long" };
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, reason: "note_control" };
  }
  return { ok: true, note: trimmed };
}

/**
 * Validate + normalize a block write. Dates must be ISO calendar days;
 * `endsOn` exclusive and at least one night after `startsOn`.
 */
export function parseSiteAvailabilityBlockInput(
  input: SiteAvailabilityBlockInput,
): ParseSiteAvailabilityBlockResult {
  if (!isIsoDateString(input.startsOn)) {
    return { ok: false, reason: "invalid_start" };
  }
  if (!isIsoDateString(input.endsOn)) {
    return { ok: false, reason: "invalid_end" };
  }

  const nights = nightsBetween(input.startsOn, input.endsOn);
  if (nights < 1) {
    return { ok: false, reason: "range" };
  }
  if (nights > SITE_AVAILABILITY_MAX_NIGHTS) {
    return { ok: false, reason: "too_long" };
  }

  const noteResult = normalizeAvailabilityNote(input.note);
  if (!noteResult.ok) {
    return { ok: false, reason: noteResult.reason };
  }

  return {
    ok: true,
    startsOn: input.startsOn,
    endsOn: input.endsOn,
    note: noteResult.note,
    nights,
  };
}
