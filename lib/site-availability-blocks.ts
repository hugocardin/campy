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

/** Max sites in one bulk block write (E2 park calendar). */
export const SITE_AVAILABILITY_BULK_MAX_SITES = 200;

/**
 * Max block ids in one bulk delete (E2 park calendar).
 * Kept near the site cap so PostgREST `.in("id", …)` query strings stay under
 * typical ~16 KB gateway limits (~200 UUIDs ≈ 7.5 KB).
 */
export const SITE_AVAILABILITY_BULK_MAX_DELETE = 200;

/** Max conflicting site names shown in one bulk error line. */
export const SITE_AVAILABILITY_BULK_CONFLICT_NAMES_MAX = 10;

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

export type BulkUuidParseReason =
  | "empty"
  | "too_many"
  | "invalid_id"
  | "duplicate";

export type BulkUuidParseResult =
  | { ok: true; ids: string[] }
  | { ok: false; reason: BulkUuidParseReason };

/**
 * Deduplicate-preserving UUID list validate (E2 bulk site/block ids).
 */
export function parseBulkUuids(
  values: unknown,
  isUuid: (value: string) => boolean,
  max: number,
): BulkUuidParseResult {
  if (!Array.isArray(values)) {
    return { ok: false, reason: "empty" };
  }
  if (values.length === 0) {
    return { ok: false, reason: "empty" };
  }
  if (values.length > max) {
    return { ok: false, reason: "too_many" };
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string" || !isUuid(raw)) {
      return { ok: false, reason: "invalid_id" };
    }
    if (seen.has(raw)) {
      return { ok: false, reason: "duplicate" };
    }
    seen.add(raw);
    unique.push(raw);
  }

  return { ok: true, ids: unique };
}

export type BulkSiteIdsParseResult =
  | { ok: true; siteIds: string[] }
  | { ok: false; reason: BulkUuidParseReason };

/** Bulk site selection (E2). Caller still asserts each id is in the park. */
export function parseBulkSiteIds(
  siteIds: unknown,
  isUuid: (value: string) => boolean,
  max = SITE_AVAILABILITY_BULK_MAX_SITES,
): BulkSiteIdsParseResult {
  const parsed = parseBulkUuids(siteIds, isUuid, max);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, siteIds: parsed.ids };
}

export type BulkBlockIdsParseResult =
  | { ok: true; blockIds: string[] }
  | { ok: false; reason: BulkUuidParseReason };

export function parseBulkBlockIds(
  blockIds: unknown,
  isUuid: (value: string) => boolean,
  max = SITE_AVAILABILITY_BULK_MAX_DELETE,
): BulkBlockIdsParseResult {
  const parsed = parseBulkUuids(blockIds, isUuid, max);
  if (!parsed.ok) {
    return parsed;
  }
  return { ok: true, blockIds: parsed.ids };
}

/** Year-month of the availability list floor (blocks before this aren't loaded). */
export function availabilityListFloorUtcYearMonth(
  now = new Date(),
): { year: number; month: number } {
  const floor = availabilityListFloorUtcDate(now);
  const [y, m] = floor.split("-").map(Number) as [number, number];
  return { year: y, month: m };
}

/** True when (year, month) is strictly before the floor month. */
export function utcMonthBeforeFloor(
  year: number,
  month: number,
  now = new Date(),
): boolean {
  const floor = availabilityListFloorUtcYearMonth(now);
  return year * 12 + (month - 1) < floor.year * 12 + (floor.month - 1);
}

/** True when (year, month) is strictly before the month of an ISO floor date. */
export function utcMonthBeforeListFloor(
  year: number,
  month: number,
  listFloor: string,
): boolean {
  if (!isIsoDateString(listFloor)) {
    return false;
  }
  const [fy, fm] = listFloor.split("-").map(Number) as [number, number];
  return year * 12 + (month - 1) < fy * 12 + (fm - 1);
}

/** True when ISO night is in half-open [startsOn, endsOn). */
export function nightIsBlocked(
  night: string,
  startsOn: string,
  endsOn: string,
): boolean {
  return night >= startsOn && night < endsOn;
}

/**
 * UTC calendar days for a month (YYYY-MM-01 … last day).
 * `month` is 1–12.
 */
export function utcDaysInMonth(year: number, month: number): string[] {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return [];
  }
  const days: string[] = [];
  for (let day = 1; day <= 31; day += 1) {
    const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (!isIsoDateString(iso)) {
      break;
    }
    days.push(iso);
  }
  return days;
}

/** Shift a UTC year-month by `delta` months. */
export function shiftUtcMonth(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

/** UTC year/month for "today" (park TZ not modeled yet). */
export function utcYearMonth(now = new Date()): { year: number; month: number } {
  return {
    year: now.getUTCFullYear(),
    month: now.getUTCMonth() + 1,
  };
}
