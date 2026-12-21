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
 * `perPerson` / `per_person` / `per-person`:
 * `{ amount: number, included?: number }` — after weekend/season (or on base
 * when stay dates are unset), add `max(0, guests − included) × amount`.
 * Key preference: `perPerson` → `per_person` → `per-person`. Missing/invalid
 * `included` defaults to **0** (every guest is an “extra”). Applied only when
 * `guests` is set; omitted guests → ignore per-person (A22 behavior).
 *
 * Without a stay window, callers use base (+ optional per-person) for search
 * filter/sort/cards. With half-open [checkIn, checkOut), effective nightly =
 * stay total / nights (UTC calendar dates, same as bookings). Stay windows
 * longer than {@link BOOKING_MAX_NIGHTS} return null / 0 (SQL helpers match).
 *
 * Keep SQL helpers in sync:
 * `site_price_for_night` / `site_stay_total_price` / `site_effective_nightly_price`.
 */

import {
  partyNightlySurcharge,
  type CampgroundAgeBand,
  type StayParty,
} from "@/lib/age-band-pricing";
import { BOOKING_MAX_NIGHTS } from "@/lib/bookings/limits";
import { GUEST_MAX_PRICE_CAP } from "@/lib/campground-price";
import {
  GUEST_COUNT_MAX,
  normalizeGuestCount,
} from "@/lib/guest-count";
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

