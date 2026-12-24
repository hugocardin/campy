"use server";

import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseCreateBookingStay,
  type ParseCreateBookingStayReason,
} from "@/lib/bookings/create";
import { mapCreateBookingRpcError } from "@/lib/bookings/create-rpc-error";
import { normalizeBookingConfirmationLocale } from "@/lib/bookings/confirmation-email";
import { notifyConfirmedBooking } from "@/lib/bookings/notify-confirmed-booking";
import { parseBookingRpcRow, type BookingRpcRow } from "@/lib/bookings/rpc-row";
import { isSimulatedPaymentsEnabled } from "@/lib/bookings/simulated-pay";
import {
  ActionResult,
  BookingErrorCode,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { normalizeGuestCount } from "@/lib/guest-count";
import { normalizeStayParty } from "@/lib/age-band-pricing";
import { normalizePets } from "@/lib/search-party";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import type { PostgrestError } from "@supabase/supabase-js";
import { after } from "next/server";
import { getLocale } from "next-intl/server";

function mapParseReason(
  reason: ParseCreateBookingStayReason,
): ActionResult<never> {
  return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
    reason,
    field: "stay",
  });
}

function revalidateBookingPages(campgroundId: string, siteId: string) {
  revalidateLocalizedPath(routes.campgroundSiteBook(campgroundId, siteId));
  revalidateLocalizedPath(routes.profileBookings());
  revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
}

/** Stamp confirmation_locale once (create-time preferred for Phase F). */
async function stampConfirmationLocaleIfNull(
  bookingId: string,
  locale: string,
): Promise<void> {
  try {
    const admin = getSupabaseAdmin();
    const { error } = await admin
      .from("bookings")
      .update({
        confirmation_locale: normalizeBookingConfirmationLocale(locale),
      })
      .eq("id", bookingId)
      .is("confirmation_locale", null);
    if (error) {
      console.warn("[bookings] confirmation_locale stamp failed", {
        bookingId,
        error,
      });
    }
  } catch (err) {
    // Best-effort only — never fail create/confirm because of a stamp.
    console.warn("[bookings] confirmation_locale stamp threw", {
      bookingId,
      err,
    });
  }
}

function mapSimulatePaymentRpcError(
  error: PostgrestError,
): ActionResult<never> {
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "22023") {
    const detail =
      typeof error.details === "string" ? error.details.trim() : "";
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "booking",
      reason: detail === "not_pending" ? "not_pending" : "invalid_args",
    });
  }
  return mapPostgrestError(error);
}

