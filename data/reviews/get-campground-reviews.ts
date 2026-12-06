import "server-only";

import type { CampgroundReview } from "@/entities/campground-review";
import { CAMPGROUND_REVIEWS_PAGE_LIMIT } from "@/lib/campground-reviews";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";
import { REVIEW_SELECT, toReview, type ReviewRow } from "./review-row";

/** Recent public reviews for a park (newest first). RLS hides non-confirmed / hidden. */
export const getCampgroundReviews = cache(
  async (
    campgroundId: string,
    limit = CAMPGROUND_REVIEWS_PAGE_LIMIT,
  ): Promise<ActionResult<CampgroundReview[]>> => {
    try {
      const supabase = await createClient();
      const capped = Math.min(
        Math.max(1, Math.floor(limit) || CAMPGROUND_REVIEWS_PAGE_LIMIT),
        CAMPGROUND_REVIEWS_PAGE_LIMIT,
      );

      const result = await handleDbResponse(
        supabase
          .from("campground_reviews")
          .select(REVIEW_SELECT)
          .eq("campground_id", campgroundId)
          .order("created_at", { ascending: false })
          .limit(capped),
      );

      if (!result.success) {
        return result;
      }

      return resultSuccess((result.data as ReviewRow[]).map(toReview));
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
