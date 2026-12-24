import "server-only";

import { parseBookingRpcRow, type BookingRpcRow } from "@/lib/bookings/rpc-row";
import { ActionResult, resultError, resultSuccess } from "@/lib/errors";
import { DbErrorCode } from "@/lib/errors/db";
import {
  handleDbSingle,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

/**
 * Live pending hold for this guest + site (hold_expires_at still in the future).
 * Used to resume the pay step after refresh.
 *
 * Select columns must stay aligned with `BOOKING_GUEST_COLUMNS`
 * (`data/bookings/guest-columns.ts`).
 */
export async function getMyLivePendingHoldForSite(
  userId: string,
  siteId: string,
): Promise<ActionResult<BookingRpcRow | null>> {
  try {
    const supabase = await createClient();

    const pending = await handleDbSingle(
      supabase
        .from("booking_statuses")
        .select("id")
        .eq("name", "pending")
        .single(),
    );
    if (!pending.success) {
      return pending;
    }

    const pendingId = (pending.data as { id: number }).id;

    // Literal list so supabase-js can infer the row (plain string constants fail).
    // Keep aligned with BOOKING_GUEST_COLUMNS (includes guest_count after #97).
    const { data, error } = await supabase
      .from("bookings")
      .select(
        "id, user_id, site_id, check_in, check_out, nights, total_price, status_id, hold_expires_at, pending_since, guest_count, adult_count, child_ages, age_bands_snapshot, pet_count, pet_fee_snapshot, stay_type, season_id, created_at, updated_at",
      )
      .eq("user_id", userId)
      .eq("site_id", siteId)
      .eq("status_id", pendingId)
      .gt("hold_expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      return mapPostgrestError(error);
    }
    if (!data) {
      return resultSuccess(null);
    }

    const row = parseBookingRpcRow({
      ...data,
      status_name: "pending",
    });
    if (!row) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }
    return resultSuccess(row);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
