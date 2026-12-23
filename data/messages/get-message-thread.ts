import "server-only";

import {
  parseMessageThreadHeader,
  parseMessageThreadMessage,
  type MessageThreadHeader,
  type MessageThreadMessage,
} from "@/lib/messaging";
import {
  ActionResult,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type MessageThreadView = {
  header: MessageThreadHeader;
  messages: MessageThreadMessage[];
};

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
    });
    if (messagesResult.error) {
      return mapPostgrestError(messagesResult.error);
    }
    const rawMessages = Array.isArray(messagesResult.data)
      ? messagesResult.data
      : [];
    const messages: MessageThreadMessage[] = [];
    for (const raw of rawMessages) {
      const row = parseMessageThreadMessage(raw);
      if (!row) {
        return handleUnexpectedError(
          new Error("getMessageThread: unparseable message"),
        );
      }
      messages.push(row);
    }

    return resultSuccess({ header, messages });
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
    const rawMessages = Array.isArray(data) ? data : [];
    const messages: MessageThreadMessage[] = [];
    for (const raw of rawMessages) {
      const row = parseMessageThreadMessage(raw);
      if (!row) {
        return handleUnexpectedError(
          new Error("listMessageThreadMessagesAfter: unparseable message"),
        );
      }
      messages.push(row);
    }
    return resultSuccess(messages);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
