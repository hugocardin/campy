import "server-only";

import {
  MESSAGE_THREAD_PAGE_LIMIT,
  MESSAGE_THREAD_RPC_FETCH,
  parseMessageThreadHeader,
  parseMessageThreadMessage,
  takeMessagePage,
  type MessageThreadHeader,
  type MessageThreadMessage,
  type MessageThreadPage,
} from "@/lib/messaging";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type MessageThreadView = {
  header: MessageThreadHeader;
  messages: MessageThreadMessage[];
  hasOlder: boolean;
  olderCursor: { createdAt: string; id: string } | null;
};

function parseMessageRows(data: unknown): MessageThreadMessage[] | null {
  const rawMessages = Array.isArray(data) ? data : [];
  const messages: MessageThreadMessage[] = [];
  for (const raw of rawMessages) {
    const row = parseMessageThreadMessage(raw);
    if (!row) return null;
    messages.push(row);
  }
  return messages;
}

export async function getMessageThread(
  threadId: string,
): Promise<ActionResult<MessageThreadView>> {
  try {
    const supabase = await createClient();
    const headerResult = await supabase.rpc("get_message_thread", {
      p_thread_id: threadId,
    });
    if (headerResult.error) {
      return mapPostgrestError(headerResult.error);
    }
    const headerRows = Array.isArray(headerResult.data) ? headerResult.data : [];
    const header = parseMessageThreadHeader(headerRows[0]);
    if (!header) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }

    const messagesResult = await supabase.rpc("list_message_thread_messages", {
      p_thread_id: threadId,
      p_after_created_at: null,
      p_after_id: null,
      p_before_created_at: null,
      p_before_id: null,
      p_limit: MESSAGE_THREAD_RPC_FETCH,
    });
    if (messagesResult.error) {
      return mapPostgrestError(messagesResult.error);
    }
    const parsed = parseMessageRows(messagesResult.data);
    if (!parsed) {
      return handleUnexpectedError(
        new Error("getMessageThread: unparseable message"),
      );
    }
    const page = takeMessagePage(parsed, MESSAGE_THREAD_PAGE_LIMIT);

    return resultSuccess({
      header,
      messages: page.messages,
      hasOlder: page.hasMore,
      olderCursor: page.nextCursor,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function listMessageThreadMessagesAfter(
  threadId: string,
  afterCreatedAt: string | null,
  afterId: string | null,
): Promise<ActionResult<MessageThreadMessage[]>> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("list_message_thread_messages", {
      p_thread_id: threadId,
      p_after_created_at: afterCreatedAt,
      p_after_id: afterId,
    });
    if (error) {
      return mapPostgrestError(error);
    }
    const parsed = parseMessageRows(data);
    if (!parsed) {
      return handleUnexpectedError(
        new Error("listMessageThreadMessagesAfter: unparseable message"),
      );
    }
    return resultSuccess(parsed);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function listOlderMessageThreadMessages(
  threadId: string,
  beforeCreatedAt: unknown,
  beforeId: unknown,
): Promise<ActionResult<MessageThreadPage>> {
  try {
    if (typeof threadId !== "string" || !isUuid(threadId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "threadId",
      });
    }
    if (
      typeof beforeCreatedAt !== "string" ||
      beforeCreatedAt.trim() === "" ||
      typeof beforeId !== "string" ||
      !isUuid(beforeId)
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("list_message_thread_messages", {
      p_thread_id: threadId,
      p_before_created_at: beforeCreatedAt,
      p_before_id: beforeId,
      p_limit: MESSAGE_THREAD_RPC_FETCH,
    });
    if (error) {
      return mapPostgrestError(error);
    }
    const parsed = parseMessageRows(data);
    if (!parsed) {
      return handleUnexpectedError(
        new Error("listOlderMessageThreadMessages: unparseable message"),
      );
    }
    return resultSuccess(takeMessagePage(parsed, MESSAGE_THREAD_PAGE_LIMIT));
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
