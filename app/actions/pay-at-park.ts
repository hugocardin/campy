"use server";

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
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export async function markPayAtParkBookingAction(input: {
  campgroundId: string;
  bookingId: string;
  mark: "no_show" | "paid_at_park";
}): Promise<ActionResult<{ bookingId: string; statusName: string }>> {
  try {
    if (!isUuid(input.campgroundId) || !isUuid(input.bookingId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "booking_id",
      });
    }
    if (input.mark !== "no_show" && input.mark !== "paid_at_park") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "mark",
      });
    }

    const auth = await requireParkOps({ campgroundId: input.campgroundId });
    if (!auth.success) return auth;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("mark_pay_at_park_booking", {
      p_booking_id: input.bookingId,
      p_mark: input.mark,
    });
    if (error) {
      if (error.code === "42501") {
        return resultError(DbErrorCode.DB_PERMISSION_DENIED);
      }
      return mapPostgrestError(error);
    }
    const row = Array.isArray(data) ? data[0] : data;
    const bookingId =
      row && typeof row === "object" && typeof (row as { booking_id?: unknown }).booking_id === "string"
        ? (row as { booking_id: string }).booking_id
        : null;
    const statusName =
      row && typeof row === "object" && typeof (row as { status_name?: unknown }).status_name === "string"
        ? (row as { status_name: string }).status_name
        : null;
    if (!bookingId || !statusName) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateLocalizedPath(
      routes.platformAdmin.campgroundBookings(input.campgroundId),
    );
    return resultSuccess({ bookingId, statusName });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
