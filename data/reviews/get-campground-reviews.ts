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

const REVIEW_SELECT =
  "id, campground_id, booking_id, user_id, rating, body, author_display_name, created_at, updated_at" as const;

type ReviewRow = {
  id: string;
  campground_id: string;
  booking_id: string;
  user_id: string;
  rating: number;
  body: string | null;
  author_display_name: string;
  created_at: string;
  updated_at: string;
};

function toReview(row: ReviewRow): CampgroundReview {
  return {
    id: row.id,
    campgroundId: row.campground_id,
    bookingId: row.booking_id,
    userId: row.user_id,
    rating: Number(row.rating),
    body: row.body,
    authorDisplayName: row.author_display_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Recent public reviews for a park (newest first). */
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
