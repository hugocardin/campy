/**
 * Per-park child age-band pricing (#162).
 * Mirrors SQL `site_party_nightly_surcharge`, `stay_party_capacity_count`,
 * and `campground_age_bands_snapshot`. No bands → every guest prices and
 * counts as an adult. Ages are whole years at check-in (`0` = Under 1).
 */

import { GUEST_COUNT_MAX } from "@/lib/guest-count";
import {
  SEARCH_ADULTS_MIN,
  SEARCH_CHILDREN_MAX,
  isChildAge,
} from "@/lib/search-party";

export type CampgroundAgeBand = {
  code: string;
  /** Inclusive lower bound. */
  ageMin: number;
  /** Exclusive upper bound. */
  ageMax: number;
  nightlyAmount: number;
  countsTowardCapacity: boolean;
  countsTowardIncluded: boolean;
};

export type StayParty = {
  adults: number;
  childAges: number[];
};

export type PartyBandCharge = {
  code: string;
  ageMin: number;
  ageMax: number;
  count: number;
  /** Children in this band who pay `nightlyAmount` after included slots. */
  chargedCount: number;
  nightlyAmount: number;
  nightlyTotal: number;
};

export type PartyNightlyBreakdown = {
  /** Extra adults after included slots, including children above the highest band. */
  paidAdults: number;
  adultNightlyAmount: number;
  adultNightlyTotal: number;
  bands: PartyBandCharge[];
  nightlySurcharge: number;
};

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asInt(value: unknown): number | undefined {
  const n = asFiniteNumber(value);
  if (n == null || !Number.isInteger(n)) return undefined;
  return n;
}

