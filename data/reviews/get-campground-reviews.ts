import "server-only";

import type { CampgroundReview } from "@/entities/campground-review";
import {
  CAMPGROUND_REVIEWS_PAGE_LIMIT,
  CAMPGROUND_REVIEWS_RPC_LIMIT_MAX,
  parseReviewListCursor,
  takeReviewListPage,
  type CampgroundReviewsPage,
  type ReviewListCursor,
} from "@/lib/campground-reviews";
import {
  ActionResult,
  CommonErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";
import { toReview, type ReviewRow } from "./review-row";

export type { CampgroundReviewsPage };

type ListRpcArgs = {
  p_campground_id: string;
  p_limit: number;
  p_after_created_at?: string;
  p_after_id?: string;
};

async function fetchPublicReviewsPage(
  campgroundId: string,
  limit: number,
  cursor: ReviewListCursor | null,
): Promise<ActionResult<CampgroundReviewsPage & { reviews: CampgroundReview[] }>> {
  if (!isUuid(campgroundId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground_id",
    });
  }

  const pageLimit = Math.min(
    Math.max(1, Math.floor(limit) || CAMPGROUND_REVIEWS_PAGE_LIMIT),
    CAMPGROUND_REVIEWS_PAGE_LIMIT,
  );
  const fetchLimit = Math.min(pageLimit + 1, CAMPGROUND_REVIEWS_RPC_LIMIT_MAX);

  const supabase = await createClient();
  const args: ListRpcArgs = {
    p_campground_id: campgroundId,
    p_limit: fetchLimit,
  };
  if (cursor) {
    args.p_after_created_at = cursor.createdAt;
    args.p_after_id = cursor.id;
  }

  const { data, error } = await supabase.rpc(
    "list_public_campground_reviews",
    args,
  );
  if (error) {
    return mapPostgrestError(error);
  }

  const reviews = ((data ?? []) as ReviewRow[]).map(toReview);
  return resultSuccess(takeReviewListPage(reviews, pageLimit));
}

/**
 * First page of public reviews for a park (newest first).
 * RLS + RPC hide non-confirmed / hidden. Use {@link loadMoreCampgroundReviews}
 * for subsequent keyset pages (#103).
 */
export const getCampgroundReviews = cache(
  async (
    campgroundId: string,
    limit = CAMPGROUND_REVIEWS_PAGE_LIMIT,
  ): Promise<
    ActionResult<CampgroundReviewsPage & { reviews: CampgroundReview[] }>
  > => {
    try {
      return await fetchPublicReviewsPage(campgroundId, limit, null);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);

/**
 * Next keyset page after `cursor` (created_at, id). Not cached — load-more
 * clicks must always hit the RPC.
 */
export async function loadMoreCampgroundReviews(
  campgroundId: string,
  cursor: { createdAt: unknown; id: unknown },
  limit = CAMPGROUND_REVIEWS_PAGE_LIMIT,
): Promise<
  ActionResult<CampgroundReviewsPage & { reviews: CampgroundReview[] }>
> {
  try {
    const parsed = parseReviewListCursor(cursor);
    if (!parsed.ok) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    return await fetchPublicReviewsPage(campgroundId, limit, parsed.cursor);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
