import "server-only";

import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

/**
 * Whether `userId` has bookmarked this campground.
 * Read failure → `null` (UI should disable / stay neutral — not "Save").
 */
export async function isCampgroundBookmarked(
  campgroundId: string,
  userId: string,
): Promise<boolean | null> {
  try {
    const supabase = await createClient();

    const result = await handleDbResponse(
      supabase
        .from("campground_bookmarks")
        .select("campground_id")
        .eq("user_id", userId)
        .eq("campground_id", campgroundId)
        .limit(1),
    );

    if (!result.success) return null;
    return result.data.length > 0;
  } catch (err) {
    handleUnexpectedError(err);
    return null;
  }
}
