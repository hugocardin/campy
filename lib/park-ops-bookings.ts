/**
 * Park-ops bookings list helpers (#196 slice 1).
 * Grouping, arrival windows, party snapshot, and amount breakdown — no I/O.
 */

import {
  parseAgeBandsSnapshot,
  partyNightlyBreakdown,
} from "@/lib/age-band-pricing";
import {
  parseBookingStatusName,
  type BookingStatusName,
} from "@/lib/booking-status";
import type { BookingCancellationInfo } from "@/lib/bookings/cancel-confirmed";
import { isLivePendingHold } from "@/lib/bookings/my-bookings-list";
import { isUuid } from "@/lib/is-uuid";
import { parsePetFeeSnapshot } from "@/lib/pet-fees";
import { zonedCalendarNow } from "@/lib/park-timezone";
import { isChildAge } from "@/lib/search-party";
import {
  addUtcDays,
  isIsoDateString,
} from "@/lib/site-availability-blocks";

export const PARK_OPS_BOOKING_SECTIONS = [
  "upcoming",
  "staying",
  "hold",
  "past",
  "cancelled",
] as const;
export type ParkOpsBookingSection = (typeof PARK_OPS_BOOKING_SECTIONS)[number];

export const PARK_OPS_ARRIVAL_FILTERS = ["today", "week"] as const;
export type ParkOpsArrivalFilter = (typeof PARK_OPS_ARRIVAL_FILTERS)[number];

export const PARK_OPS_BOOKING_QUERY_SECTION = "section";
export const PARK_OPS_BOOKING_QUERY_ARRIVALS = "arrivals";

export const PARK_OPS_BOOKING_DISPLAY_STATUSES = [
  "pending",
  "confirmed",
  "cancelled",
  "refunded",
  "expired",
  "past",
  "staying",
  "renewal_hold",
  "no_show",
] as const;
export type ParkOpsBookingDisplayStatus =
  (typeof PARK_OPS_BOOKING_DISPLAY_STATUSES)[number];

export type ParkOpsBookingListItem = {
  id: string;
  userId: string;
  siteId: string;
  siteName: string | null;
  checkIn: string;
  checkOut: string;
  nights: number;
  totalPrice: number;
  status: BookingStatusName;
  stayType: "nightly" | "seasonal";
  holdExpiresAt: string | null;
  guestCount: number | null;
  adultCount: number | null;
  childAges: number[] | null;
  petCount: number | null;
  petFeeTotal: number | null;
  childFeeTotal: number | null;
  createdAt: string | null;
  guestFullName: string | null;
  guestEmail: string | null;
  guestDeleted: boolean;
  cancellation: BookingCancellationInfo | null;
  paymentMode: "online" | "pay_at_park" | null;
  depositAmount: number | null;
  amountDueAtPark: number | null;
  paidAtParkAt: string | null;
  depositRefundDue: boolean;
};

export type GroupedParkOpsBookings = Record<
  ParkOpsBookingSection,
  ParkOpsBookingListItem[]
>;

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

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Stay child-age fees from frozen snapshots. Null when party snapshots are missing. */
export function childFeeTotalFromSnapshots(input: {
  nights: number;
  adultCount: number | null;
  childAges: number[] | null;
  ageBandsSnapshot: unknown;
  pricingRulesSnapshot: unknown;
}): number | null {
  if (input.adultCount == null || input.childAges == null) return null;
  if (!Number.isFinite(input.nights) || input.nights < 1) return null;
  const bands = parseAgeBandsSnapshot(input.ageBandsSnapshot);
  if (bands.length === 0) return 0;
  // A missing snapshot must not be treated as included: 0, which would
  // charge every child who counts toward included slots.
  if (input.pricingRulesSnapshot == null && input.childAges.length > 0) {
    return null;
  }
  const breakdown = partyNightlyBreakdown(
    input.pricingRulesSnapshot ?? {},
    { adults: input.adultCount, childAges: input.childAges },
    bands,
  );
  const nightly = breakdown.bands.reduce(
    (sum, band) => sum + band.nightlyTotal,
    0,
  );
  return roundMoney(nightly * input.nights);
}

/**
 * Normalize one `list_campground_bookings_for_ops` row.
 * Returns undefined when required stay fields are missing.
 */
