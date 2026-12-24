import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MESSAGE_BODY_MAX,
  appendInboxThreads,
  firstMessageCursor,
  guestComposeHref,
  lastMessageCursor,
  mergeThreadMessages,
  takeInboxPage,
  takeMessagePage,
  parseGuestMessageThread,
  parseMessageBody,
  parseMessageThreadHeader,
  parseMessageThreadMessage,
  parseParkMessageThread,
} from "./messaging";

const threadId = "11111111-1111-4111-8111-111111111111";
const parkId = "22222222-2222-4222-8222-222222222222";
const guestId = "33333333-3333-4333-8333-333333333333";
const bookingId = "44444444-4444-4444-8444-444444444444";
const messageId = "55555555-5555-4555-8555-555555555555";

describe("parseMessageBody", () => {
  it("trims and accepts a normal body", () => {
    assert.deepEqual(parseMessageBody("  Hello park  "), {
      ok: true,
      body: "Hello park",
    });
  });

  it("rejects empty and oversized bodies", () => {
    assert.deepEqual(parseMessageBody("   "), { ok: false, reason: "required" });
    assert.deepEqual(parseMessageBody(null), { ok: false, reason: "required" });
    assert.deepEqual(parseMessageBody("x".repeat(MESSAGE_BODY_MAX + 1)), {
      ok: false,
      reason: "too_long",
    });
  });
});

describe("message row parsers", () => {
  it("parses a guest inbox row", () => {
    const parsed = parseGuestMessageThread({
      id: threadId,
      campground_id: parkId,
      campground_name: "Emerald Lake",
      booking_id: bookingId,
      last_message_at: "2026-12-23T20:00:00Z",
      last_message_preview: "Hello",
      unread: true,
      created_at: "2026-12-23T19:00:00Z",
    });
    assert.equal(parsed?.bookingId, bookingId);
    assert.equal(parsed?.unread, true);
  });

  it("parses a park inbox row and hides a missing guest name", () => {
    const parsed = parseParkMessageThread({
      id: threadId,
      campground_id: parkId,
      guest_user_id: guestId,
      guest_full_name: null,
      guest_deleted: true,
      booking_id: null,
      last_message_at: null,
      last_message_preview: null,
      unread: false,
      created_at: "2026-12-23T19:00:00Z",
    });
    assert.equal(parsed?.guestDeleted, true);
    assert.equal(parsed?.guestFullName, null);
  });

  it("parses thread header and messages", () => {
    const header = parseMessageThreadHeader({
      id: threadId,
      campground_id: parkId,
      campground_name: "Emerald Lake",
      guest_user_id: guestId,
      guest_full_name: "Ada",
      guest_deleted: false,
      booking_id: null,
      viewer_is_guest: true,
      last_message_at: "2026-12-23T20:00:00Z",
      created_at: "2026-12-23T19:00:00Z",
    });
    assert.equal(header?.viewerIsGuest, true);

    const message = parseMessageThreadMessage({
      id: messageId,
      thread_id: threadId,
      sender_user_id: guestId,
      sender_is_guest: true,
      body: "Hello",
      created_at: "2026-12-23T20:00:00Z",
    });
    assert.equal(message?.senderIsGuest, true);
  });
});

