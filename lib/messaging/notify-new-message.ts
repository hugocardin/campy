import { requestMessageAlertEmail } from "@/lib/messaging/request-message-alert-email";
import { isUuid } from "@/lib/is-uuid";
export type NotifyNewMessageDeps = {
  requestAlert?: typeof requestMessageAlertEmail;
  resolveLatestMessageId?: (
    threadId: string,
    senderUserId: string,
  ) => Promise<string | null>;
  notifyInApp?: (input: {
    messageId: string;
    threadId: string;
    senderUserId: string;
  }) => Promise<void>;
};

async function defaultResolveLatestMessageId(
  threadId: string,
  senderUserId: string,
): Promise<string | null> {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("messages")
    .select("id")
    .eq("thread_id", threadId)
    .eq("sender_user_id", senderUserId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[messaging] latest message lookup failed", {
      threadId,
      senderUserId,
      error,
    });
    return null;
  }
  return typeof data?.id === "string" && isUuid(data.id) ? data.id : null;
}

/**
 * After a message is stored: email the other party.
 * Never throws — sending must succeed even if mail fails.
 * Recipient locale comes from the recipient profile, not the sender UI.
 */
export async function notifyNewMessage(input: {
  messageId?: string | null;
  threadId?: string | null;
  senderUserId?: string | null;
  deps?: NotifyNewMessageDeps;
}): Promise<void> {
  const requestAlert = input.deps?.requestAlert ?? requestMessageAlertEmail;
  const resolveLatest =
    input.deps?.resolveLatestMessageId ?? defaultResolveLatestMessageId;

  try {
    let messageId =
      typeof input.messageId === "string" && isUuid(input.messageId)
        ? input.messageId
        : null;
    const threadId =
      typeof input.threadId === "string" && isUuid(input.threadId)
        ? input.threadId
        : null;
    const senderUserId =
      typeof input.senderUserId === "string" && isUuid(input.senderUserId)
        ? input.senderUserId
        : null;
    if (!messageId && threadId && senderUserId) {
      messageId = await resolveLatest(threadId, senderUserId);
    }
    if (!messageId) {
      console.warn("[messaging] message alert skipped: no message id", {
        threadId,
        senderUserId,
      });
      return;
    }

    const notifyInApp =
      input.deps?.notifyInApp ??
      (input.deps?.requestAlert
        ? null
        : async (payload: {
            messageId: string;
            threadId: string;
            senderUserId: string;
          }) => {
            const { notifyNewMessageEvent } = await import(
              "@/lib/notifications/events"
            );
            await notifyNewMessageEvent(payload);
          });
    if (notifyInApp && senderUserId) {
      let resolvedThreadId = threadId;
      if (!resolvedThreadId) {
        try {
          const { getSupabaseAdmin } = await import(
            "@/lib/supabase/admin_server"
          );
          const admin = getSupabaseAdmin();
          const { data } = await admin
            .from("messages")
            .select("thread_id")
            .eq("id", messageId)
            .maybeSingle();
          if (typeof data?.thread_id === "string" && isUuid(data.thread_id)) {
            resolvedThreadId = data.thread_id;
          }
        } catch (err) {
          console.error("[messaging] thread lookup for notification failed", {
            messageId,
            err,
          });
        }
      }
      if (resolvedThreadId) {
        await notifyInApp({
          messageId,
          threadId: resolvedThreadId,
          senderUserId,
        });
      }
    }

    await requestAlert({ messageId });
  } catch (err) {
    console.error("[messaging] message alert threw", {
      messageId: input.messageId ?? null,
      threadId: input.threadId ?? null,
      senderUserId: input.senderUserId ?? null,
      err,
    });
  }
}
