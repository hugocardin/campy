import "server-only";

import type { ReviewableBooking } from "@/entities/campground-review";
import { bookingTodayUtcDate } from "@/lib/bookings/create";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

type BookingSiteRow = {
  id: string;
  site_id: string;
  check_in: string;
  check_out: string;
  sites: { campground_id: string; name: string } | null;
};

/**
 * Confirmed stays at this park whose checkout morning is before UTC today
 * and that do not yet have a review.
 */
export async function getMyReviewableBookingsForCampground(
  userId: string,
  campgroundId: string,
): Promise<ActionResult<ReviewableBooking[]>> {
  try {
    const supabase = await createClient();
    const todayUtc = bookingTodayUtcDate();

    // Park owners cannot review their own park (#103) — hide the form.
    // Matches campground_reviews_before_write (campgrounds.owner_id = auth.uid()).
    const { data: park, error: parkError } = await supabase
      .from("campgrounds")
      .select("owner_id")
      .eq("id", campgroundId)
      .maybeSingle();
    if (parkError) {
      return mapPostgrestError(parkError);
    }
    if (park?.owner_id === userId) {
      return resultSuccess([]);
    }

    // Filter confirmed via embed (one round-trip vs status lookup + bookings).
    const { data, error } = await supabase
      .from("bookings")
      .select(
        "id, site_id, check_in, check_out, sites!inner(campground_id, name), booking_statuses!inner(name)",
      )
      .eq("user_id", userId)
      .eq("booking_statuses.name", "confirmed")
      .eq("sites.campground_id", campgroundId)
      .lt("check_out", todayUtc)
      .order("check_out", { ascending: false });

    if (error) {
      return mapPostgrestError(error);
    }

    const rows = (data ?? []) as unknown as BookingSiteRow[];
    if (rows.length === 0) {
      return resultSuccess([]);
    }

    // Column grants omit booking_id; use SECURITY DEFINER RPC (#102 r2).
    const { data: reviewedIds, error: reviewedError } = await supabase.rpc(
      "my_reviewed_booking_ids",
      { p_campground_id: campgroundId },
    );
    if (reviewedError) {
      return mapPostgrestError(reviewedError);
    }

    const reviewed = new Set(
      ((reviewedIds as string[] | null) ?? []).filter(
        (id): id is string => typeof id === "string",
      ),
    );

    const reviewable: ReviewableBooking[] = [];
    for (const row of rows) {
      if (reviewed.has(row.id)) continue;
      const site = row.sites;
      if (!site) continue;
      reviewable.push({
        bookingId: row.id,
        siteId: row.site_id,
        siteName: site.name,
        checkIn: row.check_in,
        checkOut: row.check_out,
      });
    }

    return resultSuccess(reviewable);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
