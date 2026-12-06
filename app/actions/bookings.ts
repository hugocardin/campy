"use server";

import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseCreateBookingStay,
  type ParseCreateBookingStayReason,
} from "@/lib/bookings/create";
import { normalizeBookingConfirmationLocale } from "@/lib/bookings/confirmation-email";
import { requestBookingConfirmationEmail } from "@/lib/bookings/request-confirmation-email";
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

/** RPC 22023 DETAIL values we map to guest-facing field errors. */
type CreateDetailReason =
  | ParseCreateBookingStayReason
  | "guests_required"
  | "over_capacity";

const CREATE_DETAIL_REASONS = new Set<CreateDetailReason>([
  "invalid_check_in",
  "invalid_last_night",
  "range",
  "too_long",
  "in_past",
  "below_min_stay",
  "guests_required",
  "over_capacity",
]);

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

function detailReason(error: PostgrestError): CreateDetailReason | undefined {
  const detail = typeof error.details === "string" ? error.details.trim() : "";
  if (CREATE_DETAIL_REASONS.has(detail as CreateDetailReason)) {
    return detail as CreateDetailReason;
  }
  // DB alias for bad date pair — guest-facing stay error.
  if (detail === "invalid_dates") {
    return "range";
  }
  // missing_user / unknown DETAIL → not a guest date error (fall through).
  return undefined;
}

function mapCreateBookingRpcError(error: PostgrestError): ActionResult<never> {
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "22023") {
    const reason = detailReason(error);
    if (reason === "guests_required" || reason === "over_capacity") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "guests",
        reason,
      });
    }
    if (reason) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "stay",
        reason,
      });
    }
    return mapPostgrestError(error);
  }
  return mapPostgrestError(error);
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
}): Promise<ActionResult<BookingRpcRow>> {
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

    const guests = normalizeGuestCount(input.guests);

    const { data, error } = await supabase.rpc("create_booking", {
      p_site_id: input.siteId,
      p_check_in: parsed.checkIn,
      p_check_out: parsed.checkOut,
      p_guests: guests ?? null,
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
    return resultSuccess(row);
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
        // Fill only if create-time stamp missed (do not overwrite / guess).
        if (locale) {
          await stampConfirmationLocaleIfNull(row.id, locale);
        }
        await requestBookingConfirmationEmail({
          bookingId: row.id,
          locale,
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
