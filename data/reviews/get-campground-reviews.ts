import "server-only";

import type { CampgroundReview } from "@/entities/campground-review";
import {
  CAMPGROUND_REVIEWS_PAGE_LIMIT,
  CAMPGROUND_REVIEWS_RPC_LIMIT_MAX,
  clampReviewPageLimit,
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
  handleDbResponse,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";
import { applyCanHideRpcResult } from "./can-hide-map";
import { REVIEW_SELECT, toReview, type ReviewRow } from "./review-row";

export type { CampgroundReviewsPage };

export type GetCampgroundReviewsOptions = {
  /** When true, pages include hidden rows visible to moderators via RLS. */
  includeModeratorHidden?: boolean;
};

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

  const pageLimit = clampReviewPageLimit(limit);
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
 * Moderator pages: direct table SELECT (RLS exposes hidden rows) with the
 * same (created_at DESC, id DESC) keyset as the public RPC.
 * Always filters `booking_confirmed` so cancelled-booking reviews stay out.
 */
async function fetchModeratorReviewsPage(
  campgroundId: string,
  limit: number,
  cursor: ReviewListCursor | null,
): Promise<ActionResult<CampgroundReviewsPage & { reviews: CampgroundReview[] }>> {
  if (!isUuid(campgroundId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "campground_id",
    });
  }

  const pageLimit = clampReviewPageLimit(limit);
  const fetchLimit = Math.min(pageLimit + 1, CAMPGROUND_REVIEWS_RPC_LIMIT_MAX);

  const supabase = await createClient();
  let query = supabase
    .from("campground_reviews")
    .select(REVIEW_SELECT)
    .eq("campground_id", campgroundId)
    .eq("booking_confirmed", true)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(fetchLimit);

  if (cursor) {
    // (created_at, id) < (cursor) in DESC page order. Quote timestamptz for PostgREST.
    const ts = `"${cursor.createdAt.replaceAll('"', "")}"`;
    query = query.or(
      `created_at.lt.${ts},and(created_at.eq.${ts},id.lt.${cursor.id})`,
    );
  }

  const result = await handleDbResponse(query);

  if (!result.success) {
    return result;
  }

  const reviews = await attachModerationCaps(
    supabase,
    (result.data as ReviewRow[]).map(toReview),
  );
  return resultSuccess(takeReviewListPage(reviews, pageLimit));
}

/**
 * Batch-fill `canUnhide` / `canHide` via DEFINER RPCs (no `hidden_by` /
 * `elevated_unhide_at` column grants). Parallel: disjoint id sets.
 */
async function attachModerationCaps(
  supabase: Awaited<ReturnType<typeof createClient>>,
  reviews: CampgroundReview[],
): Promise<CampgroundReview[]> {
  const [withUnhide, withHide] = await Promise.all([
    attachCanUnhide(supabase, reviews),
    attachCanHide(supabase, reviews),
  ]);
  return withUnhide.map((r, i) => ({
    ...r,
    canHide: withHide[i]!.canHide,
  }));
}

/**
 * Batch-fill `canUnhide` via DEFINER RPC (no `hidden_by` column grant).
 */
async function attachCanUnhide(
  supabase: Awaited<ReturnType<typeof createClient>>,
  reviews: CampgroundReview[],
): Promise<CampgroundReview[]> {
  const hiddenIds = reviews
    .filter((r) => r.hiddenAt != null)
    .map((r) => r.id);
  if (hiddenIds.length === 0) {
    return reviews.map((r) =>
      r.hiddenAt != null ? r : { ...r, canUnhide: false },
    );
  }

  const { data, error } = await supabase.rpc("campground_reviews_can_unhide", {
    p_review_ids: hiddenIds,
  });
  if (error) {
    // Fail soft: leave canUnhide undefined so UI can still show Unhide;
    // RPC refusal maps to DB_REVIEW_CANNOT_UNHIDE /
    // DB_REVIEW_CANNOT_UNHIDE_ELEVATED (generic t_errors).
    console.warn("[reviews] campground_reviews_can_unhide failed", {
      code: error.code,
      message: error.message,
    });
    return reviews;
  }

  const byId = new Map<string, boolean>();
  for (const row of (data ?? []) as {
    review_id: string;
    can_unhide: boolean;
  }[]) {
    byId.set(row.review_id, row.can_unhide === true);
  }

  return reviews.map((r) => {
    if (r.hiddenAt == null) {
      return { ...r, canUnhide: false };
    }
    return { ...r, canUnhide: byId.get(r.id) === true };
  });
}

/**
 * Batch-fill `canHide` via DEFINER RPC (no `elevated_unhide_at` grant).
 */
async function attachCanHide(
  supabase: Awaited<ReturnType<typeof createClient>>,
  reviews: CampgroundReview[],
): Promise<CampgroundReview[]> {
  const visibleIds = reviews
    .filter((r) => r.hiddenAt == null)
    .map((r) => r.id);
  if (visibleIds.length === 0) {
    return applyCanHideRpcResult(reviews, []);
  }

  const { data, error } = await supabase.rpc("campground_reviews_can_hide", {
    p_review_ids: visibleIds,
  });
  if (error) {
    // Fail soft: leave canHide undefined so UI can still show Hide;
    // RPC refusal still maps at submit via cannot_hide_elevated_unhide.
    console.warn("[reviews] campground_reviews_can_hide failed", {
      code: error.code,
      message: error.message,
    });
    return applyCanHideRpcResult(reviews, null);
  }

  return applyCanHideRpcResult(
    reviews,
    (data ?? []) as { review_id: string; can_hide: boolean }[],
  );
}

/**
 * First page of reviews for a park (newest first).
 * Default: public RPC (`hidden_at IS NULL AND booking_confirmed`).
 * With `includeModeratorHidden`: table path so moderators see hidden rows.
 * Use {@link loadMoreCampgroundReviews} for subsequent keyset pages (#103/#114).
 */
export const getCampgroundReviews = cache(
  async (
    campgroundId: string,
    limit = CAMPGROUND_REVIEWS_PAGE_LIMIT,
    options: GetCampgroundReviewsOptions = {},
  ): Promise<
    ActionResult<CampgroundReviewsPage & { reviews: CampgroundReview[] }>
  > => {
    try {
      if (options.includeModeratorHidden) {
        return await fetchModeratorReviewsPage(campgroundId, limit, null);
      }
      return await fetchPublicReviewsPage(campgroundId, limit, null);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);

export type LoadMoreCampgroundReviewsOptions = {
  /** Keep moderator table path + canUnhide/canHide on later pages (#115/#126). */
  includeModeratorHidden?: boolean;
};

/**
 * Next keyset page after `cursor` (created_at, id). Not cached.
 * Public: RPC (hidden excluded). Moderator: table path + attachModerationCaps.
 */
export async function loadMoreCampgroundReviews(
  campgroundId: string,
  cursor: { createdAt: unknown; id: unknown },
  limit = CAMPGROUND_REVIEWS_PAGE_LIMIT,
  options: LoadMoreCampgroundReviewsOptions = {},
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
    if (options.includeModeratorHidden) {
      return await fetchModeratorReviewsPage(
        campgroundId,
        limit,
        parsed.cursor,
      );
    }
    return await fetchPublicReviewsPage(campgroundId, limit, parsed.cursor);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
