/**
 * Guest “My bookings” list helpers (B5.1).
 * Grouping, party snapshot, and checkout-resume query — no I/O.
 */

import {
  parseBookingStatusName,
  type BookingStatusName,
} from "@/lib/booking-status";
import type { BookStayQuery } from "@/lib/bookings/book-query";
import type { BookingCancellationInfo } from "@/lib/bookings/cancel-confirmed";
import { isUuid } from "@/lib/is-uuid";
import { isChildAge } from "@/lib/search-party";
import {
  addUtcDays,
  inclusiveLastNight,
  isIsoDateString,
} from "@/lib/site-availability-blocks";

export const MY_BOOKING_LIST_GROUPS = ["upcoming", "hold", "history"] as const;
export type MyBookingListGroup = (typeof MY_BOOKING_LIST_GROUPS)[number];

/** Guest-facing status on a list row (pending + past TTL → expired). */
export const MY_BOOKING_DISPLAY_STATUSES = [
  "pending",
  "confirmed",
  "cancelled",
  "refunded",
  "expired",
  "past",
  "renewal_hold",
  "no_show",
] as const;
export type MyBookingDisplayStatus =
  (typeof MY_BOOKING_DISPLAY_STATUSES)[number];

export type MyBookingListItem = {
  id: string;
  siteId: string;
  campgroundId: string | null;
  campgroundName: string | null;
  /** True only when the park is on the public guest catalog (`v_campgrounds`). */
  campgroundPublic: boolean;
  siteName: string | null;
  currency: string | null;
  checkIn: string;
  checkOut: string;
  nights: number;
  totalPrice: number;
  status: BookingStatusName;
  holdExpiresAt: string | null;
  guestCount: number | null;
  adultCount: number | null;
  childAges: number[] | null;
  petCount: number | null;
  petFeeTotal: number | null;
  stayType: "nightly" | "seasonal";
  seasonId: string | null;
  createdAt: string | null;
  parkTimezone: string | null;
  cancellation: BookingCancellationInfo | null;
  paymentMode: "online" | "pay_at_park" | null;
  depositAmount: number | null;
  amountDueAtPark: number | null;
  paidAtParkAt: string | null;
  depositRefundDue: boolean;
};

export type GroupedMyBookings = Record<MyBookingListGroup, MyBookingListItem[]>;

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asIsoDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const day = value.slice(0, 10);
  return isIsoDateString(day) ? day : null;
}

function asNullableTimestamp(value: unknown): string | null | undefined {
  if (value == null) return null;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return value;
}

function unwrapEmbed<T>(value: T | T[] | null | undefined): T | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

function parseChildAgesSnapshot(value: unknown): number[] | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return null;
  const ages: number[] = [];
  for (const item of value) {
    const n = asFiniteNumber(item);
    if (n == null || !isChildAge(n)) return null;
    ages.push(n);
  }
  return ages;
}

function parsePetFeeTotal(snapshot: unknown): number | null {
  if (snapshot == null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return null;
  }
  const total = asFiniteNumber(
    (snapshot as Record<string, unknown>).pet_fee_total,
  );
  return total;
}

type SiteEmbed = {
  id?: unknown;
  name?: unknown;
  campground_id?: unknown;
};

type StatusEmbed = {
  name?: unknown;
};

/**
 * Normalize one PostgREST bookings row (guest columns + status/site embeds).
 * Returns undefined when required stay fields are missing.
 */
export function parseMyBookingListRow(raw: unknown): MyBookingListItem | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const row = raw as Record<string, unknown>;

  const id = typeof row.id === "string" && isUuid(row.id) ? row.id : null;
  const siteId =
    typeof row.site_id === "string" && isUuid(row.site_id) ? row.site_id : null;
  const checkIn = asIsoDate(row.check_in);
  const checkOut = asIsoDate(row.check_out);
  const nights = asFiniteNumber(row.nights);
  const totalPrice = asFiniteNumber(row.total_price);
  const holdExpiresAt = asNullableTimestamp(row.hold_expires_at);
  const createdAt = asNullableTimestamp(row.created_at);

  const statusEmbed = unwrapEmbed(
    row.booking_statuses as StatusEmbed | StatusEmbed[] | null,
  );
  const status = parseBookingStatusName(statusEmbed?.name);

  if (
    id == null ||
    siteId == null ||
    checkIn == null ||
    checkOut == null ||
    checkOut <= checkIn ||
    nights == null ||
    nights < 1 ||
    totalPrice == null ||
    status == null ||
    holdExpiresAt === undefined ||
    createdAt === undefined
  ) {
    return undefined;
  }

  const site = unwrapEmbed(row.sites as SiteEmbed | SiteEmbed[] | null);
  const campgroundId =
    typeof site?.campground_id === "string" && isUuid(site.campground_id)
      ? site.campground_id
      : null;
  const siteName =
    typeof site?.name === "string" && site.name.trim() !== ""
      ? site.name.trim()
      : null;

  const guestCountRaw = row.guest_count;
  const adultCountRaw = row.adult_count;
  const petCountRaw = row.pet_count;

  return {
    id,
    siteId,
    campgroundId,
    campgroundName: null,
    campgroundPublic: false,
    siteName,
    currency: null,
    checkIn,
    checkOut,
    nights,
    totalPrice,
    status,
    holdExpiresAt,
    guestCount:
      guestCountRaw == null ? null : asFiniteNumber(guestCountRaw),
    adultCount:
      adultCountRaw == null ? null : asFiniteNumber(adultCountRaw),
    childAges: parseChildAgesSnapshot(row.child_ages),
    petCount: petCountRaw == null ? null : asFiniteNumber(petCountRaw),
    petFeeTotal: parsePetFeeTotal(row.pet_fee_snapshot),
    stayType: row.stay_type === "seasonal" ? "seasonal" : "nightly",
    seasonId:
      typeof row.season_id === "string" && isUuid(row.season_id)
        ? row.season_id
        : null,
    createdAt,
    parkTimezone: null,
    cancellation: null,
    paymentMode:
      row.payment_mode === "pay_at_park" || row.payment_mode === "online"
        ? row.payment_mode
        : null,
    depositAmount: asFiniteNumber(row.deposit_amount),
    amountDueAtPark: asFiniteNumber(row.amount_due_at_park),
    paidAtParkAt:
      typeof row.paid_at_park_at === "string" ? row.paid_at_park_at : null,
    depositRefundDue: row.deposit_refund_due === true,
  };
}

