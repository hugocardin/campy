import type { CampgroundReview } from "@/entities/campground-review";

export type ModerationCapsRpcRow = {
  review_id: string;
  can_hide: boolean;
  can_unhide: boolean;
};

/**
 * Map DEFINER `campground_reviews_moderation_caps` rows onto reviews.
 * - `null` rows → RPC error: leave `canHide` / `canUnhide` unset (fail soft).
 * - Visible: `canUnhide: false`; `canHide` from row or leave unset if missing.
 * - Hidden: `canHide: false`; `canUnhide` true only when row says so
 *   (missing → false, matching prior attachCanUnhide).
 */
export function applyModerationCapsRpcResult(
  reviews: CampgroundReview[],
  rows: ModerationCapsRpcRow[] | null,
): CampgroundReview[] {
  if (rows === null) {
    return reviews;
  }

  const byId = new Map<
    string,
    { can_hide: boolean; can_unhide: boolean }
  >();
  for (const row of rows) {
    byId.set(row.review_id, {
      can_hide: row.can_hide === true,
      can_unhide: row.can_unhide === true,
    });
  }

  return reviews.map((r) => {
    const caps = byId.get(r.id);
    if (r.hiddenAt != null) {
      return {
        ...r,
        canHide: false,
        canUnhide: caps?.can_unhide === true,
      };
    }
    return {
      ...r,
      canUnhide: false,
      ...(caps === undefined ? {} : { canHide: caps.can_hide }),
    };
  });
}
