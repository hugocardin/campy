"use server";

import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseCreateBookingStay,
  type ParseCreateBookingStayReason,
} from "@/lib/bookings/create";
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

const CREATE_DETAIL_REASONS = new Set<ParseCreateBookingStayReason>([
  "invalid_check_in",
  "invalid_last_night",
  "range",
  "too_long",
  "in_past",
  "below_min_stay",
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

function detailReason(
  error: PostgrestError,
): ParseCreateBookingStayReason | undefined {
  const detail = typeof error.details === "string" ? error.details.trim() : "";
  if (CREATE_DETAIL_REASONS.has(detail as ParseCreateBookingStayReason)) {
    return detail as ParseCreateBookingStayReason;
  }
  // Map DB DETAIL aliases that aren't identical to parse reasons.
  if (detail === "invalid_dates" || detail === "missing_user") {
    return "range";
  }
  return undefined;
}

function mapCreateBookingRpcError(error: PostgrestError): ActionResult<never> {
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "22023") {
    const reason = detailReason(error) ?? "range";
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "stay",
      reason,
    });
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
}): Promise<ActionResult<BookingRpcRow>> {
  try {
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

    const { data, error } = await supabase.rpc("create_booking", {
      p_site_id: input.siteId,
      p_check_in: parsed.checkIn,
      p_check_out: parsed.checkOut,
    });

    if (error) {
      const mapped = mapCreateBookingRpcError(error);
      return redirectIfAccountDeleted(mapped);
    }

    const row = parseBookingRpcRow(data);
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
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

    // Expired hold cancels without RAISE — detect via success intent + cancelled.
    if (input.success && row.status_name === "cancelled") {
      return resultError(BookingErrorCode.BOOKING_HOLD_EXPIRED, {
        bookingId: row.id,
      });
    }

    if (!input.success) {
      return resultError(BookingErrorCode.BOOKING_PAYMENT_FAILED, {
        bookingId: row.id,
      });
    }

    return resultSuccess(row);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
