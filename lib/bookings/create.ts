/**
 * Guest create-booking helpers (D5).
 * Stay window uses half-open [check_in, check_out) like availability blocks.
 */

import {
  addUtcDays,
  isIsoDateString,
  nightsBetween,
} from "@/lib/site-availability-blocks";
import { BOOKING_MAX_NIGHTS } from "@/lib/bookings/limits";
import {
  siteStayTotalPrice,
  type SitePartyPriceContext,
} from "@/lib/site-effective-price";

export { BOOKING_MAX_NIGHTS } from "@/lib/bookings/limits";

export type CreateBookingStayInput = {
  /** First night (inclusive), YYYY-MM-DD. */
  checkIn: string;
  /** Last night (inclusive), YYYY-MM-DD — stored as exclusive check_out. */
  lastNight: string;
};

export type ParseCreateBookingStayOk = {
  ok: true;
  checkIn: string;
  checkOut: string;
  lastNight: string;
  nights: number;
};

export type ParseCreateBookingStayReason =
  | "invalid_check_in"
  | "invalid_last_night"
  | "range"
  | "too_long"
  | "in_past"
  | "below_min_stay";

export type ParseCreateBookingStayErr = {
  ok: false;
  reason: ParseCreateBookingStayReason;
};

export type ParseCreateBookingStayResult =
  | ParseCreateBookingStayOk
  | ParseCreateBookingStayErr;

/** next-intl keys under `campgrounds.BookSitePage` for parse failures. */
export const CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY = {
  invalid_check_in: "errors.invalidCheckIn",
  invalid_last_night: "errors.invalidLastNight",
  range: "errors.range",
  too_long: "errors.tooLong",
  in_past: "errors.inPast",
  below_min_stay: "errors.belowMinStay",
} as const satisfies Record<ParseCreateBookingStayReason, string>;

/** UTC calendar "today". */
export function bookingTodayUtcDate(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Earliest allowed check-in (UTC today − 1 day).
 * Matches create_booking until park-local TZ exists — covers Americas evening
 * arrivals when UTC has already rolled past midnight.
 */
export function bookingEarliestCheckInUtcDate(now = new Date()): string {
  return addUtcDays(bookingTodayUtcDate(now), -1);
}

/**
 * Validate guest stay from inclusive check-in / last night.
 * Stores half-open [checkIn, checkOut) with checkOut = lastNight + 1 day.
 */
export function parseCreateBookingStay(
  input: CreateBookingStayInput,
  options?: { minStayNights?: number; earliestCheckInUtc?: string },
): ParseCreateBookingStayResult {
  if (!isIsoDateString(input.checkIn)) {
    return { ok: false, reason: "invalid_check_in" };
  }
  if (!isIsoDateString(input.lastNight)) {
    return { ok: false, reason: "invalid_last_night" };
  }

  if (input.lastNight < input.checkIn) {
    return { ok: false, reason: "range" };
  }

  const earliest =
    options?.earliestCheckInUtc ?? bookingEarliestCheckInUtcDate();
  if (input.checkIn < earliest) {
    return { ok: false, reason: "in_past" };
  }

  const checkOut = addUtcDays(input.lastNight, 1);
  const nights = nightsBetween(input.checkIn, checkOut);

  if (nights < 1) {
    return { ok: false, reason: "range" };
  }
  if (nights > BOOKING_MAX_NIGHTS) {
    return { ok: false, reason: "too_long" };
  }

  const minStay = Math.max(1, options?.minStayNights ?? 1);
  if (nights < minStay) {
    return { ok: false, reason: "below_min_stay" };
  }

  return {
    ok: true,
    checkIn: input.checkIn,
    checkOut,
    lastNight: input.lastNight,
    nights,
  };
}

/** Estimate total from base × nights (display only when no rules/dates). */
export function estimateBookingTotal(
  pricePerNight: number,
  nights: number,
): number {
  if (
    !Number.isFinite(pricePerNight) ||
    !Number.isFinite(nights) ||
    pricePerNight < 0 ||
    nights < 1
  ) {
    return 0;
  }
  return Math.round(pricePerNight * nights * 100) / 100;
}

/**
 * Estimate stay total from dates + pricing_rules (display only — server owns
 * write via SQL `site_stay_total_price`).
 */
export function estimateStayTotal(
  pricePerNight: number,
  pricingRules: unknown,
  checkIn: string,
  checkOut: string,
  guests?: number | null,
  partyContext?: SitePartyPriceContext | null,
): number {
  if (!Number.isFinite(pricePerNight) || pricePerNight < 0) return 0;
  return siteStayTotalPrice(
    pricePerNight,
    pricingRules ?? {},
    checkIn,
    checkOut,
    guests,
    partyContext,
  );
}
