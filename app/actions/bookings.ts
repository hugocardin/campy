"use server";

import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";
import {
  parseCreateBookingStay,
  type ParseCreateBookingStayReason,
} from "@/lib/bookings/create";
import { parseBookingRpcRow, type BookingRpcRow } from "@/lib/bookings/rpc-row";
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
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import type { PostgrestError } from "@supabase/supabase-js";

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

function mapCreateBookingRpcError(error: PostgrestError): ActionResult<never> {
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "22023") {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "stay",
      reason: "rpc_invalid",
    });
  }
  return mapPostgrestError(error);
}

function mapSimulatePaymentRpcError(
  error: PostgrestError,
): ActionResult<never> {
  if (
    error.code === "P0001" &&
    typeof error.details === "string" &&
    error.details.includes("booking_hold_expired")
  ) {
    return resultError(BookingErrorCode.BOOKING_HOLD_EXPIRED);
  }
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "22023") {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "booking",
      reason: "not_pending",
    });
  }
  return mapPostgrestError(error);
}

export async function createBookingAction(input: {
  campgroundId: string;
  siteId: string;
  checkIn: string;
  lastNight: string;
  minStayNights: number;
}): Promise<ActionResult<BookingRpcRow>> {
  try {
    if (!isUuid(input.campgroundId) || !isUuid(input.siteId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "site_id",
      });
    }

    const parsed = parseCreateBookingStay(
      { checkIn: input.checkIn, lastNight: input.lastNight },
      { minStayNights: input.minStayNights },
    );
    if (!parsed.ok) {
      return mapParseReason(parsed.reason);
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    // Ensure site belongs to the campground path (guest cannot spoof).
    // Active-park check is enforced again inside create_booking.
    const siteCheck = await supabase
      .from("sites")
      .select("id")
      .eq("id", input.siteId)
      .eq("campground_id", input.campgroundId)
      .maybeSingle();

    if (siteCheck.error) {
      return mapPostgrestError(siteCheck.error);
    }
    if (!siteCheck.data) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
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

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    const { data, error } = await supabase.rpc("simulate_booking_payment", {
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

    if (!input.success) {
      // Hold cancelled; surface a clear pay-failure to the UI.
      return resultError(BookingErrorCode.BOOKING_PAYMENT_FAILED, {
        bookingId: row.id,
      });
    }

    return resultSuccess(row);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
