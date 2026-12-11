/**
 * Park / operator IANA timezones for calendar "today" (occupancy default
 * month, and the same inject-as-`now` pattern as E2 UTC helpers).
 *
 * Parks have no `timezone` column yet — callers pass park TZ when present;
 * otherwise we fall back to the operator zone.
 */

/** Operator fallback while campgrounds lack a timezone column. */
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

/**
 * Prefer a park IANA timezone when set and valid; otherwise operator fallback.
 */
export function resolveParkTimeZone(
  parkTimeZone?: string | null,
): string {
  const trimmed = parkTimeZone?.trim();
  if (trimmed && isValidIanaTimeZone(trimmed)) {
    return trimmed;
  }
  return OPERATOR_FALLBACK_TIME_ZONE;
}

/**
 * Calendar Y-M-D in `timeZone` for `instant`, returned as a UTC-midnight
 * `Date` so existing helpers can read it via `getUTCFullYear` / `getUTCMonth`
 * / `getUTCDate` (E2 calendar inject-`now` pattern).
 */
export function zonedCalendarNow(
  timeZone: string,
  instant = new Date(),
): Date {
  const parts = new Intl.DateTimeFormat("en-CA", {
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
    // Defensive: fall back to UTC calendar day of the instant.
    return new Date(
      Date.UTC(
        instant.getUTCFullYear(),
        instant.getUTCMonth(),
        instant.getUTCDate(),
      ),
    );
  }

  return new Date(Date.UTC(year, month - 1, day));
}