export function isLivePendingHold(
  booking: Pick<MyBookingListItem, "status" | "holdExpiresAt">,
  nowMs: number,
): boolean {
  if (booking.status !== "pending") return false;
  if (!booking.holdExpiresAt) return false;
  const expiresMs = Date.parse(booking.holdExpiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  return expiresMs > nowMs;
}

/**
 * Inclusive UTC floor for “still upcoming” confirmed stays.
 * `todayUtc - 1` matches `bookingEarliestCheckInUtcDate` until park-local
 * timezones exist, so a checkout-day stay does not flip to Past when UTC
 * midnight rolls over during a Canada/Americas evening.
 */
export function myBookingsUpcomingFloorUtcDate(todayUtc: string): string {
  return addUtcDays(todayUtc, -1);
}

export function classifyMyBooking(
  booking: Pick<
    MyBookingListItem,
    "status" | "holdExpiresAt" | "checkOut"
  >,
  nowMs: number,
  todayUtc: string,
): MyBookingListGroup {
  if (isLivePendingHold(booking, nowMs) || booking.status === "renewal_hold") {
    return "hold";
  }
  if (
    booking.status === "confirmed" &&
    booking.checkOut >= myBookingsUpcomingFloorUtcDate(todayUtc)
  ) {
    return "upcoming";
  }
  return "history";
}

export function displayStatusForMyBooking(
  booking: Pick<
    MyBookingListItem,
    "status" | "holdExpiresAt" | "checkOut"
  >,
  nowMs: number,
  todayUtc: string,
): MyBookingDisplayStatus {
  if (booking.status === "pending") {
    return isLivePendingHold(booking, nowMs) ? "pending" : "expired";
  }
  if (
    booking.status === "confirmed" &&
    booking.checkOut < myBookingsUpcomingFloorUtcDate(todayUtc)
  ) {
    return "past";
  }
  return booking.status;
}

function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare timestamptz values by epoch ms. Missing/invalid sorts last when ascending. */
function compareTimestamp(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  const aOk = Number.isFinite(aMs);
  const bOk = Number.isFinite(bMs);
  if (!aOk && !bOk) return 0;
  if (!aOk) return 1;
  if (!bOk) return -1;
  return aMs - bMs;
}

export function groupMyBookings(
  bookings: readonly MyBookingListItem[],
  nowMs: number,
  todayUtc: string,
): GroupedMyBookings {
  const grouped: GroupedMyBookings = {
    upcoming: [],
    hold: [],
    history: [],
  };

  for (const booking of bookings) {
    grouped[classifyMyBooking(booking, nowMs, todayUtc)].push(booking);
  }

  grouped.upcoming.sort((a, b) => compareIso(a.checkIn, b.checkIn));
  grouped.hold.sort((a, b) => {
    const byExpiry = compareTimestamp(a.holdExpiresAt, b.holdExpiresAt);
    return byExpiry !== 0 ? byExpiry : compareIso(a.checkIn, b.checkIn);
  });
  grouped.history.sort((a, b) => {
    const byCheckIn = compareIso(b.checkIn, a.checkIn);
    if (byCheckIn !== 0) return byCheckIn;
    return compareTimestamp(b.createdAt, a.createdAt);
  });

  return grouped;
}

/** Stay query so a live hold can resume checkout with the snapshot party. */
export function bookStayQueryFromMyBooking(
  booking: Pick<
    MyBookingListItem,
    | "checkIn"
    | "checkOut"
    | "guestCount"
    | "adultCount"
    | "childAges"
    | "petCount"
    | "stayType"
    | "seasonId"
  >,
): BookStayQuery {
  const lastNight = inclusiveLastNight(booking.checkOut);
  const query: BookStayQuery = {
    checkIn: booking.checkIn,
    lastNight,
  };
  if (booking.stayType === "seasonal") {
    query.stayType = "seasonal";
    if (booking.seasonId) query.seasonId = booking.seasonId;
  }
  const people = partyPeopleCount(booking);
  if (people != null && people > 0) {
    query.guests = people;
  }
  if (booking.adultCount != null && booking.adultCount > 0) {
    query.adults = booking.adultCount;
    if (booking.childAges && booking.childAges.length > 0) {
      query.childAges = booking.childAges;
    }
  }
  if (booking.petCount != null && booking.petCount > 0) {
    query.pets = booking.petCount;
  }
  return query;
}

export function partyPeopleCount(
  booking: Pick<
    MyBookingListItem,
    "guestCount" | "adultCount" | "childAges"
  >,
): number | null {
  if (booking.adultCount != null) {
    return booking.adultCount + (booking.childAges?.length ?? 0);
  }
  return booking.guestCount;
}
