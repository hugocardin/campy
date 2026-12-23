import "server-only";

import {
  parseParkMessageThread,
  type ParkMessageThread,
} from "@/lib/messaging";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export async function listCampgroundMessageThreads(
  campgroundId: string,
): Promise<ActionResult<ParkMessageThread[]>> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "list_campground_message_threads",
      { p_campground_id: campgroundId },
    );
    if (error) {
      return handleUnexpectedError(error);
    }
    const rows = Array.isArray(data) ? data : [];
    const parsed: ParkMessageThread[] = [];
    for (const raw of rows) {
      const row = parseParkMessageThread(raw);
      if (!row) {
        return handleUnexpectedError(
          new Error("listCampgroundMessageThreads: unparseable row"),
        );
      }
      parsed.push(row);
    }
    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function countUnreadCampgroundMessageThreads(
  campgroundId: string,
): Promise<number> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "count_unread_campground_message_threads",
      { p_campground_id: campgroundId },
    );
    if (error || typeof data !== "number") return 0;
    return data;
  } catch {
    return 0;
  }
}
