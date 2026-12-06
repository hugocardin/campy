import "server-only";

import type { CampgroundReview } from "@/entities/campground-review";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { toReview, type ReviewRow } from "./review-row";

/**
 * Caller's own reviews for a park (edit form).
 * One round-trip via SECURITY DEFINER RPC (no user_id grant) (#103).
 */
export async function getMyCampgroundReviewsForCampground(
  campgroundId: string,
): Promise<ActionResult<CampgroundReview[]>> {
  try {
    const supabase = await createClient();

    const { data, error } = await supabase.rpc("my_campground_reviews", {
      p_campground_id: campgroundId,
    });
    if (error) {
      return mapPostgrestError(error);
    }

    const rows = (data ?? []) as ReviewRow[];
    return resultSuccess(rows.map(toReview));
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
