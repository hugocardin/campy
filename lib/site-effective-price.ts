/**
 * Date-aware site pricing from `sites.price_per_night_base` + `pricing_rules`.
 *
 * Recognized keys (opaque JSON; unknown keys ignored):
 * - `weekend`: `{ amount?: number }` absolute Fri/Sat nightly override, or
 *   `{ multiplier?: number }` applied after season.
 *   **Intentional:** `weekend.amount` replaces the (possibly season-adjusted)
 *   price for Fri/Sat — it is not a premium on top of season amounts. Prefer
 *   `weekend.multiplier` when composing with seasonal amounts.
 * - `season` / `seasons`: one object or array of
 *   `{ start: "MM-DD", end: "MM-DD", amount?: number, multiplier?: number }`.
 *   Ranges may wrap year-end (e.g. 11-01 → 02-28). `amount` wins over
 *   `multiplier` within a rule. First *usable* matching season wins (a match
 *   with no valid amount/multiplier is skipped). Prefer `seasons` when both
 *   keys exist; jsonb/`null` for `seasons` falls through to `season`.
 * - `end: "02-28"` also covers Feb 29 in leap years; `02-29` is accepted.
 *
 * Nightly results after rules must round to (0, {@link GUEST_MAX_PRICE_CAP}];
 * a rule that would violate that bound is ignored for that layer.
 *
 * `perPerson` / `per_person` / `per-person` are recognized but **ignored**
 * until guest-count search lands (#24 §2 / A23).
 *
 * Without a stay window, callers use base price only (search filter/sort/cards).
 * With half-open [checkIn, checkOut), effective nightly = stay total / nights
 * (UTC calendar dates, same as bookings). Stay windows longer than
 * {@link EFFECTIVE_PRICE_MAX_NIGHTS} return null / 0 (SQL helpers match).
 *
 * Keep SQL helpers in sync:
 * `site_price_for_night` / `site_stay_total_price` / `site_effective_nightly_price`.
 */

import { GUEST_MAX_PRICE_CAP } from "@/lib/campground-price";
import {
  addUtcDays,
  isIsoDateString,
  nightsBetween,
} from "@/lib/site-availability-blocks";

/** Keep in sync with `BOOKING_MAX_NIGHTS` / SQL `booking_max_nights()`. */
const EFFECTIVE_PRICE_MAX_NIGHTS = 90;

/** Fri + Sat nights (ISO weekday 5–6). */
const WEEKEND_ISO_DOWS = new Set([5, 6]);

const MM_DD_RE = /^(\d{2})-(\d{2})$/;

export type SiteSeasonPriceRule = {
  start: string;
  end: string;
  amount?: number;
  multiplier?: number;
};

