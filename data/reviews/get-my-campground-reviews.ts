import "server-only";

import type { CampgroundReview } from "@/entities/campground-review";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

/** Columns granted to authenticated — no user_id / booking_id. */
const OWN_REVIEW_SELECT =
  "id, campground_id, rating, body, author_display_name, created_at, updated_at, edited_at" as const;

type ReviewRow = {
  id: string;
  campground_id: string;
  rating: number;
  body: string | null;
  author_display_name: string | null;
  created_at: string;
  updated_at: string;
  edited_at: string | null;
};

function toReview(row: ReviewRow): CampgroundReview {
  return {
    id: row.id,
    campgroundId: row.campground_id,
    rating: Number(row.rating),
    body: row.body,
    authorDisplayName: row.author_display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    editedAt: row.edited_at,
  };
}

/**
 * Caller's own reviews for a park (edit form).
 * Ids via SECURITY DEFINER RPC (no user_id grant); rows via select_own (#103).
 */
export async function getMyCampgroundReviewsForCampground(
  campgroundId: string,
): Promise<ActionResult<CampgroundReview[]>> {
  try {
    const supabase = await createClient();

    const { data: reviewIds, error: idsError } = await supabase.rpc(
      "my_campground_review_ids",
      { p_campground_id: campgroundId },
    );
    if (idsError) {
      return mapPostgrestError(idsError);
    }

    const ids = ((reviewIds as string[] | null) ?? []).filter(
      (id): id is string => typeof id === "string",
    );
    if (ids.length === 0) {
      return resultSuccess([]);
    }

    const result = await handleDbResponse(
      supabase
        .from("campground_reviews")
        .select(OWN_REVIEW_SELECT)
        .in("id", ids)
        .order("created_at", { ascending: false }),
    );

    if (!result.success) {
      return result;
    }

    return resultSuccess((result.data as ReviewRow[]).map(toReview));
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
