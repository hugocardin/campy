/**
 * Base-search party (issue #152 slice 2).
 * Adults min 1 (display default 2), children 0–8 with one age each
 * (`0` = Under 1 through `17`), pets 0+.
 *
 * URL: `adults`, `childAges` (comma-separated ages), `pets`.
 * `guests` stays the total people count (adults + children) so existing
 * capacity and per-person pricing keep working. Pets are not people.
 * `pets > 0` adds the pet-friendly amenity at query time.
 */

import {
  GUEST_COUNT_MAX,
  normalizeGuestCount,
  parseGuestCount,
} from "@/lib/guest-count";

export const SEARCH_QUERY_ADULTS = "adults";
export const SEARCH_QUERY_CHILD_AGES = "childAges";
export const SEARCH_QUERY_PETS = "pets";

export const SEARCH_ADULTS_MIN = 1;
export const SEARCH_ADULTS_DEFAULT = 2;
export const SEARCH_CHILDREN_MAX = 8;
export const SEARCH_CHILD_AGE_MIN = 0;
export const SEARCH_CHILD_AGE_MAX = 17;
export const SEARCH_CHILD_AGE_DEFAULT = 8;
export const SEARCH_PETS_MAX = 20;

export type SearchParty = {
  adults: number;
  childAges: number[];
  pets: number;
};

export const DEFAULT_SEARCH_PARTY: SearchParty = {
  adults: SEARCH_ADULTS_DEFAULT,
  childAges: [],
  pets: 0,
};

export function isChildAge(value: number): boolean {
  return (
    Number.isInteger(value) &&
    value >= SEARCH_CHILD_AGE_MIN &&
    value <= SEARCH_CHILD_AGE_MAX
  );
}

export function normalizeAdults(value: unknown): number | undefined {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : undefined;
  if (n == null || !Number.isInteger(n)) return undefined;
  if (n < SEARCH_ADULTS_MIN || n > GUEST_COUNT_MAX) return undefined;
  return n;
}

export function parseChildAges(
  value: string | undefined | null,
): number[] | undefined {
  if (value == null || value.trim() === "") return [];
  const parts = value.split(",").map((part) => part.trim());
  if (parts.length > SEARCH_CHILDREN_MAX) return undefined;
  const ages: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return undefined;
    const age = Number(part);
    if (!isChildAge(age)) return undefined;
    ages.push(age);
  }
  return ages;
}

export function formatChildAgesParam(
  ages: readonly number[] | undefined | null,
): string | undefined {
  if (ages == null || ages.length === 0) return undefined;
  if (ages.length > SEARCH_CHILDREN_MAX) return undefined;
  if (!ages.every(isChildAge)) return undefined;
  return ages.join(",");
}

export function normalizePets(value: unknown): number | undefined {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : undefined;
  if (n == null || !Number.isInteger(n)) return undefined;
  if (n < 0 || n > SEARCH_PETS_MAX) return undefined;
  return n;
}

export function partyPeopleCount(party: SearchParty): number {
  return party.adults + party.childAges.length;
}

/** Clamp a party so adults + children stay within the guest-count max. */
export function normalizeSearchParty(party: SearchParty): SearchParty {
  const adults = normalizeAdults(party.adults) ?? SEARCH_ADULTS_DEFAULT;
  const childAges = party.childAges.filter(isChildAge).slice(0, SEARCH_CHILDREN_MAX);
  const pets = normalizePets(party.pets) ?? 0;
  const room = Math.max(0, GUEST_COUNT_MAX - adults);
  return {
    adults,
    childAges: childAges.slice(0, room),
    pets,
  };
}

/**
 * Read party params. Returns null when none of the new keys are present,
 * so a legacy `guests` URL can still be interpreted on its own.
 */
export function parseSearchPartyParams(params: {
  adults?: string | null;
  childAges?: string | null;
  pets?: string | null;
}): SearchParty | null {
  const hasAdults = params.adults != null && params.adults.trim() !== "";
  const hasAges = params.childAges != null && params.childAges.trim() !== "";
  const hasPets = params.pets != null && params.pets.trim() !== "";
  if (!hasAdults && !hasAges && !hasPets) return null;

  const adults = hasAdults
    ? normalizeAdults(params.adults)
    : SEARCH_ADULTS_DEFAULT;
  const childAges = hasAges ? parseChildAges(params.childAges) : [];
  const pets = hasPets ? normalizePets(params.pets) : 0;
  if (adults == null || childAges == null || pets == null) return null;
  return normalizeSearchParty({ adults, childAges, pets });
}

/** Legacy `guests=N` displays as N adults, no children, no pets. */
export function partyFromLegacyGuests(
  guests: number | undefined,
): SearchParty {
  const count = normalizeGuestCount(guests);
  if (count == null) return { ...DEFAULT_SEARCH_PARTY, childAges: [] };
  return {
    adults: Math.max(SEARCH_ADULTS_MIN, Math.min(count, GUEST_COUNT_MAX)),
    childAges: [],
    pets: 0,
  };
}

export function partyFromSearchParams(params: {
  adults?: string | null;
  childAges?: string | null;
  pets?: string | null;
  guests?: string | null;
}): { party: SearchParty; explicit: boolean } {
  const parsed = parseSearchPartyParams(params);
  if (parsed) return { party: parsed, explicit: true };
  const guests = parseGuestCount(params.guests ?? undefined);
  if (guests != null) {
    return { party: partyFromLegacyGuests(guests), explicit: true };
  }
  return { party: { ...DEFAULT_SEARCH_PARTY, childAges: [] }, explicit: false };
}

export function partyNeedsPetFriendly(pets: number | undefined | null): boolean {
  return (pets ?? 0) > 0;
}
