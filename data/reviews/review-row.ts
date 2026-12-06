import type { CampgroundReview } from "@/entities/campground-review";
import { isIsoDateString } from "@/lib/site-availability-blocks";

/** Public columns — no user_id / booking_id (#102 privacy). */
export const REVIEW_SELECT =
  "id, campground_id, rating, body, author_display_name, created_at, updated_at, edited_at" as const;

/**
 * Row shape for public SELECT and `my_campground_reviews` RPC.
 * Keep in sync with RPC RETURNS TABLE in
 * `20261206023814_campground_reviews_my_reviews_stay_meta.sql` + left-join
 * follow-up (plus optional booking_confirmed / hidden_at / stay fields for
 * the edit-form RPC only).
 */
export type ReviewRow = {
  id: string;
  campground_id: string;
  rating: number;
  body: string | null;
  author_display_name: string | null;
  created_at: string;
  updated_at: string;
  edited_at: string | null;
  booking_confirmed?: boolean;
  hidden_at?: string | null;
  /** Own-review RPC only (#112) — no booking_id. */
  site_name?: string | null;
  check_in?: string | null;
  check_out?: string | null;
};

/** Only strict calendar YYYY-MM-DD — avoids RangeError in stay label format. */
function asStayIsoDate(value: unknown): string | undefined {
  return isIsoDateString(value) ? value : undefined;
}

export function toReview(row: ReviewRow): CampgroundReview {
  const trimmedSite =
    typeof row.site_name === "string" ? row.site_name.trim() : "";
  const siteName = trimmedSite.length > 0 ? trimmedSite : undefined;
  const checkIn = asStayIsoDate(row.check_in);
  const checkOut = asStayIsoDate(row.check_out);

  return {
    id: row.id,
    campgroundId: row.campground_id,
    rating: Number(row.rating),
    body: row.body,
    authorDisplayName: row.author_display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    editedAt: row.edited_at,
    bookingConfirmed:
      typeof row.booking_confirmed === "boolean"
        ? row.booking_confirmed
        : undefined,
    hiddenAt: row.hidden_at === undefined ? undefined : row.hidden_at,
    siteName,
    checkIn,
    checkOut,
  };
}

/** Stay fields present for edit-select labeling (#112). */
export function hasStayLabelFields(
  review: CampgroundReview,
): review is CampgroundReview & {
  siteName: string;
  checkIn: string;
  checkOut: string;
} {
  return (
    typeof review.siteName === "string" &&
    review.siteName.length > 0 &&
    typeof review.checkIn === "string" &&
    review.checkIn.length > 0 &&
    typeof review.checkOut === "string" &&
    review.checkOut.length > 0
  );
}

/** Guest may edit when booking still confirmed and review is not hidden. */
export function isEditableOwnReview(review: CampgroundReview): boolean {
  return review.bookingConfirmed === true && review.hiddenAt == null;
}