describe("mergeThreadMessages", () => {
  it("appends unseen rows in created order", () => {
    const first = parseMessageThreadMessage({
      id: messageId,
      thread_id: threadId,
      sender_user_id: guestId,
      sender_is_guest: true,
      body: "Hello",
      created_at: "2026-12-23T20:00:00Z",
    });
    const second = parseMessageThreadMessage({
      id: "66666666-6666-4666-8666-666666666666",
      thread_id: threadId,
      sender_user_id: guestId,
      sender_is_guest: false,
      body: "Hi",
      created_at: "2026-12-23T20:01:00Z",
    });
    assert.ok(first && second);
    const merged = mergeThreadMessages([first], [first, second]);
    assert.equal(merged.length, 2);
    assert.deepEqual(lastMessageCursor(merged), {
      createdAt: second.createdAt,
      id: second.id,
    });
  });

  it("orders timestamps by instant, including fractional seconds", () => {
    const earlier = parseMessageThreadMessage({
      id: messageId,
      thread_id: threadId,
      sender_user_id: guestId,
      sender_is_guest: true,
      body: "Hello",
      created_at: "2026-12-23T20:00:00Z",
    });
    const later = parseMessageThreadMessage({
      id: "66666666-6666-4666-8666-666666666666",
      thread_id: threadId,
      sender_user_id: guestId,
      sender_is_guest: false,
      body: "Hi",
      created_at: "2026-12-23T20:00:00.123456+00:00",
    });
    assert.ok(earlier && later);
    const merged = mergeThreadMessages([later], [earlier]);
    assert.deepEqual(
      merged.map((row) => row.id),
      [earlier.id, later.id],
    );
  });
});

describe("inbox and thread pagination helpers", () => {
  it("detects hasMore on an inbox page and builds the next cursor", () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`,
      lastMessageAt: `2026-12-23T20:${String(59 - i).padStart(2, "0")}:00Z`,
    }));
    const page = takeInboxPage(rows, 25);
    assert.equal(page.threads.length, 25);
    assert.equal(page.hasMore, true);
    assert.deepEqual(page.nextCursor, {
      lastMessageAt: rows[24]!.lastMessageAt,
      id: rows[24]!.id,
    });
  });

  it("hides inbox hasMore at the end of the list, including ties", () => {
    const sameTs = "2026-12-23T20:00:00.123456Z";
    const newerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const olderId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const page = takeInboxPage(
      [
        { id: newerId, lastMessageAt: sameTs },
        { id: olderId, lastMessageAt: sameTs },
      ],
      25,
    );
    assert.equal(page.hasMore, false);
    assert.equal(page.nextCursor, null);
    const tied = takeInboxPage(
      [
        { id: newerId, lastMessageAt: sameTs },
        { id: olderId, lastMessageAt: sameTs },
        { id: threadId, lastMessageAt: "2026-12-22T20:00:00Z" },
      ],
      2,
    );
    assert.equal(tied.hasMore, true);
    assert.deepEqual(tied.nextCursor, {
      lastMessageAt: sameTs,
      id: olderId,
    });
  });

  it("appends inbox pages without duplicate thread ids", () => {
    const first = [{ id: threadId }, { id: parkId }];
    const next = appendInboxThreads(first, [{ id: parkId }, { id: guestId }]);
    assert.deepEqual(
      next.map((row) => row.id),
      [threadId, parkId, guestId],
    );
  });

  it("keeps the latest chronological messages and points the older cursor at the oldest kept row", () => {
    const rows = Array.from({ length: 51 }, (_, i) => {
      const parsed = parseMessageThreadMessage({
        id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`,
        thread_id: threadId,
        sender_user_id: guestId,
        sender_is_guest: true,
        body: `m${i}`,
        created_at: `2026-12-23T20:00:${String(i).padStart(2, "0")}Z`,
      });
      assert.ok(parsed);
      return parsed;
    });
    const page = takeMessagePage(rows, 50);
    assert.equal(page.messages.length, 50);
    assert.equal(page.hasMore, true);
    assert.equal(page.messages[0]?.body, "m1");
    assert.equal(page.messages[49]?.body, "m50");
    assert.deepEqual(page.nextCursor, firstMessageCursor(page.messages));
    const end = takeMessagePage(rows.slice(1), 50);
    assert.equal(end.hasMore, false);
    assert.equal(end.nextCursor, null);
  });
});

describe("guestComposeHref", () => {
  it("links park detail and booking starts", () => {
    assert.equal(
      guestComposeHref({ campgroundId: parkId }),
      `/profile/messages/new?campgroundId=${parkId}`,
    );
    assert.equal(
      guestComposeHref({ campgroundId: parkId, bookingId }),
      `/profile/messages/new?campgroundId=${parkId}&bookingId=${bookingId}`,
    );
  });
});