/** Parse `campground_age_bands_snapshot` / booking `age_bands_snapshot`. */
export function parseAgeBandsSnapshot(raw: unknown): CampgroundAgeBand[] {
  if (!Array.isArray(raw)) return [];
  const bands: CampgroundAgeBand[] = [];
  for (const item of raw) {
    if (item == null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const row = item as Record<string, unknown>;
    const ageMin = asInt(row.age_min);
    const ageMax = asInt(row.age_max);
    const nightly = asFiniteNumber(row.nightly_amount);
    if (
      ageMin == null ||
      ageMax == null ||
      ageMin < 0 ||
      ageMax <= ageMin ||
      nightly == null ||
      nightly < 0
    ) {
      continue;
    }
    bands.push({
      code: typeof row.code === "string" ? row.code : "",
      ageMin,
      ageMax,
      nightlyAmount: Math.round(nightly * 100) / 100,
      countsTowardCapacity: row.counts_toward_capacity !== false,
      countsTowardIncluded: row.counts_toward_included !== false,
    });
  }
  return bands;
}

export function ageBandsHavePaidChild(
  bands: readonly CampgroundAgeBand[],
): boolean {
  return bands.some((band) => band.nightlyAmount > 0);
}

export function ageBandForChild(
  bands: readonly CampgroundAgeBand[],
  age: number,
): CampgroundAgeBand | undefined {
  return bands.find((band) => age >= band.ageMin && age < band.ageMax);
}

export function normalizeStayParty(
  adults: unknown,
  childAges: unknown,
): StayParty | null {
  const adultCount = asInt(adults);
  if (
    adultCount == null ||
    adultCount < SEARCH_ADULTS_MIN ||
    adultCount > GUEST_COUNT_MAX
  ) {
    return null;
  }
  // Null/omitted ages mean no children. Any other non-array is malformed.
  if (childAges != null && !Array.isArray(childAges)) return null;
  const ages = childAges == null ? [] : childAges;
  if (ages.length > SEARCH_CHILDREN_MAX) return null;
  const parsed: number[] = [];
  for (const age of ages) {
    const n = asInt(age);
    if (n == null || !isChildAge(n)) return null;
    parsed.push(n);
  }
  const total = adultCount + parsed.length;
  if (total < 1 || total > GUEST_COUNT_MAX) return null;
  return { adults: adultCount, childAges: parsed };
}

/**
 * Guests that count toward `sites.max_guests`.
 * No bands: whole party. With bands: adults plus children whose band counts.
 */
export function stayPartyCapacityCount(
  party: StayParty,
  bands: readonly CampgroundAgeBand[],
): number {
  if (bands.length === 0) {
    return party.adults + party.childAges.length;
  }
  let count = party.adults;
  for (const age of party.childAges) {
    const band = ageBandForChild(bands, age);
    if (band == null || band.countsTowardCapacity) {
      count += 1;
    }
  }
  return count;
}

/**
 * Per-person rule used with age bands. Unlike the legacy parser, a missing or
 * zero adult amount still keeps `included` slots (SQL parity). A zero,
 * non-positive, or non-finite alias does not hide a later usable alias.
 */
export function parseBandPerPersonRule(rules: unknown): {
  amount: number;
  included: number;
} {
  if (rules == null || typeof rules !== "object" || Array.isArray(rules)) {
    return { amount: 0, included: 0 };
  }
  const obj = rules as Record<string, unknown>;
  let fallbackIncluded: number | null = null;
  for (const key of ["perPerson", "per_person", "per-person"] as const) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const rule = raw as Record<string, unknown>;
    const amountRaw = asFiniteNumber(rule.amount);
    const includedRaw = asFiniteNumber(rule.included);
    let included = 0;
    if (
      includedRaw != null &&
      includedRaw >= 0 &&
      Number.isFinite(includedRaw)
    ) {
      included = Math.min(GUEST_COUNT_MAX, Math.floor(includedRaw));
    }
    if (amountRaw != null && amountRaw > 0) {
      return { amount: amountRaw, included };
    }
    if (fallbackIncluded == null) {
      fallbackIncluded = included;
    }
  }
  return { amount: 0, included: fallbackIncluded ?? 0 };
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Nightly party surcharge and per-band lines.
 * No bands: legacy per-person on the whole party (caller may use guests).
 */
export function partyNightlyBreakdown(
  pricingRules: unknown,
  party: StayParty,
  bands: readonly CampgroundAgeBand[],
): PartyNightlyBreakdown {
  if (bands.length === 0) {
    const guests = party.adults + party.childAges.length;
    const rule = parseBandPerPersonRule(pricingRules);
    // Legacy parser ignores non-positive amounts; match that when no bands.
    const legacyAmount =
      rule.amount > 0 ? rule.amount : 0;
    const included = legacyAmount > 0 ? rule.included : 0;
    const paidAdults = legacyAmount > 0 ? Math.max(0, guests - included) : 0;
    const adultNightlyTotal = roundMoney(paidAdults * legacyAmount);
    return {
      paidAdults,
      adultNightlyAmount: legacyAmount,
      adultNightlyTotal,
      bands: [],
      nightlySurcharge: adultNightlyTotal,
    };
  }

  const rule = parseBandPerPersonRule(pricingRules);
  let adults = party.adults;
  const includedEntries: { key: string; rate: number }[] = [];
  const bandCounts = new Map<
    string,
    { band: CampgroundAgeBand; count: number; chargedCount: number }
  >();
  let childFees = 0;

  for (const age of party.childAges) {
    const band = ageBandForChild(bands, age);
    if (band == null) {
      adults += 1;
      continue;
    }
    const key = `${band.code}:${band.ageMin}:${band.ageMax}`;
    const current = bandCounts.get(key) ?? {
      band,
      count: 0,
      chargedCount: 0,
    };
    current.count += 1;
    bandCounts.set(key, current);
    if (band.countsTowardIncluded) {
      includedEntries.push({ key, rate: band.nightlyAmount });
    } else {
      current.chargedCount += 1;
      childFees += band.nightlyAmount;
    }
  }

  // Highest rate fills leftover included slots first. Charge each remaining
  // child on its own band so equal rates cannot spill onto another band.
  includedEntries.sort((a, b) => b.rate - a.rate);
  let slots = Math.max(0, rule.included - adults);
  for (const entry of includedEntries) {
    if (slots > 0) {
      slots -= 1;
      continue;
    }
    const current = bandCounts.get(entry.key);
    if (current) current.chargedCount += 1;
    childFees += entry.rate;
  }

  const bandsOut: PartyBandCharge[] = [...bandCounts.values()]
    .sort((a, b) => a.band.ageMin - b.band.ageMin)
    .map(({ band, count, chargedCount }) => ({
      code: band.code,
      ageMin: band.ageMin,
      ageMax: band.ageMax,
      count,
      chargedCount,
      nightlyAmount: band.nightlyAmount,
      nightlyTotal: roundMoney(chargedCount * band.nightlyAmount),
    }));

  const paidAdults = Math.max(0, adults - rule.included);
  const adultNightlyTotal = roundMoney(paidAdults * rule.amount);
  const nightlySurcharge = roundMoney(adultNightlyTotal + childFees);
  return {
    paidAdults,
    adultNightlyAmount: rule.amount,
    adultNightlyTotal,
    bands: bandsOut,
    nightlySurcharge,
  };
}

export function partyNightlySurcharge(
  pricingRules: unknown,
  party: StayParty,
  bands: readonly CampgroundAgeBand[],
): number {
  return partyNightlyBreakdown(pricingRules, party, bands).nightlySurcharge;
}
