import { requestMessageAlertEmail } from "@/lib/messaging/request-message-alert-email";
import { isUuid } from "@/lib/is-uuid";

export type NotifyNewMessageDeps = {
  requestAlert?: typeof requestMessageAlertEmail;
  resolveLatestMessageId?: (threadId: string) => Promise<string | null>;
};

async function defaultResolveLatestMessageId(
  threadId: string,
): Promise<string | null> {
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("messages")
    .select("id")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("[messaging] latest message lookup failed", {
      threadId,
      error,
    });
    return null;
  }
  return typeof data?.id === "string" && isUuid(data.id) ? data.id : null;
}

/**
 * After a message is stored: email the other party.
 * Never throws — sending must succeed even if mail fails.
 */
export async function notifyNewMessage(input: {
  messageId?: string | null;
  threadId?: string | null;
  locale?: string | null;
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
    if (!messageId && typeof input.threadId === "string" && isUuid(input.threadId)) {
      messageId = await resolveLatest(input.threadId);
    }
    if (!messageId) {
      console.warn("[messaging] message alert skipped: no message id", {
        threadId: input.threadId ?? null,
      });
      return;
    }

    await requestAlert({
      messageId,
      locale: input.locale,
    });
  } catch (err) {
    console.error("[messaging] message alert threw", {
      messageId: input.messageId ?? null,
      threadId: input.threadId ?? null,
      err,
    });
  }
}
