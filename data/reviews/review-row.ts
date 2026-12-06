import type { CampgroundReview } from "@/entities/campground-review";

/** Public columns — no user_id / booking_id (#102 privacy). */
export const REVIEW_SELECT =
  "id, campground_id, rating, body, author_display_name, created_at, updated_at, edited_at, hidden_at" as const;

/**
 * Row shape for public SELECT and `my_campground_reviews` RPC.
 * Keep in sync with RPC RETURNS TABLE in
 * `20261206022456_campground_reviews_my_reviews_rpc.sql` (plus optional
 * booking_confirmed / hidden_at for the edit-form RPC only).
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
};

export function toReview(row: ReviewRow): CampgroundReview {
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
    // Public list includes hidden_at (null for guests; set for moderators).
    hiddenAt: row.hidden_at ?? null,
  };
}

/** Guest may edit when booking still confirmed and review is not hidden. */
export function isEditableOwnReview(review: CampgroundReview): boolean {
  return review.bookingConfirmed === true && review.hiddenAt == null;
}
