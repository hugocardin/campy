"use server";

import { bookingBelongsToCampground } from "@/data/bookings/booking-site-moves";
import { mapCancelBookingRpcError } from "@/lib/bookings/cancel-rpc-error";
import { normalizeParkCancelReason } from "@/lib/bookings/cancel-confirmed";
import { notifyParkCancelledBooking } from "@/lib/bookings/notify-park-cancelled-booking";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { after } from "next/server";

export type CancelledBookingResult = {
  bookingId: string;
  statusName: string;
  actorRole: string;
  reason: string | null;
  cancelledAt: string;
};

function parseCancelRow(data: unknown): CancelledBookingResult | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const bookingId =
    typeof record.booking_id === "string" ? record.booking_id : null;
  const statusName =
    typeof record.status_name === "string" ? record.status_name : null;
  const actorRole =
    typeof record.actor_role === "string" ? record.actor_role : null;
  const cancelledAt =
    typeof record.cancelled_at === "string" ? record.cancelled_at : null;
  if (!bookingId || !statusName || !actorRole || !cancelledAt) return null;
  const reason =
    typeof record.reason === "string" && record.reason.trim() !== ""
      ? record.reason.trim()
      : null;
  return { bookingId, statusName, actorRole, reason, cancelledAt };
}

function revalidateGuestCancelPages(
  campgroundId: string | null,
  siteId: string | null,
) {
  revalidateLocalizedPath(routes.profileBookings());
  if (campgroundId) {
    revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
    revalidateLocalizedPath(
      routes.platformAdmin.campgroundBookings(campgroundId),
    );
    if (siteId) {
      revalidateLocalizedPath(routes.campgroundSiteBook(campgroundId, siteId));
    }
  }
}

export async function cancelMyConfirmedBookingAction(input: {
  bookingId: string;
  campgroundId?: string | null;
  siteId?: string | null;
}): Promise<ActionResult<CancelledBookingResult>> {
  try {
    if (!isUuid(input.bookingId)) {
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

    const { data, error } = await supabase.rpc("cancel_my_confirmed_booking", {
      p_booking_id: input.bookingId,
    });
    if (error) {
      return mapCancelBookingRpcError(error);
    }

    const row = parseCancelRow(data);
    if (!row || row.statusName !== "cancelled") {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateGuestCancelPages(
      input.campgroundId && isUuid(input.campgroundId)
        ? input.campgroundId
        : null,
      input.siteId && isUuid(input.siteId) ? input.siteId : null,
    );
    after(async () => {
      const { notifyGuestCancelledBookingEvent } = await import(
        "@/lib/notifications/events"
      );
      await notifyGuestCancelledBookingEvent(row.bookingId);
    });
    return resultSuccess(row);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function parkCancelConfirmedBookingAction(input: {
  campgroundId: string;
  bookingId: string;
  reason: string;
}): Promise<ActionResult<CancelledBookingResult>> {
  try {
    if (!isUuid(input.campgroundId) || !isUuid(input.bookingId)) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const access = await requireParkOps({ campgroundId: input.campgroundId });
    if (!access.success) return access;

    const reason = normalizeParkCancelReason(input.reason);
    if (!reason.ok) {
      return resultError(
        reason.reason === "too_long"
          ? CommonErrorCode.COMMON_FIELD_TOO_LONG
          : CommonErrorCode.COMMON_MISSING_FIELD,
        { field: "reason" },
      );
    }

    const supabase = await createClient();
    const belongs = await bookingBelongsToCampground(
      supabase,
      input.bookingId,
      input.campgroundId,
    );
    if (!belongs) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const { data: siteRow } = await supabase
      .from("bookings")
      .select("site_id")
      .eq("id", input.bookingId)
      .maybeSingle();
    const siteId =
      siteRow && typeof siteRow.site_id === "string" && isUuid(siteRow.site_id)
        ? siteRow.site_id
        : null;

    const { data, error } = await supabase.rpc(
      "park_cancel_confirmed_booking",
      {
        p_booking_id: input.bookingId,
        p_reason: reason.reason,
      },
    );
    if (error) {
      return mapCancelBookingRpcError(error);
    }

    const row = parseCancelRow(data);
    if (!row || row.statusName !== "cancelled") {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateGuestCancelPages(input.campgroundId, siteId);
    revalidateLocalizedPath(
      routes.platformAdmin.campgroundView(input.campgroundId),
    );
    revalidateLocalizedPath(
      routes.platformAdmin.campgroundOccupancy(input.campgroundId),
    );

    after(async () => {
      await notifyParkCancelledBooking({ bookingId: row.bookingId });
    });

    return resultSuccess(row);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
