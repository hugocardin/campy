import "server-only";

import type { ReviewableBooking } from "@/entities/campground-review";
import { bookingTodayUtcDate } from "@/lib/bookings/create";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleDbSingle,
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

type ReviewBookingRow = {
  booking_id: string;
};

/**
 * Confirmed stays at this park that ended (UTC) and do not yet have a review.
 * Empty when unsigned / no eligible stays — callers treat that as "cannot write".
 */
export async function getMyReviewableBookingsForCampground(
  userId: string,
  campgroundId: string,
): Promise<ActionResult<ReviewableBooking[]>> {
  try {
    const supabase = await createClient();

    const confirmed = await handleDbSingle(
      supabase
        .from("booking_statuses")
        .select("id")
        .eq("name", "confirmed")
        .single(),
    );
    if (!confirmed.success) {
      return confirmed;
    }
    const confirmedId = (confirmed.data as { id: number }).id;
    const todayUtc = bookingTodayUtcDate();

    // Literal select so supabase-js can infer the embed (template strings fail).
    // Keep booking columns aligned with BOOKING_GUEST_COLUMNS.
    const { data, error } = await supabase
      .from("bookings")
      .select(
        "id, site_id, check_in, check_out, sites!inner(campground_id, name)",
      )
      .eq("user_id", userId)
      .eq("status_id", confirmedId)
      .eq("sites.campground_id", campgroundId)
      .lte("check_out", todayUtc)
      .order("check_out", { ascending: false });

    if (error) {
      return mapPostgrestError(error);
    }

    const rows = (data ?? []) as unknown as BookingSiteRow[];
    if (rows.length === 0) {
      return resultSuccess([]);
    }

    const bookingIds = rows.map((r) => r.id);
    const existing = await handleDbResponse(
      supabase
        .from("campground_reviews")
        .select("booking_id")
        .in("booking_id", bookingIds),
    );
    if (!existing.success) {
      return existing;
    }

    const reviewed = new Set(
      (existing.data as ReviewBookingRow[]).map((r) => r.booking_id),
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
