/**
 * Guest book URL stay criteria (D6 / A23 / #162).
 * Survives auth round-trips when middleware / book-page redirect keep `?redirect=`
 * as pathname + search.
 *
 * Party: `adults` + `childAges` (whole years at check-in). Legacy `guests=N`
 * without child ages treats every guest as an adult.
 */

import {
  BOOK_QUERY_GUESTS,
  formatGuestCountParam,
  parseGuestCount,
} from "@/lib/guest-count";
import {
  SEARCH_QUERY_ADULTS,
  SEARCH_QUERY_CHILD_AGES,
  SEARCH_QUERY_PETS,
  formatChildAgesParam,
  normalizeAdults,
  normalizePets,
  partyFromSearchParams,
  partyPeopleCount,
} from "@/lib/search-party";
import { isIsoDateString } from "@/lib/site-availability-blocks";
import { isUuid } from "@/lib/is-uuid";
import { parseStayType } from "@/lib/stay-type";

export const BOOK_QUERY_CHECK_IN = "checkIn";
export const BOOK_QUERY_LAST_NIGHT = "lastNight";
export const BOOK_QUERY_ADULTS = SEARCH_QUERY_ADULTS;
export const BOOK_QUERY_CHILD_AGES = SEARCH_QUERY_CHILD_AGES;
export const BOOK_QUERY_PETS = SEARCH_QUERY_PETS;
export { BOOK_QUERY_GUESTS };

export type BookStayQuery = {
  /** First night (inclusive), YYYY-MM-DD. */
  checkIn?: string;
  /** Last night (inclusive), YYYY-MM-DD. */
  lastNight?: string;
  /** Party size (adults + children). Kept for legacy URLs and capacity copy. */
  guests?: number;
  /** Adults (18+). Set when the party is known. */
  adults?: number;
  /** Child ages at check-in. Empty when every guest is an adult. */
  childAges?: number[];
  /** Pets (#165). Separate from guests / child ages. Omitted when 0. */
  pets?: number;
  /** Seasonal self-book (#193). */
  stayType?: "seasonal";
  /** Season id for a seasonal self-book. */
  seasonId?: string;
};

function singleSearchValue(
  value: string | string[] | null | undefined,
): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

function readSearchValue(
  search:
    | URLSearchParams
    | Record<string, string | string[] | undefined>,
  key: string,
): string | undefined {
  if (search instanceof URLSearchParams) {
    return search.get(key) ?? undefined;
  }
  return singleSearchValue(search[key]);
}

function childAgesEqual(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((age, index) => age === right[index]);
}

/**
 * Keep only well-formed ISO stay nights + party from the book URL.
 * Unknown / malformed keys are dropped (do not bounce junk through auth).
 */
export function parseBookStayQuery(
  search:
    | URLSearchParams
    | Record<string, string | string[] | undefined>,
): BookStayQuery {
  const checkInRaw = readSearchValue(search, BOOK_QUERY_CHECK_IN);
  const lastNightRaw = readSearchValue(search, BOOK_QUERY_LAST_NIGHT);
  const guestsRaw = readSearchValue(search, BOOK_QUERY_GUESTS);
  const adultsRaw = readSearchValue(search, BOOK_QUERY_ADULTS);
  const childAgesRaw = readSearchValue(search, BOOK_QUERY_CHILD_AGES);
  const petsRaw = readSearchValue(search, BOOK_QUERY_PETS);
  const stayTypeRaw = readSearchValue(search, "stayType");
  const seasonIdRaw = readSearchValue(search, "seasonId");
  const out: BookStayQuery = {};
  if (parseStayType(stayTypeRaw) === "seasonal") {
    out.stayType = "seasonal";
  }
  if (seasonIdRaw && isUuid(seasonIdRaw)) {
    out.seasonId = seasonIdRaw;
  }
  if (isIsoDateString(checkInRaw)) {
    out.checkIn = checkInRaw;
  }
  if (isIsoDateString(lastNightRaw)) {
    out.lastNight = lastNightRaw;
  }
  const { party, explicit } = partyFromSearchParams({
    adults: adultsRaw,
    childAges: childAgesRaw,
    guests: guestsRaw,
  });
  if (explicit) {
    out.adults = party.adults;
    out.childAges = [...party.childAges];
    out.guests = partyPeopleCount(party);
  } else {
    const guests = parseGuestCount(guestsRaw);
    if (guests != null) {
      out.guests = guests;
    }
  }
  // Pets are independent of the people party. A pets-only URL must not invent adults.
  const pets = normalizePets(petsRaw);
  if (pets != null && pets > 0) {
    out.pets = pets;
  }
  return out;
}

/** Build book stay search params (omit missing / non-ISO / invalid party). */
export function buildBookStaySearchParams(
  query?: BookStayQuery | null,
): URLSearchParams {
  const params = new URLSearchParams();
  if (query?.checkIn && isIsoDateString(query.checkIn)) {
    params.set(BOOK_QUERY_CHECK_IN, query.checkIn);
  }
  if (query?.lastNight && isIsoDateString(query.lastNight)) {
    params.set(BOOK_QUERY_LAST_NIGHT, query.lastNight);
  }
  const adults = normalizeAdults(query?.adults);
  if (adults != null) {
    params.set(BOOK_QUERY_ADULTS, String(adults));
    const ages = formatChildAgesParam(query?.childAges);
    if (ages) params.set(BOOK_QUERY_CHILD_AGES, ages);
    const guestsParam = formatGuestCountParam(
      query?.guests ?? adults + (ages ? ages.split(",").length : 0),
    );
    if (guestsParam) params.set(BOOK_QUERY_GUESTS, guestsParam);
  } else {
    const guestsParam = formatGuestCountParam(query?.guests);
    if (guestsParam) {
      params.set(BOOK_QUERY_GUESTS, guestsParam);
    }
  }
  const pets = normalizePets(query?.pets);
  if (pets != null && pets > 0) {
    params.set(BOOK_QUERY_PETS, String(pets));
  }
  if (query?.stayType === "seasonal") {
    params.set("stayType", "seasonal");
  }
  if (query?.seasonId && isUuid(query.seasonId)) {
    params.set("seasonId", query.seasonId);
  }
  return params;
}

export function bookStayQueryEquals(a: BookStayQuery, b: BookStayQuery): boolean {
  return (
    (a.checkIn ?? "") === (b.checkIn ?? "") &&
    (a.lastNight ?? "") === (b.lastNight ?? "") &&
    (a.guests ?? null) === (b.guests ?? null) &&
    (a.adults ?? null) === (b.adults ?? null) &&
    childAgesEqual(a.childAges, b.childAges) &&
    (a.pets ?? 0) === (b.pets ?? 0) &&
    (a.stayType ?? "") === (b.stayType ?? "") &&
    (a.seasonId ?? "") === (b.seasonId ?? "")
  );
}

/** Party for pricing when the book/detail URL carries one. */
export function stayPartyFromBookQuery(
  query: BookStayQuery,
): { adults: number; childAges: number[] } | null {
  if (query.adults == null) return null;
  return {
    adults: query.adults,
    childAges: [...(query.childAges ?? [])],
  };
}