export type SiteWeekendPriceRule = {
  amount?: number;
  multiplier?: number;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** Accept JSON numbers and numeric strings (admin free-form editor). */
function positiveFinite(value: unknown): number | undefined {
  let n: number;
  if (typeof value === "number") {
    n = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    n = Number(value.trim());
  } else {
    return undefined;
  }
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

function parseMmDd(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = MM_DD_RE.exec(value.trim());
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Leap-year probe so 02-29 is accepted.
  const probe = new Date(Date.UTC(2000, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return month * 100 + day;
}

function nightMmDd(isoDate: string): number {
  const [, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  return m * 100 + d;
}

/** ISO weekday Mon=1 … Sun=7 for a YYYY-MM-DD UTC calendar date. */
export function isoDowUtc(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // Sun=0
  return dow === 0 ? 7 : dow;
}

/**
 * Inclusive MM-DD range. `end: 02-28` also covers calendar Feb 29
 * (leap nights mid-winter / wrap seasons).
 */
function mmDdInRange(md: number, start: number, end: number): boolean {
  if (md === 229 && end === 228) {
    // end Feb 28 → include Feb 29
    if (start <= end) return start <= 229;
    return true; // wrap that includes late Feb
  }
  if (start <= end) return md >= start && md <= end;
  return md >= start || md <= end;
}

function parseWeekendRule(raw: unknown): SiteWeekendPriceRule | null {
  if (!isPlainObject(raw)) return null;
  const amount = positiveFinite(raw.amount);
  const multiplier = positiveFinite(raw.multiplier);
  if (amount == null && multiplier == null) return null;
  return {
    ...(amount != null ? { amount } : {}),
    ...(multiplier != null ? { multiplier } : {}),
  };
}

function parseSeasonRule(raw: unknown): SiteSeasonPriceRule | null {
  if (!isPlainObject(raw)) return null;
  const start = parseMmDd(raw.start);
  const end = parseMmDd(raw.end);
  if (start == null || end == null) return null;
  const amount = positiveFinite(raw.amount);
  const multiplier = positiveFinite(raw.multiplier);
  if (amount == null && multiplier == null) return null;
  const startStr = String(raw.start).trim();
  const endStr = String(raw.end).trim();
  return {
    start: startStr,
    end: endStr,
    ...(amount != null ? { amount } : {}),
    ...(multiplier != null ? { multiplier } : {}),
  };
}

function parseSeasonRules(rules: Record<string, unknown>): SiteSeasonPriceRule[] {
  // Prefer `seasons` when present and not null (matches SQL coalesce on jsonb null).
  const raw =
    rules.seasons !== undefined && rules.seasons !== null
      ? rules.seasons
      : rules.season;
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: SiteSeasonPriceRule[] = [];
  for (const item of list) {
    const parsed = parseSeasonRule(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

/**
 * Snap float noise then half-up to integer cents — matches Postgres
 * `round(numeric, 2)` better than bare `Math.round(x + EPSILON)`.
 */
function roundToCents(value: number): number {
  return Math.round(Number(value.toFixed(6)));
}

/**
 * Round like Postgres `round(numeric, 2)` half-up via integer cents.
 * `amount` is absolute; `multiplier` scales current cents.
 */
function applyAmountOrMultiplier(
  current: number,
  rule: { amount?: number; multiplier?: number },
): number | null {
  let nextCents: number;
  if (rule.amount != null) {
    nextCents = roundToCents(rule.amount * 100);
  } else if (rule.multiplier != null) {
    const currentCents = roundToCents(current * 100);
    // Match numeric: round(current * multiplier, 2)
    nextCents = roundToCents(currentCents * rule.multiplier);
  } else {
    return null;
  }
  const next = nextCents / 100;
  if (!(next > 0) || next > GUEST_MAX_PRICE_CAP) return null;
  return next;
}

/**
 * Nightly price for one UTC calendar night.
 * Malformed / unrecognized / out-of-bounds rules fall back toward base.
 */
export function sitePriceForNight(
  base: number,
  pricingRules: unknown,
  nightIso: string,
): number {
  if (!Number.isFinite(base) || base < 0) return 0;
  if (!isIsoDateString(nightIso)) {
    return roundToCents(base * 100) / 100;
  }

  let price = roundToCents(base * 100) / 100;
  if (!isPlainObject(pricingRules)) return price;

  // Fast path: empty object
  if (Object.keys(pricingRules).length === 0) return price;

  const seasons = parseSeasonRules(pricingRules);
  if (seasons.length > 0) {
    const md = nightMmDd(nightIso);
    for (const season of seasons) {
      const start = parseMmDd(season.start);
      const end = parseMmDd(season.end);
      if (start == null || end == null) continue;
      if (!mmDdInRange(md, start, end)) continue;
      const applied = applyAmountOrMultiplier(price, season);
      if (applied != null) {
        price = applied;
        break; // first usable matching season
      }
    }
  }

  const weekend = parseWeekendRule(pricingRules.weekend);
  if (weekend && WEEKEND_ISO_DOWS.has(isoDowUtc(nightIso))) {
    const applied = applyAmountOrMultiplier(price, weekend);
    if (applied != null) price = applied;
  }

  // per-person intentionally ignored until guest-count filter (#24 §2 / A23).
  return price;
}

/**
 * Sum of nightly prices for half-open [checkIn, checkOut).
 * Invalid / over-max window → 0.
 */
export function siteStayTotalPrice(
  base: number,
  pricingRules: unknown,
  checkIn: string,
  checkOut: string,
): number {
  if (!isIsoDateString(checkIn) || !isIsoDateString(checkOut)) return 0;
  const nights = nightsBetween(checkIn, checkOut);
  if (nights < 1 || nights > EFFECTIVE_PRICE_MAX_NIGHTS) return 0;

  let totalCents = 0;
  let cursor = checkIn;
  for (let i = 0; i < nights; i += 1) {
    totalCents += roundToCents(sitePriceForNight(base, pricingRules, cursor) * 100);
    cursor = addUtcDays(cursor, 1);
  }
  return totalCents / 100;
}

/**
 * Average nightly for the stay when dates are set; otherwise base.
 * Returns null when dates are partial/invalid/too long.
 */
export function siteEffectiveNightlyPrice(
  base: number,
  pricingRules: unknown,
  checkIn?: string | null,
  checkOut?: string | null,
): number | null {
  if (!Number.isFinite(base) || base < 0) return null;

  if (checkIn == null && checkOut == null) {
    return roundToCents(base * 100) / 100;
  }
  if (
    checkIn == null ||
    checkOut == null ||
    !isIsoDateString(checkIn) ||
    !isIsoDateString(checkOut)
  ) {
    return null;
  }
  const nights = nightsBetween(checkIn, checkOut);
  if (nights < 1 || nights > EFFECTIVE_PRICE_MAX_NIGHTS) return null;

  const total = siteStayTotalPrice(base, pricingRules, checkIn, checkOut);
  return roundToCents((total / nights) * 100) / 100;
}
