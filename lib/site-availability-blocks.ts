/**
 * Site availability blocks (D4) — half-open [starts_on, ends_on) nights,
 * same calendar semantics as bookings.check_in / check_out.
 *
 * Admin UI collects inclusive first/last night; we convert last→exclusive
 * ends_on (+1 day) before write.
 */

export const SITE_AVAILABILITY_NOTE_MAX = 500;

/** Max nights in one block (~3 years). Keep in sync with DB CHECK. */
export const SITE_AVAILABILITY_MAX_NIGHTS = 1096;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Control chars matching Postgres `[[:cntrl:]]` in UTF-8 (C0 + DEL + C1). */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/;

export type SiteAvailabilityBlockInput = {
  /** First blocked night (inclusive), YYYY-MM-DD. */
  firstNight: string;
  /** Last blocked night (inclusive), YYYY-MM-DD. */
  lastNight: string;
  note?: string | null;
};

export type ParseSiteAvailabilityBlockOk = {
  ok: true;
  startsOn: string;
  endsOn: string;
  note: string | null;
  nights: number;
  firstNight: string;
  lastNight: string;
};

export type ParseSiteAvailabilityBlockReason =
  | "invalid_start"
  | "invalid_end"
  | "range"
  | "too_long"
  | "note_too_long"
  | "note_control";

export type ParseSiteAvailabilityBlockErr = {
  ok: false;
  reason: ParseSiteAvailabilityBlockReason;
};

export type ParseSiteAvailabilityBlockResult =
  | ParseSiteAvailabilityBlockOk
  | ParseSiteAvailabilityBlockErr;

/** next-intl message keys under `sites.availability` for parse failures. */
export const AVAILABILITY_PARSE_REASON_MESSAGE_KEY = {
  invalid_start: "errors.invalidStart",
  invalid_end: "errors.invalidEnd",
  range: "errors.range",
  too_long: "errors.tooLong",
  note_too_long: "errors.noteTooLong",
  note_control: "errors.noteControl",
} as const satisfies Record<ParseSiteAvailabilityBlockReason, string>;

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

/** Add (or subtract) whole UTC calendar days to an ISO date string. */
export function addUtcDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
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
  if (CONTROL_CHARS_RE.test(trimmed)) {
    return { ok: false, reason: "note_control" };
  }
  return { ok: true, note: trimmed };
}

/**
 * Validate + normalize a block write from inclusive first/last night.
 * Stores half-open [startsOn, endsOn) with endsOn = lastNight + 1 day.
 */
export function parseSiteAvailabilityBlockInput(
  input: SiteAvailabilityBlockInput,
): ParseSiteAvailabilityBlockResult {
  if (!isIsoDateString(input.firstNight)) {
    return { ok: false, reason: "invalid_start" };
  }
  if (!isIsoDateString(input.lastNight)) {
    return { ok: false, reason: "invalid_end" };
  }

  if (input.lastNight < input.firstNight) {
    return { ok: false, reason: "range" };
  }

  const startsOn = input.firstNight;
  const endsOn = addUtcDays(input.lastNight, 1);
  const nights = nightsBetween(startsOn, endsOn);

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
    startsOn,
    endsOn,
    note: noteResult.note,
    nights,
    firstNight: input.firstNight,
    lastNight: input.lastNight,
  };
}

/** Inclusive last night from stored exclusive ends_on. */
export function inclusiveLastNight(endsOn: string): string {
  return addUtcDays(endsOn, -1);
}

/**
 * UTC calendar "today" minus one day — default list lower bound so a
 * locally-still-active block near midnight is not hidden (no park TZ yet).
 */
export function availabilityListFloorUtcDate(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  return addUtcDays(
    `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
    -1,
  );
}
