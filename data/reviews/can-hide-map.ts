import type { CampgroundReview } from "@/entities/campground-review";

export type CanHideRpcRow = {
  review_id: string;
  can_hide: boolean;
};

/**
 * Map DEFINER `campground_reviews_can_hide` rows onto reviews.
 * - `null` rows → RPC error: leave `canHide` unset (UI shows Hide; fail soft).
 * - Hidden reviews → `canHide: false`.
 * - Visible id returned → `canHide` from row.
 * - Visible id missing from result → leave unset (not "blocked").
 */
export function applyCanHideRpcResult(
  reviews: CampgroundReview[],
  rows: CanHideRpcRow[] | null,
): CampgroundReview[] {
  if (rows === null) {
    return reviews;
  }

  const byId = new Map<string, boolean>();
  for (const row of rows) {
    byId.set(row.review_id, row.can_hide === true);
  }

  return reviews.map((r) => {
    if (r.hiddenAt != null) {
      return { ...r, canHide: false };
    }
    const v = byId.get(r.id);
    return v === undefined ? r : { ...r, canHide: v };
  });
}
