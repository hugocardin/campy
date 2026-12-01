/**
 * Guest book URL stay criteria (D6).
 * Survives auth round-trips when middleware / book-page redirect keep `?redirect=`
 * as pathname + search.
 */

import { isIsoDateString } from "@/lib/site-availability-blocks";

export const BOOK_QUERY_CHECK_IN = "checkIn";
export const BOOK_QUERY_LAST_NIGHT = "lastNight";

export type BookStayQuery = {
  /** First night (inclusive), YYYY-MM-DD. */
  checkIn?: string;
  /** Last night (inclusive), YYYY-MM-DD. */
  lastNight?: string;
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
 * Keep only well-formed ISO stay nights from the book URL.
 * Unknown / malformed keys are dropped (do not bounce junk through auth).
 */
export function parseBookStayQuery(
  search:
    | URLSearchParams
    | Record<string, string | string[] | undefined>,
): BookStayQuery {
  const checkInRaw = readSearchValue(search, BOOK_QUERY_CHECK_IN);
  const lastNightRaw = readSearchValue(search, BOOK_QUERY_LAST_NIGHT);
  const out: BookStayQuery = {};
  if (isIsoDateString(checkInRaw)) {
    out.checkIn = checkInRaw;
  }
  if (isIsoDateString(lastNightRaw)) {
    out.lastNight = lastNightRaw;
  }
  return out;
}

/** Build book stay search params (omit missing / non-ISO). */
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
  return params;
}

export function bookStayQueryEquals(a: BookStayQuery, b: BookStayQuery): boolean {
  return (
    (a.checkIn ?? "") === (b.checkIn ?? "") &&
    (a.lastNight ?? "") === (b.lastNight ?? "")
  );
}

/**
 * Post-auth return target for middleware: pathname + search (not pathname only).
 * `search` should be `URL.search` (`""` or `"?…"`).
 */
export function authRedirectTarget(pathname: string, search: string): string {
  if (!search) return pathname;
  return search.startsWith("?")
    ? `${pathname}${search}`
    : `${pathname}?${search}`;
}
