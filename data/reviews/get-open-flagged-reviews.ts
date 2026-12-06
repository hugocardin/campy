import "server-only";

import type {
  FlaggedReviewGroup,
  OpenFlaggedReviewsPage,
  OpenReviewFlag,
} from "@/entities/flagged-review";
import { OPEN_FLAGGED_REVIEWS_PAGE_LIMIT } from "@/lib/campground-reviews";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

type FlagJson = {
  id?: unknown;
  reason?: unknown;
  isOwnerFlag?: unknown;
  createdAt?: unknown;
  source?: unknown;
};

type ListRow = {
  review_id: string;
  campground_id: string;
  campground_name: string;
  rating: number;
  body: string | null;
  author_display_name: string | null;
  review_created_at: string;
  hidden_at: string | null;
  flag_count: number;
  has_owner_flag: boolean;
  latest_flag_at: string;
  flags: FlagJson[] | null;
  has_more?: boolean;
};

function toOpenFlag(raw: FlagJson): OpenReviewFlag | null {
  const id = typeof raw.id === "string" ? raw.id : "";
  const reason = typeof raw.reason === "string" ? raw.reason : "";
  const createdAt =
    typeof raw.createdAt === "string" ? raw.createdAt : "";
  if (!isUuid(id) || !reason || !createdAt) {
    return null;
  }
  return {
    id,
    reason,
    isOwnerFlag: raw.isOwnerFlag === true,
    createdAt,
    source:
      raw.source === "owner_hide_audit" ? "owner_hide_audit" : "report",
  };
}

function toGroup(row: ListRow): FlaggedReviewGroup | null {
  if (!isUuid(row.review_id) || !isUuid(row.campground_id)) {
    return null;
  }
  const flags = (row.flags ?? [])
    .map(toOpenFlag)
    .filter((f): f is OpenReviewFlag => f !== null);

  return {
    reviewId: row.review_id,
    campgroundId: row.campground_id,
    campgroundName: row.campground_name ?? "",
    rating: Number(row.rating),
    body: row.body,
    authorDisplayName: row.author_display_name,
    reviewCreatedAt: row.review_created_at,
    hiddenAt: row.hidden_at,
    flagCount: Number(row.flag_count) || flags.length,
    hasOwnerFlag: row.has_owner_flag === true,
    latestFlagAt: row.latest_flag_at,
    flags,
  };
}

/**
 * Open review flags grouped by review for admin / platform_admin (L2.4).
 */
export const getOpenFlaggedReviews = cache(
  async (): Promise<ActionResult<OpenFlaggedReviewsPage>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc(
        "list_open_flagged_campground_reviews",
        { p_limit: OPEN_FLAGGED_REVIEWS_PAGE_LIMIT },
      );

      if (error) {
        return mapPostgrestError(error);
      }

      const rows = (data ?? []) as ListRow[];
      const groups = rows
        .map(toGroup)
        .filter((g): g is FlaggedReviewGroup => g !== null);
      const hasMore = rows.some((row) => row.has_more === true);

      return resultSuccess({ groups, hasMore });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
