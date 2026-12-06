"use server";

import { parseBookmarkIntent } from "@/lib/bookmarks";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  handleDbResponse,
  handleDbSingle,
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type SetBookmarkResult = ActionResult<{ bookmarked: boolean }>;

/**
 * Idempotent save/unsave for the signed-in guest (B6 #100).
 * Intent is explicit (`bookmarked`); add requires an active park
 * (`v_campgrounds` + RLS); remove works even if the park is inactive.
 */
export async function setCampgroundBookmarkAction(
  campgroundId: string,
  bookmarked: boolean,
): Promise<SetBookmarkResult> {
  try {
    if (!isUuid(campgroundId)) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const intent = parseBookmarkIntent(bookmarked);
    if (intent == null) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "bookmarked",
      });
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    if (!intent) {
      // Unsave: no active-park gate — inactive bookmarks must be removable.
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
      revalidateLocalizedPath(routes.profileBookmarks());
      return resultSuccess({ bookmarked: false });
    }

    // Save: only parks the guest can see (active via view). RLS also enforces.
    const park = await handleDbSingle(
      supabase.from("v_campgrounds").select("id").eq("id", campgroundId).single(),
    );
    if (!park.success) {
      return park;
    }

    const { error } = await supabase.from("campground_bookmarks").upsert(
      { user_id: user.id, campground_id: campgroundId },
      { onConflict: "user_id,campground_id", ignoreDuplicates: true },
    );
    if (error) {
      return mapPostgrestError(error);
    }

    revalidateLocalizedPath(routes.profileBookmarks());
    return resultSuccess({ bookmarked: true });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
