/**
 * Park IANA timezones for calendar "today" (occupancy default month, park
 * bookings, and the same inject-as-`now` pattern as E2 UTC helpers).
 *
 * Callers pass `campgrounds.timezone` when the column is present. Empty or
 * invalid values fall back to the operator zone.
 */

import { canadianIntlLocale } from "@/lib/format-locale";

/**
 * Operator fallback when a park timezone is missing or invalid.
 * Matches the `campgrounds.timezone` column default (`America/Toronto`).
 */
export const OPERATOR_FALLBACK_TIME_ZONE = "America/Toronto";

/**
 * Curated IANA zones for CA / US / MX park settings. The stored value is the
 * IANA id; labels stay the same in en and fr.
 */
export const PARK_TIME_ZONES = [
  "America/St_Johns",
  "America/Halifax",
  "America/Toronto",
  "America/Winnipeg",
  "America/Regina",
  "America/Edmonton",
  "America/Vancouver",
  "America/Whitehorse",
  "America/Yellowknife",
  "America/Iqaluit",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Mexico_City",
  "America/Cancun",
  "America/Merida",
  "America/Monterrey",
  "America/Mazatlan",
  "America/Chihuahua",
  "America/Hermosillo",
  "America/Tijuana",
  "UTC",
] as const;

export type ParkTimeZoneId = (typeof PARK_TIME_ZONES)[number];

export function isValidIanaTimeZone(timeZone: string): boolean {
  try {
    // Throws RangeError for unknown IANA ids.
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** Strict write parser. Blank or unknown zones are rejected. */
export function parseParkTimeZoneWrite(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || !isValidIanaTimeZone(trimmed)) return undefined;
  return trimmed;
}

/**
 * Resolve a create/update timezone. Create may omit the field and store the
 * operator default. Update must reject a missing value so a partial payload
 * cannot wipe a configured zone.
 */
export function resolveParkTimeZoneWrite(
  value: unknown,
  options: { defaultIfMissing: boolean },
): string | undefined {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return options.defaultIfMissing ? OPERATOR_FALLBACK_TIME_ZONE : undefined;
  }
  return parseParkTimeZoneWrite(value);
}

export function parkTimeZoneOptions(current?: string | null): string[] {
  const zones: string[] = [...PARK_TIME_ZONES];
  const trimmed = current?.trim();
  if (trimmed && isValidIanaTimeZone(trimmed) && !zones.includes(trimmed)) {
    zones.unshift(trimmed);
  }
  return zones;
}

export type ResolveParkTimeZoneOptions = {
  /** Defaults to `console.warn`. */
  warn?: (...args: unknown[]) => void;
};

/**
 * Prefer a park IANA timezone when set and valid; otherwise operator fallback.
 * Empty/null → silent fallback. Non-empty invalid → warn, then fallback.
 */
export function resolveParkTimeZone(
  parkTimeZone?: string | null,
  options: ResolveParkTimeZoneOptions = {},
): string {
  const trimmed = parkTimeZone?.trim();
  if (!trimmed) {
    return OPERATOR_FALLBACK_TIME_ZONE;
  }
  if (isValidIanaTimeZone(trimmed)) {
    return trimmed;
  }
  const warn = options.warn ?? console.warn;
  warn(
    "[park-timezone] invalid park IANA timezone; using operator fallback",
    trimmed,
    OPERATOR_FALLBACK_TIME_ZONE,
  );
  return OPERATOR_FALLBACK_TIME_ZONE;
}

/**
 * Calendar Y-M-D in `timeZone` for `instant`, returned as a UTC-midnight
 * `Date` so existing helpers can read it via `getUTCFullYear` / `getUTCMonth`
 * / `getUTCDate` (E2 calendar inject-`now` pattern).
 *
 * Not a real instant — only the UTC Y/M/D components are meaningful. Do not
 * format it in a local TZ or compare it to wall-clock `Date`s.
 */
export function zonedCalendarNow(
  timeZone: string,
  instant = new Date(),
): Date {
  const parts = new Intl.DateTimeFormat(canadianIntlLocale("en"), {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);

  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day)
  ) {
    throw new Error(
      `zonedCalendarNow: Intl.DateTimeFormat failed for timeZone=${timeZone}`,
    );
  }

  return new Date(Date.UTC(year, month - 1, day));
}
