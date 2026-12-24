"use server";

import { listCampgroundMessageThreads } from "@/data/messages/list-campground-message-threads";
import {
  listMessageThreadMessagesAfter,
  listOlderMessageThreadMessages,
} from "@/data/messages/get-message-thread";
import { listMyMessageThreads } from "@/data/messages/list-my-message-threads";
import {
  parseMessageBody,
  type GuestMessageThread,
  type MessageInboxPage,
  type MessageThreadMessage,
  type MessageThreadPage,
  type ParkMessageThread,
} from "@/lib/messaging";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { notifyNewMessage } from "@/lib/messaging/notify-new-message";
import { createClient } from "@/lib/supabase/server";
import type { PostgrestError } from "@supabase/supabase-js";
import { after } from "next/server";

function parseInboxBeforeLastMessageAt(
  value: unknown,
): { ok: true; value: string | null } | { ok: false } {
  if (value == null) return { ok: true, value: null };
  if (typeof value === "string" && value.trim() !== "") {
    return { ok: true, value };
  }
  return { ok: false };
}

function mapMessagingError(error: PostgrestError): ActionResult<never> {
  if (error.code === "22023") {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      reason: error.details ?? undefined,
    });
  }
  if (error.code === "22001") {
    return resultError(CommonErrorCode.COMMON_FIELD_TOO_LONG);
  }
  if (error.code === "P0002") {
    return resultError(DbErrorCode.DB_NOT_FOUND);
  }
  return mapPostgrestError(error);
}

function revalidateMessagingPaths(campgroundId?: string, threadId?: string) {
  revalidateLocalizedPath(routes.profileMessages());
  if (threadId) {
    revalidateLocalizedPath(routes.profileMessageThread(threadId));
  }
  if (campgroundId) {
    revalidateLocalizedPath(
      routes.platformAdmin.campgroundMessages(campgroundId),
    );
    if (threadId) {
      revalidateLocalizedPath(
        routes.platformAdmin.campgroundMessageThread(campgroundId, threadId),
      );
    }
  }
}

