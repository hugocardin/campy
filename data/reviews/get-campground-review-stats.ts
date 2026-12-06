import "server-only";

import type { CampgroundReviewStats } from "@/entities/campground-review";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

type StatsRow = {
  campground_id: string;
  review_count: number;
  average_rating: number | string;
};

function toStats(row: StatsRow): CampgroundReviewStats {
  const average =
    typeof row.average_rating === "number"
      ? row.average_rating
      : Number(row.average_rating);
  return {
    campgroundId: row.campground_id,
    reviewCount: Number(row.review_count) || 0,
    averageRating: Number.isFinite(average) ? average : 0,
  };
}

/** Aggregate rating for a park; null when no reviews yet. */
export const getCampgroundReviewStats = cache(
  async (
    campgroundId: string,
  ): Promise<ActionResult<CampgroundReviewStats | null>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase
        .from("v_campground_review_stats")
        .select("campground_id, review_count, average_rating")
        .eq("campground_id", campgroundId)
        .maybeSingle();

      if (error) {
        return mapPostgrestError(error);
      }
      if (!data) {
        return resultSuccess(null);
      }

      return resultSuccess(toStats(data as StatsRow));
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
