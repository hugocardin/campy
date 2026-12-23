import "server-only";

import {
  parseGuestMessageThread,
  type GuestMessageThread,
} from "@/lib/messaging";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export async function listMyMessageThreads(): Promise<
  ActionResult<GuestMessageThread[]>
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("list_my_message_threads");
    if (error) {
      return handleUnexpectedError(error);
    }
    const rows = Array.isArray(data) ? data : [];
    const parsed: GuestMessageThread[] = [];
    for (const raw of rows) {
      const row = parseGuestMessageThread(raw);
      if (!row) {
        return handleUnexpectedError(
          new Error("listMyMessageThreads: unparseable row"),
        );
      }
      parsed.push(row);
    }
    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function countUnreadMyMessageThreads(): Promise<number> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "count_unread_my_message_threads",
    );
    if (error || typeof data !== "number") return 0;
    return data;
  } catch {
    return 0;
  }
}
