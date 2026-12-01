/**
 * Date-aware site pricing from `sites.price_per_night_base` + `pricing_rules`.
 *
 * Recognized keys (opaque JSON; unknown keys ignored):
 * - `weekend`: `{ amount?: number }` absolute Fri/Sat nightly override, or
 *   `{ multiplier?: number }` applied after season.
 * - `season` / `seasons`: one object or array of
 *   `{ start: "MM-DD", end: "MM-DD", amount?: number, multiplier?: number }`.
 *   Ranges may wrap year-end (e.g. 11-01 → 02-28). `amount` wins over
 *   `multiplier` within a rule. First matching season wins.
 *
 * `perPerson` / `per_person` / `per-person` are recognized but **ignored**
 * until guest-count search lands (#24 §2 follow-up).
 *
 * Without a stay window, callers use base price only (search filter/sort/cards).
 * With half-open [checkIn, checkOut), effective nightly = stay total / nights
 * (UTC calendar dates, same as bookings).
 *
 * Keep SQL helpers in sync:
 * `site_price_for_night` / `site_stay_total_price` / `site_effective_nightly_price`.
 */

import {
  addUtcDays,
  isIsoDateString,
  nightsBetween,
} from "@/lib/site-availability-blocks";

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

function positiveFinite(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return value;
}

function parseMmDd(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = MM_DD_RE.exec(value.trim());
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject impossible calendar days using a non-leap probe year.
  const probe = new Date(Date.UTC(2021, month - 1, day));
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

function mmDdInRange(md: number, start: number, end: number): boolean {
  if (start <= end) return md >= start && md <= end;
  // Year wrap: e.g. 1101–228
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
  // Prefer `seasons` when both keys exist (matches SQL site_price_for_night).
  const raw = rules.seasons ?? rules.season;
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: SiteSeasonPriceRule[] = [];
  for (const item of list) {
    const parsed = parseSeasonRule(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

function applyAmountOrMultiplier(
  current: number,
  rule: { amount?: number; multiplier?: number },
): number {
  if (rule.amount != null) return rule.amount;
  if (rule.multiplier != null) {
    return Math.round(current * rule.multiplier * 100) / 100;
  }
  return current;
}

/**
 * Nightly price for one UTC calendar night.
 * Malformed / unrecognized rules fall back toward base.
 */
export function sitePriceForNight(
  base: number,
  pricingRules: unknown,
  nightIso: string,
): number {
  if (!Number.isFinite(base) || base < 0) return 0;
  if (!isIsoDateString(nightIso)) return Math.round(base * 100) / 100;

  let price = Math.round(base * 100) / 100;
  if (!isPlainObject(pricingRules)) return price;

  const seasons = parseSeasonRules(pricingRules);
  if (seasons.length > 0) {
    const md = nightMmDd(nightIso);
    for (const season of seasons) {
      const start = parseMmDd(season.start);
      const end = parseMmDd(season.end);
      if (start == null || end == null) continue;
      if (mmDdInRange(md, start, end)) {
        price = applyAmountOrMultiplier(price, season);
        break;
      }
    }
  }

  const weekend = parseWeekendRule(pricingRules.weekend);
  if (weekend && WEEKEND_ISO_DOWS.has(isoDowUtc(nightIso))) {
    price = applyAmountOrMultiplier(price, weekend);
  }

  // per-person intentionally ignored until guest-count filter (#24 §2).
  return Math.round(price * 100) / 100;
}

/**
 * Sum of nightly prices for half-open [checkIn, checkOut).
 * Invalid window → 0.
 */
export function siteStayTotalPrice(
  base: number,
  pricingRules: unknown,
  checkIn: string,
  checkOut: string,
): number {
  if (!isIsoDateString(checkIn) || !isIsoDateString(checkOut)) return 0;
  const nights = nightsBetween(checkIn, checkOut);
  if (nights < 1) return 0;

  let total = 0;
  let cursor = checkIn;
  for (let i = 0; i < nights; i += 1) {
    total += sitePriceForNight(base, pricingRules, cursor);
    cursor = addUtcDays(cursor, 1);
  }
  return Math.round(total * 100) / 100;
}

/**
 * Average nightly for the stay when dates are set; otherwise base.
 * Returns null when dates are partial/invalid (caller should omit effective).
 */
export function siteEffectiveNightlyPrice(
  base: number,
  pricingRules: unknown,
  checkIn?: string | null,
  checkOut?: string | null,
): number | null {
  if (!Number.isFinite(base) || base < 0) return null;

  if (checkIn == null && checkOut == null) {
    return Math.round(base * 100) / 100;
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
  if (nights < 1) return null;

  const total = siteStayTotalPrice(base, pricingRules, checkIn, checkOut);
  return Math.round((total / nights) * 100) / 100;
}