export type SitePerPersonPriceRule = {
  /** Nightly surcharge per guest above {@link included}. */
  amount: number;
  /**
   * Guests covered by the base/season/weekend price before surcharge.
   * Defaults to 0 when missing/invalid (every guest is an extra).
   */
  included: number;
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
export function pricingRulePositiveFinite(value: unknown): number | undefined {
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

/** Parse `MM-DD` to month*100+day, or null when invalid. */
export function parsePricingRuleMmDd(value: unknown): number | null {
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
export function pricingRuleMmDdInRange(
  md: number,
  start: number,
  end: number,
): boolean {
  if (md === 229 && end === 228) {
    // end Feb 28 → include Feb 29
    if (start <= end) return start <= 229;
    return true; // wrap that includes late Feb
  }
  if (start <= end) return md >= start && md <= end;
  return md >= start || md <= end;
}

const mmDdInRange = pricingRuleMmDdInRange;

/**
 * Snap float noise then half-up to integer cents — matches Postgres
 * `round(numeric, 2)` better than bare `Math.round(x + EPSILON)`.
 */
function roundToCents(value: number): number {
  return Math.round(Number(value.toFixed(6)));
}

/**
 * Top-level keys the pricing engine recognizes. Admin save validates these;
 * other keys are ignored at charge time (optional admin warning).
 */
export const RECOGNIZED_PRICING_RULE_KEYS = [
  "weekend",
  "season",
  "seasons",
  "perPerson",
  "per_person",
  "per-person",
] as const;

export type RecognizedPricingRuleKey =
  (typeof RECOGNIZED_PRICING_RULE_KEYS)[number];

const RECOGNIZED_PRICING_RULE_KEY_SET = new Set<string>(
  RECOGNIZED_PRICING_RULE_KEYS,
);

export function isRecognizedPricingRuleKey(
  key: string,
): key is RecognizedPricingRuleKey {
  return RECOGNIZED_PRICING_RULE_KEY_SET.has(key);
}

/**
 * Whether an absolute nightly `amount` survives evaluation bounds:
 * rounds to (0, {@link GUEST_MAX_PRICE_CAP}] like {@link applyAmountOrMultiplier}.
 */
export function pricingRuleAmountInBounds(amount: number): boolean {
  if (!Number.isFinite(amount)) return false;
  const next = roundToCents(amount * 100) / 100;
  return next > 0 && next <= GUEST_MAX_PRICE_CAP;
}

/** Parse a `weekend` object; null when shape/values are unusable. */
export function parseWeekendRule(raw: unknown): SiteWeekendPriceRule | null {
  if (!isPlainObject(raw)) return null;
  const amount = pricingRulePositiveFinite(raw.amount);
  const multiplier = pricingRulePositiveFinite(raw.multiplier);
  if (amount == null && multiplier == null) return null;
  return {
    ...(amount != null ? { amount } : {}),
    ...(multiplier != null ? { multiplier } : {}),
  };
}

/**
 * Parse one per-person object (`{ amount, included? }`).
 * Returns null when `amount` is missing/invalid. Invalid `included` → 0.
 */
export function parsePerPersonRuleObject(
  raw: unknown,
): SitePerPersonPriceRule | null {
  if (!isPlainObject(raw)) return null;
  const amount = pricingRulePositiveFinite(raw.amount);
  if (amount == null) return null;
  // Missing/invalid included → 0. Clamp to [0, GUEST_COUNT_MAX] (SQL parity;
  // avoids huge included overflowing to 0 in Postgres integer cast).
  let included = 0;
  if (raw.included != null && raw.included !== "") {
    const includedRaw = pricingRulePositiveFinite(raw.included);
    if (includedRaw != null) {
      included = Math.min(GUEST_COUNT_MAX, Math.floor(includedRaw));
    }
  }
  return { amount, included };
}

/** Prefer camelCase, then snake, then kebab — first *usable* object wins. */
export function parsePerPersonRule(
  rules: Record<string, unknown>,
): SitePerPersonPriceRule | null {
  for (const key of ["perPerson", "per_person", "per-person"] as const) {
    if (!(key in rules)) continue;
    const parsed = parsePerPersonRuleObject(rules[key]);
    if (parsed) return parsed;
  }
  return null;
}

/** True when rules have a usable per-person amount (book may require guests). */
export function pricingRulesHavePerPerson(pricingRules: unknown): boolean {
  if (!isPlainObject(pricingRules)) return false;
  return parsePerPersonRule(pricingRules) != null;
}

/**
 * Add per-person surcharge on a nightly price already adjusted for
 * weekend/season (or base when undated). Over-cap results **clamp** to
 * {@link GUEST_MAX_PRICE_CAP} (do not undercharge by dropping the surcharge).
 */
export function applyPerPersonNightlySurcharge(
  price: number,
  pricingRules: unknown,
  guests?: number | null,
): number {
  const guestCount = normalizeGuestCount(guests ?? undefined);
  if (guestCount == null) return price;
  if (!Number.isFinite(price) || price < 0) return price;
  if (!isPlainObject(pricingRules)) return price;

  const rule = parsePerPersonRule(pricingRules);
  if (!rule) return price;

  const extra = Math.max(0, guestCount - rule.included);
  if (extra === 0) return price;

  const nextCents =
    roundToCents(price * 100) + roundToCents(extra * rule.amount * 100);
  let next = nextCents / 100;
  if (!(next > 0)) return price;
  if (next > GUEST_MAX_PRICE_CAP) next = GUEST_MAX_PRICE_CAP;
  return next;
}

/** Party + park bands for #162 nightly pricing. Empty bands = legacy guests. */
export type SitePartyPriceContext = {
  party: StayParty;
  ageBands: readonly CampgroundAgeBand[];
};

function partyContextGuestTotal(
  context: SitePartyPriceContext | null | undefined,
): number | undefined {
  if (context == null) return undefined;
  return context.party.adults + context.party.childAges.length;
}

/**
 * Add the party surcharge after weekend/season. With age bands, children pay
 * their band rate; without bands, every guest uses the legacy per-person rule.
 */
export function applyStayPartyNightlySurcharge(
  price: number,
  pricingRules: unknown,
  guests?: number | null,
  partyContext?: SitePartyPriceContext | null,
): number {
  if (
    partyContext != null &&
    partyContext.ageBands.length > 0
  ) {
    if (!Number.isFinite(price) || price < 0) return price;
    const surcharge = partyNightlySurcharge(
      pricingRules,
      partyContext.party,
      partyContext.ageBands,
    );
    if (!(surcharge > 0)) return price;
    const nextCents =
      roundToCents(price * 100) + roundToCents(surcharge * 100);
    let next = nextCents / 100;
    if (!(next > 0)) return price;
    if (next > GUEST_MAX_PRICE_CAP) next = GUEST_MAX_PRICE_CAP;
    return next;
  }
  const guestCount =
    guests ?? partyContextGuestTotal(partyContext) ?? null;
  return applyPerPersonNightlySurcharge(price, pricingRules, guestCount);
}

/** Parse one season object; null when dates/amount/multiplier are unusable. */
export function parseSeasonRule(raw: unknown): SiteSeasonPriceRule | null {
  if (!isPlainObject(raw)) return null;
  const start = parsePricingRuleMmDd(raw.start);
  const end = parsePricingRuleMmDd(raw.end);
  if (start == null || end == null) return null;
  const amount = pricingRulePositiveFinite(raw.amount);
  const multiplier = pricingRulePositiveFinite(raw.multiplier);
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
 * Optional `guests` applies per-person after weekend/season.
 */
export function sitePriceForNight(
  base: number,
  pricingRules: unknown,
  nightIso: string,
  guests?: number | null,
  partyContext?: SitePartyPriceContext | null,
): number {
  if (!Number.isFinite(base) || base < 0) return 0;
  if (!isIsoDateString(nightIso)) {
    return roundToCents(base * 100) / 100;
  }

  let price = roundToCents(base * 100) / 100;
  if (!isPlainObject(pricingRules)) {
    return applyStayPartyNightlySurcharge(
      price,
      pricingRules,
      guests,
      partyContext,
    );
  }

  // Fast path: empty object (still allow per-person no-op)
  if (Object.keys(pricingRules).length === 0) {
    return applyStayPartyNightlySurcharge(
      price,
      pricingRules,
      guests,
      partyContext,
    );
  }

  const seasons = parseSeasonRules(pricingRules);
  if (seasons.length > 0) {
    const md = nightMmDd(nightIso);
    for (const season of seasons) {
      const start = parsePricingRuleMmDd(season.start);
      const end = parsePricingRuleMmDd(season.end);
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

  return applyStayPartyNightlySurcharge(
    price,
    pricingRules,
    guests,
    partyContext,
  );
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
  guests?: number | null,
  partyContext?: SitePartyPriceContext | null,
): number {
  if (!isIsoDateString(checkIn) || !isIsoDateString(checkOut)) return 0;
  const nights = nightsBetween(checkIn, checkOut);
  if (nights < 1 || nights > BOOKING_MAX_NIGHTS) return 0;

  let totalCents = 0;
  let cursor = checkIn;
  for (let i = 0; i < nights; i += 1) {
    totalCents += roundToCents(
      sitePriceForNight(base, pricingRules, cursor, guests, partyContext) *
        100,
    );
    cursor = addUtcDays(cursor, 1);
  }
  return totalCents / 100;
}

/**
 * Average nightly for the stay when dates are set; otherwise base
 * (+ optional per-person when `guests` is set).
 * Returns null when dates are partial/invalid/too long.
 */
export function siteEffectiveNightlyPrice(
  base: number,
  pricingRules: unknown,
  checkIn?: string | null,
  checkOut?: string | null,
  guests?: number | null,
  partyContext?: SitePartyPriceContext | null,
): number | null {
  if (!Number.isFinite(base) || base < 0) return null;

  if (checkIn == null && checkOut == null) {
    const baseRounded = roundToCents(base * 100) / 100;
    // Undated: per-person on base only (no weekend/season without a night).
    return applyStayPartyNightlySurcharge(
      baseRounded,
      pricingRules,
      guests,
      partyContext,
    );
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
  if (nights < 1 || nights > BOOKING_MAX_NIGHTS) return null;

  const total = siteStayTotalPrice(
    base,
    pricingRules,
    checkIn,
    checkOut,
    guests,
    partyContext,
  );
  return roundToCents((total / nights) * 100) / 100;
}
