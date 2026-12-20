import "server-only";

import { chunkIds } from "@/lib/search-card-summary";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

const BOOKMARK_ID_CHUNK = 80;

/**
 * Bookmark ids for the given parks. Read failure → `null` so cards disable
 * save instead of treating every park as unsaved.
 */
export async function getBookmarkedCampgroundIds(
  userId: string,
  campgroundIds: readonly string[],
): Promise<Set<string> | null> {
  if (campgroundIds.length === 0) return new Set();
  try {
    const supabase = await createClient();
    const found = new Set<string>();
    for (const chunk of chunkIds(campgroundIds, BOOKMARK_ID_CHUNK)) {
      const result = await handleDbResponse(
        supabase
          .from("campground_bookmarks")
          .select("campground_id")
          .eq("user_id", userId)
          .in("campground_id", chunk),
      );
      if (!result.success) return null;
      for (const row of result.data as { campground_id: string }[]) {
        if (row.campground_id) found.add(row.campground_id);
      }
    }
    return found;
  } catch (err) {
    handleUnexpectedError(err);
    return null;
  }
}
