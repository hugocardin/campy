/**
 * Guest / party size for search + booking (#24 §2 / A23 + A25).
 *
 * URL key: `guests`. Optional on **search** — when omitted, per-person
 * `pricing_rules` are ignored and sites are not capacity-filtered. On **book**,
 * usable per-person rules require an explicit count (`guests_required`). When
 * set, nightly price adds `max(0, guests − included) × amount` after
 * weekend/season (or on base when undated), and matching sites must have
 * `max_guests >= guests` (A25). `create_booking` rejects over capacity and
 * out-of-range explicit counts (`invalid_guests`).
 *
 * **Book omit (MVP):** leaving guests empty still skips the capacity check
 * (same as search). Capacity is enforced only when a party size is provided.
 *
 * Bounds mirror SQL `public.guest_count_min()` / `guest_count_max()`.
 */

export const SEARCH_QUERY_GUESTS = "guests";
export const BOOK_QUERY_GUESTS = "guests";

/** Inclusive bounds for URL / RPC guest count — SQL `guest_count_min/max()`. */
export const GUEST_COUNT_MIN = 1;
export const GUEST_COUNT_MAX = 20;

/**
 * Default `sites.max_guests` for new sites / form create.
 * Keep in sync with SQL `DEFAULT 6` on `public.sites.max_guests`.
 */
export const SITE_MAX_GUESTS_DEFAULT = 6;

export function isGuestCount(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= GUEST_COUNT_MIN &&
    value <= GUEST_COUNT_MAX
  );
}

/**
 * Normalize untrusted input (number, digit string, unknown) to a guest count
 * or `undefined`. Single place for range rules.
 */
export function normalizeGuestCount(value: unknown): number | undefined {
  if (typeof value === "number") {
    return isGuestCount(value) ? value : undefined;
  }
  if (typeof value === "string") {
    return parseGuestCount(value);
  }
  return undefined;
}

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
  return isGuestCount(n) ? n : undefined;
}

/** Serialize guest count for URL; omit when unset / out of range. */
export function formatGuestCountParam(
  value: number | undefined | null,
): string | undefined {
  if (value == null) return undefined;
  if (!isGuestCount(value)) return undefined;
  return String(value);
}
