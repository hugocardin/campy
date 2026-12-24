import "server-only";

import {
  MESSAGE_INBOX_PAGE_LIMIT,
  MESSAGE_INBOX_RPC_FETCH,
  parseParkMessageThread,
  takeInboxPage,
  type MessageInboxCursor,
  type MessageInboxPage,
  type ParkMessageThread,
} from "@/lib/messaging";
import {
  ActionResult,
  CommonErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

function parseParkInboxRows(data: unknown): ParkMessageThread[] | null {
  const rows = Array.isArray(data) ? data : [];
  const parsed: ParkMessageThread[] = [];
  for (const raw of rows) {
    const row = parseParkMessageThread(raw);
    if (!row) return null;
    parsed.push(row);
  }
  return parsed;
}

export async function listCampgroundMessageThreads(
  campgroundId: string,
  cursor: MessageInboxCursor | null = null,
): Promise<ActionResult<MessageInboxPage<ParkMessageThread>>> {
  try {
    if (!isUuid(campgroundId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campgroundId",
      });
    }
    if (cursor && !isUuid(cursor.id)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "list_campground_message_threads",
      {
        p_campground_id: campgroundId,
        p_before_last_message_at: cursor?.lastMessageAt ?? null,
        p_before_id: cursor?.id ?? null,
        p_limit: MESSAGE_INBOX_RPC_FETCH,
      },
    );
    if (error) {
      return handleUnexpectedError(error);
    }
    const parsed = parseParkInboxRows(data);
    if (!parsed) {
      return handleUnexpectedError(
        new Error("listCampgroundMessageThreads: unparseable row"),
      );
    }
    return resultSuccess(takeInboxPage(parsed, MESSAGE_INBOX_PAGE_LIMIT));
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
