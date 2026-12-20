/**
 * Park occupancy analytics stub (E3) — date-range helpers shared by the
 * park-ops readout and unit tests. Half-open [from, to) matches SQL RPCs.
 */

import { canadianIntlLocale } from "@/lib/format-locale";
import {
  resolveParkTimeZone,
  zonedCalendarNow,
} from "@/lib/park-timezone";
import {
  addUtcDays,
  isIsoDateString,
  nightsBetween,
} from "@/lib/site-availability-blocks";

/** Max nights in one occupancy query (keep in sync with SQL). */
export const OCCUPANCY_MAX_NIGHTS = 366;

export const OCCUPANCY_QUERY_FROM = "from";
export const OCCUPANCY_QUERY_LAST_NIGHT = "lastNight";

export type OccupancyRange = {
  /** Inclusive first night YYYY-MM-DD. */
  from: string;
  /** Inclusive last night YYYY-MM-DD. */
  lastNight: string;
  /** Exclusive end date for SQL (lastNight + 1 day). */
  toExclusive: string;
  nights: number;
};

export type ParseOccupancyRangeOk = { ok: true } & OccupancyRange;

export type ParseOccupancyRangeReason =
  | "invalid_from"
  | "invalid_last"
  | "range"
  | "too_long";

export type ParseOccupancyRangeErr = {
  ok: false;
  reason: ParseOccupancyRangeReason;
};

export type ParseOccupancyRangeResult =
  | ParseOccupancyRangeOk
  | ParseOccupancyRangeErr;

/** next-intl keys under `sites.occupancy.errors` for parse failures. */
export const OCCUPANCY_PARSE_REASON_MESSAGE_KEY = {
  invalid_from: "invalidFrom",
  invalid_last: "invalidLast",
  range: "range",
  too_long: "tooLong",
} as const satisfies Record<ParseOccupancyRangeReason, string>;

/**
 * Default window: calendar month of `now` via UTC getters (first → last night).
 * `now` must already be a zoned calendar date from `zonedCalendarNow` (E2
 * inject-`now` pattern) — no default, so callers cannot silently get UTC month.
 */
export function defaultOccupancyRange(now: Date): OccupancyRange {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const fromDt = new Date(Date.UTC(y, m, 1));
  const lastDt = new Date(Date.UTC(y, m + 1, 0));
  const from = formatUtcIsoDate(fromDt);
  const lastNight = formatUtcIsoDate(lastDt);
  const toExclusive = addUtcDays(lastNight, 1);
  return {
    from,
    lastNight,
    toExclusive,
    nights: nightsBetween(from, toExclusive),
  };
}

function formatUtcIsoDate(dt: Date): string {
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Parse inclusive first/last night into a half-open SQL window.
 */
export function parseOccupancyRange(input: {
  from: unknown;
  lastNight: unknown;
}): ParseOccupancyRangeResult {
  if (!isIsoDateString(input.from)) {
    return { ok: false, reason: "invalid_from" };
  }
  if (!isIsoDateString(input.lastNight)) {
    return { ok: false, reason: "invalid_last" };
  }
  const toExclusive = addUtcDays(input.lastNight, 1);
  const nights = nightsBetween(input.from, toExclusive);
  if (nights <= 0) {
    return { ok: false, reason: "range" };
  }
  if (nights > OCCUPANCY_MAX_NIGHTS) {
    return { ok: false, reason: "too_long" };
  }
  return {
    ok: true,
    from: input.from,
    lastNight: input.lastNight,
    toExclusive,
    nights,
  };
}

export type ResolveOccupancyRangeOptions = {
  /**
   * IANA zone for the default month (park column or operator fallback).
   * Always re-validated via `resolveParkTimeZone` (empty/invalid → fallback).
   * Callers that also need the zone for UI should resolve once and pass it here.
   */
  timeZone?: string | null;
  /** Override clock instant (tests). Zoned before default month. */
  now?: Date;
};

/**
 * Resolve query params: missing both → default month; partial/invalid → error
 * when either param is present; empty → default.
 */
export function resolveOccupancyRangeFromSearchParams(
  params: {
    from?: string | string[] | undefined;
    lastNight?: string | string[] | undefined;
  },
  options: ResolveOccupancyRangeOptions = {},
): ParseOccupancyRangeResult | { ok: true; defaulted: true } & OccupancyRange {
  const fromRaw = firstParam(params.from);
  const lastRaw = firstParam(params.lastNight);

  if (!fromRaw && !lastRaw) {
    const timeZone = resolveParkTimeZone(options.timeZone);
    const now = zonedCalendarNow(timeZone, options.now ?? new Date());
    return { ok: true, defaulted: true, ...defaultOccupancyRange(now) };
  }

  return parseOccupancyRange({
    from: fromRaw ?? "",
    lastNight: lastRaw ?? "",
  });
}

function firstParam(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Overlap nights of half-open [aStart, aEnd) with [bStart, bEnd). */
export function overlapNights(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): number {
  if (
    !isIsoDateString(aStart) ||
    !isIsoDateString(aEnd) ||
    !isIsoDateString(bStart) ||
    !isIsoDateString(bEnd)
  ) {
    return 0;
  }
  const start = aStart > bStart ? aStart : bStart;
  const end = aEnd < bEnd ? aEnd : bEnd;
  return Math.max(0, nightsBetween(start, end));
}

/** Format rate 0–1 as percent string with one decimal (e.g. 12.5%). */
export function formatOccupancyPercent(
  rate: number | null | undefined,
  locale: string,
): string {
  if (rate == null || !Number.isFinite(rate)) {
    return "—";
  }
  return new Intl.NumberFormat(canadianIntlLocale(locale), {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(rate);
}
