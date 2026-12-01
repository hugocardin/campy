/**
 * Guest book URL stay criteria (D6 / A23).
 * Survives auth round-trips when middleware / book-page redirect keep `?redirect=`
 * as pathname + search.
 */

import {
  BOOK_QUERY_GUESTS,
  formatGuestCountParam,
  parseGuestCount,
} from "@/lib/guest-count";
import { isIsoDateString } from "@/lib/site-availability-blocks";

export const BOOK_QUERY_CHECK_IN = "checkIn";
export const BOOK_QUERY_LAST_NIGHT = "lastNight";
export { BOOK_QUERY_GUESTS };

export type BookStayQuery = {
  /** First night (inclusive), YYYY-MM-DD. */
  checkIn?: string;
  /** Last night (inclusive), YYYY-MM-DD. */
  lastNight?: string;
  /** Party size (drives per-person pricing). */
  guests?: number;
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

/**
 * Keep only well-formed ISO stay nights + guest count from the book URL.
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
  const out: BookStayQuery = {};
  if (isIsoDateString(checkInRaw)) {
    out.checkIn = checkInRaw;
  }
  if (isIsoDateString(lastNightRaw)) {
    out.lastNight = lastNightRaw;
  }
  const guests = parseGuestCount(guestsRaw);
  if (guests != null) {
    out.guests = guests;
  }
  return out;
}

/** Build book stay search params (omit missing / non-ISO / invalid guests). */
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
  const guestsParam = formatGuestCountParam(query?.guests);
  if (guestsParam) {
    params.set(BOOK_QUERY_GUESTS, guestsParam);
  }
  return params;
}

export function bookStayQueryEquals(a: BookStayQuery, b: BookStayQuery): boolean {
  return (
    (a.checkIn ?? "") === (b.checkIn ?? "") &&
    (a.lastNight ?? "") === (b.lastNight ?? "") &&
    (a.guests ?? null) === (b.guests ?? null)
  );
}
