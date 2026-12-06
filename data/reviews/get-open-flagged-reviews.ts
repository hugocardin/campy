import "server-only";

import type {
  FlaggedReviewGroup,
  OpenFlaggedReviewsPage,
} from "@/entities/flagged-review";
import { OPEN_FLAGGED_REVIEWS_PAGE_LIMIT } from "@/lib/campground-reviews";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";
import { toGroup, type ListRow } from "./open-flagged-reviews-map";

/**
 * Open review flags grouped by review for admin / platform_admin (L2.4).
 * When a review is hidden with an open owner-hide audit, also includes
 * capped actioned source=report flags as read-only context (#103/#122).
 * Includes `hidden_by_role` (owner|elevated) for role-at-hide (#103d).
 * Best-effort for the current hide (#119 scoped owner unhide); exact
 * attribution tracked on #103 (actioned_at).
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