export async function startMessageThreadAction(input: {
  campgroundId: unknown;
  bookingId?: unknown;
  body: unknown;
}): Promise<ActionResult<{ threadId: string }>> {
  try {
    if (typeof input.campgroundId !== "string" || !isUuid(input.campgroundId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campgroundId",
      });
    }
    let bookingId: string | null = null;
    if (input.bookingId != null && input.bookingId !== "") {
      if (typeof input.bookingId !== "string" || !isUuid(input.bookingId)) {
        return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
          field: "bookingId",
        });
      }
      bookingId = input.bookingId;
    }
    const parsed = parseMessageBody(input.body);
    if (!parsed.ok) {
      return resultError(
        parsed.reason === "too_long"
          ? CommonErrorCode.COMMON_FIELD_TOO_LONG
          : CommonErrorCode.COMMON_MISSING_FIELD,
        { field: "body" },
      );
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    const { data, error } = await supabase.rpc("start_message_thread", {
      p_campground_id: input.campgroundId,
      p_booking_id: bookingId,
      p_body: parsed.body,
    });
    if (error) {
      return mapMessagingError(error);
    }
    if (typeof data !== "string" || !isUuid(data)) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    revalidateMessagingPaths(input.campgroundId, data);
    after(async () => {
      // Mail errors never fail the stored message.
      await notifyNewMessage({ threadId: data, senderUserId: user.id });
    });
    return resultSuccess({ threadId: data });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function postMessageAction(input: {
  threadId: unknown;
  campgroundId?: unknown;
  body: unknown;
}): Promise<ActionResult<{ messageId: string }>> {
  try {
    if (typeof input.threadId !== "string" || !isUuid(input.threadId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "threadId",
      });
    }
    const parsed = parseMessageBody(input.body);
    if (!parsed.ok) {
      return resultError(
        parsed.reason === "too_long"
          ? CommonErrorCode.COMMON_FIELD_TOO_LONG
          : CommonErrorCode.COMMON_MISSING_FIELD,
        { field: "body" },
      );
    }

    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    }

    const { data, error } = await supabase.rpc("post_message", {
      p_thread_id: input.threadId,
      p_body: parsed.body,
    });
    if (error) {
      return mapMessagingError(error);
    }
    if (typeof data !== "string" || !isUuid(data)) {
      return resultError(DbErrorCode.DB_UNHANDLED_DATABASE_ERROR);
    }

    const campgroundId =
      typeof input.campgroundId === "string" && isUuid(input.campgroundId)
        ? input.campgroundId
        : undefined;
    revalidateMessagingPaths(campgroundId, input.threadId);
    after(async () => {
      // Mail errors never fail the stored message.
      await notifyNewMessage({ messageId: data, senderUserId: user.id });
    });
    return resultSuccess({ messageId: data });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function markMessageThreadReadAction(input: {
  threadId: unknown;
  campgroundId?: unknown;
  readUpTo?: unknown;
}): Promise<ActionResult<void>> {
  try {
    if (typeof input.threadId !== "string" || !isUuid(input.threadId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "threadId",
      });
    }
    const readUpTo =
      typeof input.readUpTo === "string" && input.readUpTo.trim() !== ""
        ? input.readUpTo
        : null;
    const supabase = await createClient();
    const { error } = await supabase.rpc("mark_message_thread_read", {
      p_thread_id: input.threadId,
      p_read_up_to: readUpTo,
    });
    if (error) {
      return mapMessagingError(error);
    }
    const campgroundId =
      typeof input.campgroundId === "string" && isUuid(input.campgroundId)
        ? input.campgroundId
        : undefined;
    revalidateMessagingPaths(campgroundId, input.threadId);
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function pollMessageThreadAction(input: {
  threadId: unknown;
  afterCreatedAt?: unknown;
  afterId?: unknown;
}): Promise<ActionResult<MessageThreadMessage[]>> {
  try {
    if (typeof input.threadId !== "string" || !isUuid(input.threadId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "threadId",
      });
    }
    const afterCreatedAt =
      typeof input.afterCreatedAt === "string" ? input.afterCreatedAt : null;
    const afterId =
      typeof input.afterId === "string" && isUuid(input.afterId)
        ? input.afterId
        : null;
    return listMessageThreadMessagesAfter(
      input.threadId,
      afterCreatedAt,
      afterId,
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function loadMoreMyMessageThreadsAction(input: {
  beforeLastMessageAt?: unknown;
  beforeId?: unknown;
}): Promise<ActionResult<MessageInboxPage<GuestMessageThread>>> {
  try {
    if (typeof input.beforeId !== "string" || !isUuid(input.beforeId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    const beforeLastMessageAt = parseInboxBeforeLastMessageAt(
      input.beforeLastMessageAt,
    );
    if (!beforeLastMessageAt.ok) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    return listMyMessageThreads({
      lastMessageAt: beforeLastMessageAt.value,
      id: input.beforeId,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function loadMoreCampgroundMessageThreadsAction(input: {
  campgroundId?: unknown;
  beforeLastMessageAt?: unknown;
  beforeId?: unknown;
}): Promise<ActionResult<MessageInboxPage<ParkMessageThread>>> {
  try {
    if (
      typeof input.campgroundId !== "string" ||
      !isUuid(input.campgroundId)
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "campgroundId",
      });
    }
    if (typeof input.beforeId !== "string" || !isUuid(input.beforeId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    const beforeLastMessageAt = parseInboxBeforeLastMessageAt(
      input.beforeLastMessageAt,
    );
    if (!beforeLastMessageAt.ok) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "cursor",
      });
    }
    return listCampgroundMessageThreads(input.campgroundId, {
      lastMessageAt: beforeLastMessageAt.value,
      id: input.beforeId,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function loadOlderMessageThreadMessagesAction(input: {
  threadId?: unknown;
  beforeCreatedAt?: unknown;
  beforeId?: unknown;
}): Promise<ActionResult<MessageThreadPage>> {
  try {
    if (typeof input.threadId !== "string" || !isUuid(input.threadId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "threadId",
      });
    }
    return listOlderMessageThreadMessages(
      input.threadId,
      input.beforeCreatedAt,
      input.beforeId,
    );
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
