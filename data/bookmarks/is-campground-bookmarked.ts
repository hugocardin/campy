import "server-only";

import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

/**
 * Whether the signed-in user has bookmarked this campground.
 * Unsigned / unreadable → false (detail page still renders).
 */
export async function isCampgroundBookmarked(
  campgroundId: string,
): Promise<boolean> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return false;

    const result = await handleDbResponse(
      supabase
        .from("campground_bookmarks")
        .select("campground_id")
        .eq("user_id", user.id)
        .eq("campground_id", campgroundId)
        .limit(1),
    );

    if (!result.success) return false;
    return result.data.length > 0;
  } catch (err) {
    handleUnexpectedError(err);
    return false;
  }
}
