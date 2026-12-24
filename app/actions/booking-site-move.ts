"use server";

import {
  bookingBelongsToCampground,
  listBookingSiteMoveCandidates,
} from "@/data/bookings/booking-site-moves";
import { mapMoveBookingRpcError } from "@/lib/bookings/move-rpc-error";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import {
  normalizeBookingMoveReason,
  type BookingSiteMoveCandidate,
} from "@/lib/park-ops-booking-move";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { after } from "next/server";

function revalidateMovePages(campgroundId: string) {
  revalidateLocalizedPath(routes.platformAdmin.campgroundBookings(campgroundId));
  revalidateLocalizedPath(routes.platformAdmin.campgroundView(campgroundId));
  revalidateLocalizedPath(routes.platformAdmin.campgroundOccupancy(campgroundId));
  revalidateLocalizedPath(routes.profileBookings());
}

export async function listBookingSiteMoveCandidatesAction(input: {
  campgroundId: string;
  bookingId: string;
}): Promise<ActionResult<BookingSiteMoveCandidate[]>> {
  return listBookingSiteMoveCandidates(input.campgroundId, input.bookingId);
}

export async function moveBookingSiteAction(input: {
  campgroundId: string;
  bookingId: string;
  targetSiteId: string;
  keepPrice: boolean;
  reason?: string;
}): Promise<ActionResult<{ siteId: string; totalPrice: number }>> {
  try {
    if (
      !isUuid(input.campgroundId) ||
      !isUuid(input.bookingId) ||
      !isUuid(input.targetSiteId)
    ) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    if (typeof input.keepPrice !== "boolean") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "keepPrice",
      });
    }
    const access = await requireParkOps({ campgroundId: input.campgroundId });
    if (!access.success) return access;

    const reason = normalizeBookingMoveReason(input.reason ?? null);
    if (!reason.ok) {
      return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG);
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
    const { data, error } = await supabase.rpc("move_booking_site", {
      p_booking_id: input.bookingId,
      p_target_site_id: input.targetSiteId,
      p_keep_price: input.keepPrice,
      p_reason: reason.reason,
    });
    if (error) {
      return mapMoveBookingRpcError(error);
    }

    const row = Array.isArray(data) ? data[0] : data;
    const siteId =
      row && typeof row === "object" && typeof row.site_id === "string"
        ? row.site_id
        : null;
    const totalPrice =
      row && typeof row === "object" ? Number(row.total_price) : Number.NaN;
    if (!siteId || !Number.isFinite(totalPrice)) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateMovePages(input.campgroundId);
    after(async () => {
      const { notifyBookingMovedSiteEvent } = await import(
        "@/lib/notifications/events"
      );
      await notifyBookingMovedSiteEvent({ bookingId: input.bookingId });
    });
    return resultSuccess({ siteId, totalPrice });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
