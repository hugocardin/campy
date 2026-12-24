import "server-only";

import {
  isMissingBookingMoveRpc,
  parseBookingSiteMoveCandidate,
  parseBookingSiteMoveHistoryItem,
  type BookingSiteMoveCandidate,
  type BookingSiteMoveHistoryItem,
} from "@/lib/park-ops-booking-move";
import { ActionResult, DbErrorCode, resultError, resultSuccess } from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { mapMoveBookingRpcError } from "@/lib/bookings/move-rpc-error";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";

async function bookingBelongsToCampground(
  supabase: SupabaseClient,
  bookingId: string,
  campgroundId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("bookings")
    .select("id, sites!inner(campground_id)")
    .eq("id", bookingId)
    .maybeSingle();
  if (error || !data) return false;
  const site = data.sites as
    | { campground_id?: string }
    | { campground_id?: string }[]
    | null;
  const row = Array.isArray(site) ? site[0] : site;
  return row?.campground_id === campgroundId;
}

export { bookingBelongsToCampground };

export async function listBookingSiteMoveCandidates(
  campgroundId: string,
  bookingId: string,
): Promise<ActionResult<BookingSiteMoveCandidate[]>> {
  try {
    if (!isUuid(campgroundId) || !isUuid(bookingId)) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    const access = await requireParkOps({ campgroundId });
    if (!access.success) return access;

    const supabase = await createClient();
    const belongs = await bookingBelongsToCampground(
      supabase,
      bookingId,
      campgroundId,
    );
    if (!belongs) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    const { data, error } = await supabase.rpc(
      "list_booking_site_move_candidates",
      { p_booking_id: bookingId },
    );
    if (error) {
      if (isMissingBookingMoveRpc(error)) {
        return resultError(DbErrorCode.DB_NOT_FOUND);
      }
      return mapMoveBookingRpcError(error);
    }

    const parsed: BookingSiteMoveCandidate[] = [];
    for (const row of data ?? []) {
      const candidate = parseBookingSiteMoveCandidate(row);
      if (candidate) parsed.push(candidate);
    }
    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function listCampgroundBookingSiteMoves(
  campgroundId: string,
): Promise<ActionResult<BookingSiteMoveHistoryItem[]>> {
  try {
    if (!isUuid(campgroundId)) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    const access = await requireParkOps({ campgroundId });
    if (!access.success) return access;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "list_campground_booking_site_moves",
      { p_campground_id: campgroundId },
    );
    if (error) {
      if (isMissingBookingMoveRpc(error)) {
        return resultSuccess([]);
      }
      return mapMoveBookingRpcError(error);
    }

    const parsed: BookingSiteMoveHistoryItem[] = [];
    for (const row of data ?? []) {
      const item = parseBookingSiteMoveHistoryItem(row);
      if (item) parsed.push(item);
    }
    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
