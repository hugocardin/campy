import "server-only";

import {
  GUEST_CAMPGROUND_COLUMNS,
  toCampgroundDomain,
} from "@/data/campgrounds/get-campgrounds";
import type { CampgroundRow } from "@/data/campgrounds/to-campground-domain";
import type { Campground } from "@/entities/campground";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

type BookmarkJoinRow = {
  created_at: string;
  campground: CampgroundRow | CampgroundRow[] | null;
};

/**
 * Signed-in guest's saved active campgrounds (newest first).
 * Inactive / missing parks are skipped (join via `v_campgrounds`) — intentional:
 * the bookmark row stays so the park reappears if reactivated; guests can still
 * unsave via setCampgroundBookmarkAction (no active-park gate on delete).
 */
export async function getMyBookmarkedCampgrounds(
  userId: string,
): Promise<ActionResult<Campground[]>> {
  try {
    const supabase = await createClient();

    const result = await handleDbResponse(
      supabase
        .from("campground_bookmarks")
        .select(
          `
          created_at,
          campground:v_campgrounds ( ${GUEST_CAMPGROUND_COLUMNS} )
        `,
        )
        .eq("user_id", userId)
        .order("created_at", { ascending: false }),
    );

    if (!result.success) {
      return result;
    }

    const rows = result.data as unknown as BookmarkJoinRow[];
    const campgrounds: Campground[] = [];
    for (const row of rows) {
      const raw = Array.isArray(row.campground)
        ? row.campground[0]
        : row.campground;
      if (!raw) continue;
      campgrounds.push(toCampgroundDomain(raw));
    }

    return resultSuccess(campgrounds);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
