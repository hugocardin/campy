import "server-only";

import {
  MESSAGE_INBOX_PAGE_LIMIT,
  MESSAGE_INBOX_RPC_FETCH,
  parseGuestMessageThread,
  takeInboxPage,
  type GuestMessageThread,
  type MessageInboxCursor,
  type MessageInboxPage,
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

function parseGuestInboxRows(
  data: unknown,
): GuestMessageThread[] | null {
  const rows = Array.isArray(data) ? data : [];
  const parsed: GuestMessageThread[] = [];
  for (const raw of rows) {
    const row = parseGuestMessageThread(raw);
    if (!row) return null;
    parsed.push(row);
  }
  return parsed;
}

export async function listMyMessageThreads(
  cursor: MessageInboxCursor | null = null,
): Promise<ActionResult<MessageInboxPage<GuestMessageThread>>> {
  try {
    if (cursor && !isUuid(cursor.id)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("list_my_message_threads", {
      p_before_last_message_at: cursor?.lastMessageAt ?? null,
      p_before_id: cursor?.id ?? null,
      p_limit: MESSAGE_INBOX_RPC_FETCH,
    });
    if (error) {
      return handleUnexpectedError(error);
    }
    const parsed = parseGuestInboxRows(data);
    if (!parsed) {
      return handleUnexpectedError(
        new Error("listMyMessageThreads: unparseable row"),
      );
    }
    return resultSuccess(takeInboxPage(parsed, MESSAGE_INBOX_PAGE_LIMIT));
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