export async function createBookingAction(input: {
  campgroundId: string;
  siteId: string;
  checkIn: string;
  lastNight: string;
  /** Optional party size for per-person pricing_rules (A23). */
  guests?: number | null;
  /** Adults when the guest entered a party (#162). */
  adults?: number | null;
  /** Child ages at check-in (#162). */
  childAges?: number[] | null;
  /** Pets (#165). Separate from guests. Omitted or 0 keeps the prior total. */
  pets?: number | null;
  /** Guest choice when the park payment mode is both (#231). */
  paymentMode?: "online" | "pay_at_park" | null;
}): Promise<ActionResult<{ booking: BookingRpcRow; serverNowMs: number }>> {
  try {
    if (!isSimulatedPaymentsEnabled()) {
      console.warn(
        "[bookings] createBookingAction refused: set CAMPY_SIMULATED_PAYMENTS=1 for the D5 stub (Phase F Stripe later).",
      );
      return resultError(DbErrorCode.DB_PERMISSION_DENIED, {
        reason: "simulated_payments_disabled",
      });
    }

    if (!isUuid(input.campgroundId) || !isUuid(input.siteId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_id",
      });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    // Trust DB min stay — do not take it from the client.
    const siteCheck = await supabase
      .from("sites")
      .select("id, min_stay_nights")
      .eq("id", input.siteId)
      .eq("campground_id", input.campgroundId)
      .maybeSingle();

    if (siteCheck.error) {
      return mapPostgrestError(siteCheck.error);
    }
    if (!siteCheck.data) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const minStayNights = Number(siteCheck.data.min_stay_nights) || 1;

    const parsed = parseCreateBookingStay(
      { checkIn: input.checkIn, lastNight: input.lastNight },
      { minStayNights },
    );
    if (!parsed.ok) {
      return mapParseReason(parsed.reason);
    }

    // Party params win when either is present, matching SQL
    // normalize_stay_party. Legacy guests=N is validated only when the
    // party is omitted. Provided-but-invalid guests must fail (do not
    // coerce to null — that would skip capacity).
    let guests: number | null = null;
    let adults: number | null = null;
    let childAges: number[] | null = null;
    if (input.adults != null || input.childAges != null) {
      const party = normalizeStayParty(input.adults, input.childAges);
      if (party == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "guests",
          reason: "invalid_party",
        });
      }
      adults = party.adults;
      childAges = party.childAges;
      guests = party.adults + party.childAges.length;
    } else if (input.guests != null) {
      const normalized = normalizeGuestCount(input.guests);
      if (normalized == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "guests",
          reason: "invalid_guests",
        });
      }
      guests = normalized;
    }

    let pets: number | null = null;
    if (input.pets != null) {
      const normalizedPets = normalizePets(input.pets);
      if (normalizedPets == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "pets",
          reason: "invalid_pets",
        });
      }
      pets = normalizedPets;
    }

    const paymentMode =
      input.paymentMode === "online" || input.paymentMode === "pay_at_park"
        ? input.paymentMode
        : null;

    const { data, error } = await supabase.rpc("create_booking", {
      p_site_id: input.siteId,
      p_check_in: parsed.checkIn,
      p_check_out: parsed.checkOut,
      p_guests: guests,
      p_adults: adults,
      p_child_ages: childAges,
      p_pets: pets,
      p_payment_mode: paymentMode,
    });

    if (error) {
      const mapped = mapCreateBookingRpcError(error);
      return redirectIfAccountDeleted(mapped);
    }

    const row = parseBookingRpcRow(data);
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    // D7: persist UI locale at create (best-effort, never fail the hold).
    // getLocale() normally returns the [locale] route value (next-intl falls
    // back to defaultLocale); null only if getLocale throws.
    const rawLocale = await getLocale().catch(() => null);
    if (rawLocale) {
      const locale = normalizeBookingConfirmationLocale(rawLocale);
      after(() => stampConfirmationLocaleIfNull(row.id, locale));
    }

    revalidateBookingPages(input.campgroundId, input.siteId);
    return resultSuccess({ booking: row, serverNowMs: Date.now() });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function createSeasonalBookingAction(input: {
  campgroundId: string;
  siteId: string;
  seasonId: string;
  guests?: number | null;
  adults?: number | null;
  childAges?: number[] | null;
  pets?: number | null;
  paymentMode?: "online" | "pay_at_park" | null;
}): Promise<ActionResult<{ booking: BookingRpcRow; serverNowMs: number }>> {
  try {
    if (
      !isUuid(input.campgroundId) ||
      !isUuid(input.siteId) ||
      !isUuid(input.seasonId)
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_id",
      });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    const siteCheck = await supabase
      .from("sites")
      .select("id, stay_mode")
      .eq("id", input.siteId)
      .eq("campground_id", input.campgroundId)
      .maybeSingle();
    if (siteCheck.error) return mapPostgrestError(siteCheck.error);
    if (!siteCheck.data) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    let guests: number | null = null;
    let adults: number | null = null;
    let childAges: number[] | null = null;
    if (input.adults != null || input.childAges != null) {
      const party = normalizeStayParty(input.adults, input.childAges);
      if (party == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "guests",
          reason: "invalid_party",
        });
      }
      adults = party.adults;
      childAges = party.childAges;
      guests = party.adults + party.childAges.length;
    } else if (input.guests != null) {
      const normalized = normalizeGuestCount(input.guests);
      if (normalized == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "guests",
          reason: "invalid_guests",
        });
      }
      guests = normalized;
    }

    let pets: number | null = null;
    if (input.pets != null) {
      const normalizedPets = normalizePets(input.pets);
      if (normalizedPets == null) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "pets",
          reason: "invalid_pets",
        });
      }
      pets = normalizedPets;
    }

    const paymentMode =
      input.paymentMode === "online" || input.paymentMode === "pay_at_park"
        ? input.paymentMode
        : null;

    const { data, error } = await supabase.rpc("create_seasonal_booking", {
      p_site_id: input.siteId,
      p_season_id: input.seasonId,
      p_guests: guests,
      p_adults: adults,
      p_child_ages: childAges,
      p_pets: pets,
      p_payment_mode: paymentMode,
    });
    if (error) {
      const mapped = mapCreateBookingRpcError(error);
      return redirectIfAccountDeleted(mapped);
    }
    const row = parseBookingRpcRow(data);
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    const rawLocale = await getLocale().catch(() => null);
    if (rawLocale) {
      const locale = normalizeBookingConfirmationLocale(rawLocale);
      after(() => stampConfirmationLocaleIfNull(row.id, locale));
    }

    revalidateBookingPages(input.campgroundId, input.siteId);
    return resultSuccess({ booking: row, serverNowMs: Date.now() });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function simulateBookingPaymentAction(input: {
  campgroundId: string;
  siteId: string;
  bookingId: string;
  success: boolean;
}): Promise<ActionResult<BookingRpcRow>> {
  try {
    if (
      !isUuid(input.campgroundId) ||
      !isUuid(input.siteId) ||
      !isUuid(input.bookingId)
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "booking_id",
      });
    }

    if (!isSimulatedPaymentsEnabled()) {
      console.warn(
        "[bookings] simulateBookingPaymentAction refused: set CAMPY_SIMULATED_PAYMENTS=1 for the D5 stub (Phase F Stripe later).",
      );
      return resultError(DbErrorCode.DB_PERMISSION_DENIED, {
        reason: "simulated_payments_disabled",
      });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    // Ownership check under the guest JWT before service_role call.
    const owned = await supabase
      .from("bookings")
      .select("id, site_id")
      .eq("id", input.bookingId)
      .eq("user_id", user.id)
      .eq("site_id", input.siteId)
      .maybeSingle();

    if (owned.error) {
      return mapPostgrestError(owned.error);
    }
    if (!owned.data) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const admin = getSupabaseAdmin();
    const { data, error } = await admin.rpc("simulate_booking_payment", {
      p_booking_id: input.bookingId,
      p_success: input.success,
    });

    if (error) {
      const mapped = mapSimulatePaymentRpcError(error);
      return redirectIfAccountDeleted(mapped);
    }

    const row = parseBookingRpcRow(data);
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateBookingPages(input.campgroundId, input.siteId);

    if (row.outcome === "hold_expired") {
      return resultError(BookingErrorCode.BOOKING_HOLD_EXPIRED, {
        bookingId: row.id,
      });
    }
    if (row.outcome === "payment_failed") {
      return resultError(BookingErrorCode.BOOKING_PAYMENT_FAILED, {
        bookingId: row.id,
      });
    }
    if (row.outcome === "confirmed") {
      // D7: never fail the confirmed booking on email / locale errors.
      const rawLocale = await getLocale().catch(() => null);
      const locale = rawLocale
        ? normalizeBookingConfirmationLocale(rawLocale)
        : null;
      after(async () => {
        // Guest confirmation + owner/admin notify. Mail errors never fail confirm.
        await notifyConfirmedBooking({
          bookingId: row.id,
          locale,
          deps: {
            stampLocale: locale
              ? () => stampConfirmationLocaleIfNull(row.id, locale)
              : undefined,
          },
        });
      });
      return resultSuccess(row);
    }

    console.error(
      "[bookings] simulate_booking_payment missing/unknown outcome",
      { bookingId: row.id, outcome: row.outcome },
    );
    return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function confirmPayAtParkBookingAction(input: {
  campgroundId: string;
  siteId: string;
  bookingId: string;
}): Promise<ActionResult<BookingRpcRow>> {
  try {
    if (
      !isUuid(input.campgroundId) ||
      !isUuid(input.siteId) ||
      !isUuid(input.bookingId)
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "booking_id",
      });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    const { data, error } = await supabase.rpc("confirm_pay_at_park_booking", {
      p_booking_id: input.bookingId,
    });
    if (error) {
      const mapped = mapSimulatePaymentRpcError(error);
      return redirectIfAccountDeleted(mapped);
    }
    const row = parseBookingRpcRow(data);
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }
    revalidateBookingPages(input.campgroundId, input.siteId);
    if (row.outcome === "hold_expired") {
      return resultError(BookingErrorCode.BOOKING_HOLD_EXPIRED, {
        bookingId: row.id,
      });
    }
    if (row.outcome === "confirmed") {
      const rawLocale = await getLocale().catch(() => null);
      const locale = rawLocale
        ? normalizeBookingConfirmationLocale(rawLocale)
        : null;
      after(async () => {
        await notifyConfirmedBooking({
          bookingId: row.id,
          locale,
          deps: {
            stampLocale: locale
              ? () => stampConfirmationLocaleIfNull(row.id, locale)
              : undefined,
          },
        });
      });
      return resultSuccess(row);
    }
    return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function cancelPendingBookingHoldAction(input: {
  campgroundId: string;
  siteId: string;
  bookingId: string;
}): Promise<ActionResult<BookingRpcRow>> {
  try {
    if (
      !isUuid(input.campgroundId) ||
      !isUuid(input.siteId) ||
      !isUuid(input.bookingId)
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "booking_id",
      });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    const { data, error } = await supabase.rpc("cancel_pending_booking_hold", {
      p_booking_id: input.bookingId,
    });

    if (error) {
      const mapped = mapSimulatePaymentRpcError(error);
      return redirectIfAccountDeleted(mapped);
    }

    const row = parseBookingRpcRow(data);
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateBookingPages(input.campgroundId, input.siteId);

    if (row.outcome === "hold_expired") {
      return resultError(BookingErrorCode.BOOKING_HOLD_EXPIRED, {
        bookingId: row.id,
      });
    }
    if (row.outcome !== "cancelled_by_guest") {
      console.error(
        "[bookings] cancel_pending_booking_hold missing/unknown outcome",
        { bookingId: row.id, outcome: row.outcome },
      );
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    return resultSuccess(row);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
