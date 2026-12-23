/**
 * Guest ↔ park messaging helpers (#191 slice 1). No I/O.
 */

import { isUuid } from "@/lib/is-uuid";

export const MESSAGE_BODY_MAX = 4000;
export const MESSAGE_POLL_MS = 4000;
export const MESSAGE_PREVIEW_MAX = 140;

export type ParseMessageBodyReason = "required" | "too_long";

export type ParseMessageBodyResult =
  | { ok: true; body: string }
  | { ok: false; reason: ParseMessageBodyReason };

export function parseMessageBody(raw: unknown): ParseMessageBodyResult {
  if (typeof raw !== "string") {
    return { ok: false, reason: "required" };
  }
  const body = raw.trim();
  if (body.length === 0) {
    return { ok: false, reason: "required" };
  }
  if (body.length > MESSAGE_BODY_MAX) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, body };
}

export type GuestMessageThread = {
  id: string;
  campgroundId: string;
  campgroundName: string;
  bookingId: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unread: boolean;
  createdAt: string;
};

export type ParkMessageThread = {
  id: string;
  campgroundId: string;
  guestUserId: string;
  guestFullName: string | null;
  guestDeleted: boolean;
  bookingId: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unread: boolean;
  createdAt: string;
};

export type MessageThreadHeader = {
  id: string;
  campgroundId: string;
  campgroundName: string;
  guestUserId: string;
  guestFullName: string | null;
  guestDeleted: boolean;
  bookingId: string | null;
  viewerIsGuest: boolean;
  lastMessageAt: string | null;
  createdAt: string;
};

export type MessageThreadMessage = {
  id: string;
  threadId: string;
  senderUserId: string;
  senderIsGuest: boolean;
  body: string;
  createdAt: string;
};

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNullableString(value: unknown): string | null {
  if (value == null) return null;
  return typeof value === "string" ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function parseGuestMessageThread(raw: unknown): GuestMessageThread | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id);
  const campgroundId = asString(row.campground_id);
  const campgroundName = asString(row.campground_name);
  const createdAt = asString(row.created_at);
  const unread = asBoolean(row.unread);
  if (!id || !isUuid(id) || !campgroundId || !isUuid(campgroundId)) return null;
  if (!campgroundName || !createdAt || unread == null) return null;
  const bookingId = asNullableString(row.booking_id);
  if (bookingId != null && !isUuid(bookingId)) return null;
  return {
    id,
    campgroundId,
    campgroundName,
    bookingId,
    lastMessageAt: asNullableString(row.last_message_at),
    lastMessagePreview: asNullableString(row.last_message_preview),
    unread,
    createdAt,
  };
}

export function parseParkMessageThread(raw: unknown): ParkMessageThread | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id);
  const campgroundId = asString(row.campground_id);
  const guestUserId = asString(row.guest_user_id);
  const createdAt = asString(row.created_at);
  const unread = asBoolean(row.unread);
  const guestDeleted = asBoolean(row.guest_deleted);
  if (!id || !isUuid(id) || !campgroundId || !isUuid(campgroundId)) return null;
  if (!guestUserId || !isUuid(guestUserId) || !createdAt) return null;
  if (unread == null || guestDeleted == null) return null;
  const bookingId = asNullableString(row.booking_id);
  if (bookingId != null && !isUuid(bookingId)) return null;
  return {
    id,
    campgroundId,
    guestUserId,
    guestFullName: asNullableString(row.guest_full_name),
    guestDeleted,
    bookingId,
    lastMessageAt: asNullableString(row.last_message_at),
    lastMessagePreview: asNullableString(row.last_message_preview),
    unread,
    createdAt,
  };
}

export function parseMessageThreadHeader(
  raw: unknown,
): MessageThreadHeader | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id);
  const campgroundId = asString(row.campground_id);
  const campgroundName = asString(row.campground_name);
  const guestUserId = asString(row.guest_user_id);
  const createdAt = asString(row.created_at);
  const guestDeleted = asBoolean(row.guest_deleted);
  const viewerIsGuest = asBoolean(row.viewer_is_guest);
  if (!id || !isUuid(id) || !campgroundId || !isUuid(campgroundId)) return null;
  if (!campgroundName || !guestUserId || !isUuid(guestUserId) || !createdAt) {
    return null;
  }
  if (guestDeleted == null || viewerIsGuest == null) return null;
  const bookingId = asNullableString(row.booking_id);
  if (bookingId != null && !isUuid(bookingId)) return null;
  return {
    id,
    campgroundId,
    campgroundName,
    guestUserId,
    guestFullName: asNullableString(row.guest_full_name),
    guestDeleted,
    bookingId,
    viewerIsGuest,
    lastMessageAt: asNullableString(row.last_message_at),
    createdAt,
  };
}

export function parseMessageThreadMessage(
  raw: unknown,
): MessageThreadMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const id = asString(row.id);
  const threadId = asString(row.thread_id);
  const senderUserId = asString(row.sender_user_id);
  const body = asString(row.body);
  const createdAt = asString(row.created_at);
  const senderIsGuest = asBoolean(row.sender_is_guest);
  if (!id || !isUuid(id) || !threadId || !isUuid(threadId)) return null;
  if (!senderUserId || !isUuid(senderUserId) || !body || !createdAt) return null;
  if (senderIsGuest == null) return null;
  return {
    id,
    threadId,
    senderUserId,
    senderIsGuest,
    body,
    createdAt,
  };
}

export function mergeThreadMessages(
  current: MessageThreadMessage[],
  incoming: MessageThreadMessage[],
): MessageThreadMessage[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current.map((row) => row.id));
  const next = [...current];
  for (const row of incoming) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    next.push(row);
  }
  next.sort((a, b) => {
    const aMs = Date.parse(a.createdAt);
    const bMs = Date.parse(b.createdAt);
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      return aMs - bMs;
    }
    if (a.createdAt !== b.createdAt) {
      return a.createdAt < b.createdAt ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return next;
}

export function lastMessageCursor(
  messages: MessageThreadMessage[],
): { createdAt: string; id: string } | null {
  const last = messages[messages.length - 1];
  if (!last) return null;
  return { createdAt: last.createdAt, id: last.id };
}

export function guestComposeHref(input: {
  campgroundId: string;
  bookingId?: string | null;
}): string {
  const params = new URLSearchParams();
  params.set("campgroundId", input.campgroundId);
  if (input.bookingId) params.set("bookingId", input.bookingId);
  return `/profile/messages/new?${params.toString()}`;
}
