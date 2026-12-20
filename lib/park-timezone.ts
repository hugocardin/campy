/**
 * Park / operator IANA timezones for calendar "today" (occupancy default
 * month, and the same inject-as-`now` pattern as E2 UTC helpers).
 *
 * Parks have no `timezone` column yet — callers pass park TZ when present;
 * otherwise we fall back to the operator zone.
 */

import { canadianIntlLocale } from "@/lib/format-locale";

/**
 * Operator fallback while campgrounds lack a timezone column.
 * Intentional Eastern-Canada operator zone (not Hugo's wall clock).
 * TODO(#143): replace with per-park `campgrounds.timezone` (+ DB check).
 */

export const OPERATOR_FALLBACK_TIME_ZONE = "America/Toronto";

export function isValidIanaTimeZone(timeZone: string): boolean {
  try {
    // Throws RangeError for unknown IANA ids.
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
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