export function parseParkOpsBookingRow(
  raw: unknown,
): ParkOpsBookingListItem | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const row = raw as Record<string, unknown>;

  const id = typeof row.id === "string" && isUuid(row.id) ? row.id : null;
  const userId =
    typeof row.user_id === "string" && isUuid(row.user_id) ? row.user_id : null;
  const siteId =
    typeof row.site_id === "string" && isUuid(row.site_id) ? row.site_id : null;
  const checkIn = asIsoDate(row.check_in);
  const checkOut = asIsoDate(row.check_out);
  const nights = asFiniteNumber(row.nights);
  const totalPrice = asFiniteNumber(row.total_price);
  const holdExpiresAt = asNullableTimestamp(row.hold_expires_at);
  const createdAt = asNullableTimestamp(row.created_at);
  const status = parseBookingStatusName(row.status_name);
  const stayType = row.stay_type === "seasonal" ? "seasonal" : "nightly";

  if (
    id == null ||
    userId == null ||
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

  const siteName =
    typeof row.site_name === "string" && row.site_name.trim() !== ""
      ? row.site_name.trim()
      : null;

  const guestCountRaw = row.guest_count;
  const adultCountRaw = row.adult_count;
  const petCountRaw = row.pet_count;
  const adultCount =
    adultCountRaw == null ? null : asFiniteNumber(adultCountRaw);
  const childAges = parseChildAgesSnapshot(row.child_ages);
  const petSnapshot = parsePetFeeSnapshot(row.pet_fee_snapshot);

  const guestDeleted = row.guest_deleted === true;
  const guestFullName =
    !guestDeleted &&
    typeof row.guest_full_name === "string" &&
    row.guest_full_name.trim() !== ""
      ? row.guest_full_name.trim()
      : null;
  const guestEmail =
    !guestDeleted &&
    typeof row.guest_email === "string" &&
    row.guest_email.trim() !== ""
      ? row.guest_email.trim()
      : null;

  return {
    id,
    userId,
    siteId,
    siteName,
    checkIn,
    checkOut,
    nights,
    totalPrice,
    status,
    stayType,
    holdExpiresAt,
    guestCount: guestCountRaw == null ? null : asFiniteNumber(guestCountRaw),
    adultCount,
    childAges,
    petCount: petCountRaw == null ? null : asFiniteNumber(petCountRaw),
    petFeeTotal: petSnapshot?.petFeeTotal ?? null,
    childFeeTotal: childFeeTotalFromSnapshots({
      nights,
      adultCount,
      childAges,
      ageBandsSnapshot: row.age_bands_snapshot,
      pricingRulesSnapshot: row.pricing_rules_snapshot,
    }),
    createdAt,
    guestFullName,
    guestEmail,
    guestDeleted,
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

/** True only when the park-ops list RPC is absent, not when it rejects the caller. */
export function isMissingParkOpsListRpc(error: {
  code?: string;
  message?: string;
}): boolean {
  if (error.code === "42501") return false;
  if (error.code === "PGRST202" || error.code === "42883") return true;
  const message = error.message ?? "";
  if (!message.includes("list_campground_bookings_for_ops")) return false;
  return (
    message.includes("does not exist") ||
    message.includes("Could not find the function")
  );
}

export function parkOpsTodayIsoDate(
  timeZone: string,
  instant = new Date(),
): string {
  const zoned = zonedCalendarNow(timeZone, instant);
  const y = zoned.getUTCFullYear();
  const m = String(zoned.getUTCMonth() + 1).padStart(2, "0");
  const d = String(zoned.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Monday of the ISO week containing `isoDate` (Canada-first). */
export function parkOpsWeekStartIsoDate(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  const weekday = date.getUTCDay();
  const mondayOffset = weekday === 0 ? 6 : weekday - 1;
  return addUtcDays(isoDate, -mondayOffset);
}

export function parkOpsWeekEndIsoDate(isoDate: string): string {
  return addUtcDays(parkOpsWeekStartIsoDate(isoDate), 6);
}

export function parseParkOpsBookingSection(
  value: unknown,
): ParkOpsBookingSection | null {
  if (typeof value !== "string") return null;
  return (PARK_OPS_BOOKING_SECTIONS as readonly string[]).includes(value)
    ? (value as ParkOpsBookingSection)
    : null;
}

export function parseParkOpsArrivalFilter(
  value: unknown,
): ParkOpsArrivalFilter | null {
  if (typeof value !== "string") return null;
  return (PARK_OPS_ARRIVAL_FILTERS as readonly string[]).includes(value)
    ? (value as ParkOpsArrivalFilter)
    : null;
}

function firstSearchParam(
  value: string | string[] | undefined,
): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export function resolveParkOpsBookingFilters(searchParams: {
  section?: string | string[];
  arrivals?: string | string[];
}): {
  section: ParkOpsBookingSection | null;
  arrivals: ParkOpsArrivalFilter | null;
} {
  const arrivals = parseParkOpsArrivalFilter(
    firstSearchParam(searchParams.arrivals),
  );
  if (arrivals) {
    return { section: null, arrivals };
  }
  return {
    section: parseParkOpsBookingSection(firstSearchParam(searchParams.section)),
    arrivals: null,
  };
}

export function classifyParkOpsBooking(
  booking: Pick<
    ParkOpsBookingListItem,
    "status" | "holdExpiresAt" | "checkIn" | "checkOut"
  >,
  nowMs: number,
  today: string,
): ParkOpsBookingSection {
  if (isLivePendingHold(booking, nowMs) || booking.status === "renewal_hold") {
    return "hold";
  }
  if (booking.status === "pending") return "cancelled";
  if (
    booking.status === "cancelled" ||
    booking.status === "refunded" ||
    booking.status === "no_show"
  ) {
    return "cancelled";
  }
  if (booking.status === "confirmed") {
    if (booking.checkOut <= today) return "past";
    if (booking.checkIn <= today && booking.checkOut > today) return "staying";
    return "upcoming";
  }
  return "cancelled";
}

export function displayStatusForParkOpsBooking(
  booking: Pick<
    ParkOpsBookingListItem,
    "status" | "holdExpiresAt" | "checkIn" | "checkOut"
  >,
  nowMs: number,
  today: string,
): ParkOpsBookingDisplayStatus {
  if (booking.status === "pending") {
    return isLivePendingHold(booking, nowMs) ? "pending" : "expired";
  }
  if (booking.status === "confirmed") {
    if (booking.checkOut <= today) return "past";
    if (booking.checkIn <= today && booking.checkOut > today) return "staying";
  }
  return booking.status;
}

/** Arrivals views keep a same-day confirmed stay badged Confirmed. */
export function badgeStatusForParkOpsBooking(
  booking: Pick<
    ParkOpsBookingListItem,
    "status" | "holdExpiresAt" | "checkIn" | "checkOut"
  >,
  nowMs: number,
  today: string,
  arrivalsView: boolean,
): ParkOpsBookingDisplayStatus {
  const status = displayStatusForParkOpsBooking(booking, nowMs, today);
  if (arrivalsView && status === "staying") return "confirmed";
  return status;
}

function isArrivalCandidate(
  booking: Pick<ParkOpsBookingListItem, "status" | "holdExpiresAt">,
  nowMs: number,
): boolean {
  return booking.status === "confirmed" || isLivePendingHold(booking, nowMs);
}

export function isParkOpsArrivalOnDate(
  booking: Pick<
    ParkOpsBookingListItem,
    "status" | "holdExpiresAt" | "checkIn"
  >,
  nowMs: number,
  isoDate: string,
): boolean {
  return isArrivalCandidate(booking, nowMs) && booking.checkIn === isoDate;
}

export function isParkOpsArrivalInWeek(
  booking: Pick<
    ParkOpsBookingListItem,
    "status" | "holdExpiresAt" | "checkIn"
  >,
  nowMs: number,
  today: string,
): boolean {
  if (!isArrivalCandidate(booking, nowMs)) return false;
  // Upcoming window: today through the next six days. Earlier check-ins
  // this ISO week are already staying or checked out.
  const end = addUtcDays(today, 6);
  return booking.checkIn >= today && booking.checkIn <= end;
}

function compareIso(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareTimestamp(
  a: string | null | undefined,
  b: string | null | undefined,
  direction: "asc" | "desc" = "asc",
): number {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  const aOk = Number.isFinite(aMs);
  const bOk = Number.isFinite(bMs);
  if (!aOk && !bOk) return 0;
  // Missing timestamps stay last in both directions.
  if (!aOk) return 1;
  if (!bOk) return -1;
  const cmp = aMs - bMs;
  return direction === "desc" ? -cmp : cmp;
}

export function groupParkOpsBookings(
  bookings: readonly ParkOpsBookingListItem[],
  nowMs: number,
  today: string,
): GroupedParkOpsBookings {
  const grouped: GroupedParkOpsBookings = {
    upcoming: [],
    staying: [],
    hold: [],
    past: [],
    cancelled: [],
  };

  for (const booking of bookings) {
    grouped[classifyParkOpsBooking(booking, nowMs, today)].push(booking);
  }

  grouped.upcoming.sort((a, b) => compareIso(a.checkIn, b.checkIn));
  grouped.staying.sort((a, b) => compareIso(a.checkOut, b.checkOut));
  grouped.hold.sort((a, b) => {
    const byExpiry = compareTimestamp(a.holdExpiresAt, b.holdExpiresAt);
    return byExpiry !== 0 ? byExpiry : compareIso(a.checkIn, b.checkIn);
  });
  grouped.past.sort((a, b) => compareIso(b.checkIn, a.checkIn));
  grouped.cancelled.sort((a, b) =>
    compareTimestamp(a.createdAt, b.createdAt, "desc"),
  );

  return grouped;
}

export function filterParkOpsArrivals(
  bookings: readonly ParkOpsBookingListItem[],
  nowMs: number,
  today: string,
  arrivals: ParkOpsArrivalFilter,
): ParkOpsBookingListItem[] {
  const matched = bookings.filter((booking) =>
    arrivals === "today"
      ? isParkOpsArrivalOnDate(booking, nowMs, today)
      : isParkOpsArrivalInWeek(booking, nowMs, today),
  );
  matched.sort((a, b) => {
    const byCheckIn = compareIso(a.checkIn, b.checkIn);
    if (byCheckIn !== 0) return byCheckIn;
    return compareIso(a.siteName ?? "", b.siteName ?? "");
  });
  return matched;
}

export function partyPeopleCount(
  booking: Pick<
    ParkOpsBookingListItem,
    "guestCount" | "adultCount" | "childAges"
  >,
): number | null {
  if (booking.adultCount != null) {
    return booking.adultCount + (booking.childAges?.length ?? 0);
  }
  return booking.guestCount;
}
