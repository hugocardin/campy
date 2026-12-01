/**
 * Guest / party size for search + booking pricing (#24 §2 / A23).
 *
 * URL key: `guests`. Optional — when omitted, per-person `pricing_rules` are
 * ignored (same as A22). When set, nightly price adds
 * `max(0, guests − included) × amount` after weekend/season (or on base when
 * stay dates are unset). No site-capacity filter (no max_occupancy column yet).
 */

export const SEARCH_QUERY_GUESTS = "guests";
export const BOOK_QUERY_GUESTS = "guests";

/** Inclusive bounds for URL / RPC guest count. */
export const GUEST_COUNT_MIN = 1;
export const GUEST_COUNT_MAX = 20;

/**
 * Parse URL / form `guests` — integer in {@link GUEST_COUNT_MIN}…
 * {@link GUEST_COUNT_MAX}. Rejects floats, junk, 0, negatives.
 */
export function parseGuestCount(
  value: string | undefined | null,
): number | undefined {
  if (value == null) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  if (
    !Number.isInteger(n) ||
    n < GUEST_COUNT_MIN ||
    n > GUEST_COUNT_MAX
  ) {
    return undefined;
  }
  return n;
}

/** Serialize guest count for URL; omit when unset / out of range. */
export function formatGuestCountParam(
  value: number | undefined | null,
): string | undefined {
  if (value == null) return undefined;
  if (
    !Number.isInteger(value) ||
    value < GUEST_COUNT_MIN ||
    value > GUEST_COUNT_MAX
  ) {
    return undefined;
  }
  return String(value);
}
