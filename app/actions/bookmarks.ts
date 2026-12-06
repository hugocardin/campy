"use server";

import { ActionResult, DbErrorCode, resultError, resultSuccess } from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  handleDbResponse,
  handleDbSingle,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type ToggleBookmarkResult = ActionResult<{ bookmarked: boolean }>;

/**
 * Add or remove a campground bookmark for the signed-in guest (B6).
 * Requires an existing active park (`v_campgrounds`); own-row RLS on insert.
 */
export async function toggleCampgroundBookmarkAction(
  campgroundId: string,
): Promise<ToggleBookmarkResult> {
  try {
    if (!isUuid(campgroundId)) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    // Only allow bookmarking parks the guest can see (active via view).
    const park = await handleDbSingle(
      supabase.from("v_campgrounds").select("id").eq("id", campgroundId).single(),
    );
    if (!park.success) {
      return park;
    }

    const existing = await handleDbResponse(
      supabase
        .from("campground_bookmarks")
        .select("campground_id")
        .eq("user_id", user.id)
        .eq("campground_id", campgroundId)
        .limit(1),
    );
    if (!existing.success) {
      return existing;
    }

    const isBookmarked = existing.data.length > 0;

    if (isBookmarked) {
      const del = await handleDbResponse(
        supabase
          .from("campground_bookmarks")
          .delete()
          .eq("user_id", user.id)
          .eq("campground_id", campgroundId)
          .select("campground_id"),
      );
      if (!del.success) {
        return del;
      }
      revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
      revalidateLocalizedPath(routes.profileBookmarks());
      return resultSuccess({ bookmarked: false });
    }

    const ins = await handleDbSingle(
      supabase
        .from("campground_bookmarks")
        .insert({ user_id: user.id, campground_id: campgroundId })
        .select("campground_id")
        .single(),
    );
    if (!ins.success) {
      return ins;
    }

    revalidateLocalizedPath(routes.campgroundDetail(campgroundId));
    revalidateLocalizedPath(routes.profileBookmarks());
    return resultSuccess({ bookmarked: true });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
