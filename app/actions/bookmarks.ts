"use server";

import { parseBookmarkIntent, planBookmarkWrite } from "@/lib/bookmarks";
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
 * Branching lives in `planBookmarkWrite` (unit-tested).
 */
export async function setCampgroundBookmarkAction(
  campgroundId: string,
  bookmarked: boolean,
): Promise<SetBookmarkResult> {
  try {
    const intent = parseBookmarkIntent(bookmarked);
    const idValid = isUuid(campgroundId);

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    // Unsave does not need a park lookup — pass parkActive=false.
    // Save looks up activity first, then plans.
    let parkActive = false;
    let parkLookup: ActionResult<{ id: string }> | null = null;
    if (idValid && intent === true && user) {
      parkLookup = await handleDbSingle(
        supabase
          .from("v_campgrounds")
          .select("id")
          .eq("id", campgroundId)
          .single(),
      );
      parkActive = parkLookup.success;
    }

    const plan = planBookmarkWrite({
      campgroundIdValid: idValid,
      intent,
      userId: user?.id ?? null,
      parkActive,
    });

    if (plan.kind === "reject") {
      switch (plan.reason) {
        case "invalid_id":
        case "park_inactive":
          return parkLookup && !parkLookup.success
            ? parkLookup
            : resultError(DbErrorCode.DB_NOT_FOUND);
        case "invalid_intent":
          return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
            field: "bookmarked",
          });
        case "unauthenticated":
          return resultError(DbErrorCode.DB_SESSION_EXPIRED);
      }
    }

    if (plan.kind === "delete") {
      const del = await handleDbResponse(
        supabase
          .from("campground_bookmarks")
          .delete()
          .eq("user_id", plan.userId)
          .eq("campground_id", campgroundId)
          .select("campground_id"),
      );
      if (!del.success) {
        return del;
      }
      revalidateLocalizedPath(routes.profileBookmarks());
      return resultSuccess({ bookmarked: false });
    }

    // upsert — idempotent via ignoreDuplicates
    const { error } = await supabase.from("campground_bookmarks").upsert(
      { user_id: plan.userId, campground_id: campgroundId },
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
