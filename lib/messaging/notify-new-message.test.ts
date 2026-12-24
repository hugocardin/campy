import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { notifyNewMessage } from "./notify-new-message";

describe("notifyNewMessage", () => {
  const messageId = "55555555-5555-4555-8555-555555555555";
  const threadId = "11111111-1111-4111-8111-111111111111";
  const senderUserId = "22222222-2222-4222-8222-222222222222";

  it("invokes the alert for a known message id", async () => {
    let called: { messageId: string; locale?: string | null } | null = null;
    await notifyNewMessage({
      messageId,
      senderUserId,
      deps: {
        requestAlert: async (input) => {
          called = input;
          return { ok: true, messageId: input.messageId };
        },
      },
    });
    assert.deepEqual(called, { messageId });
  });

  it("resolves the sender's own latest message after a thread start", async () => {
    let requested: string | null = null;
    let lookup: { threadId: string; senderUserId: string } | null = null;
    await notifyNewMessage({
      threadId,
      senderUserId,
      deps: {
        resolveLatestMessageId: async (lookedUpThreadId, lookedUpSenderId) => {
          lookup = {
            threadId: lookedUpThreadId,
            senderUserId: lookedUpSenderId,
          };
          return messageId;
        },
        requestAlert: async (input) => {
          requested = input.messageId;
          return { ok: true, messageId: input.messageId };
        },
      },
    });
    assert.deepEqual(lookup, { threadId, senderUserId });
    assert.equal(requested, messageId);
  });

  it("skips thread lookup when senderUserId is missing", async () => {
    let resolved = false;
    let requested = false;
    await notifyNewMessage({
      threadId,
      deps: {
        resolveLatestMessageId: async () => {
          resolved = true;
          return messageId;
        },
        requestAlert: async (input) => {
          requested = true;
          return { ok: true, messageId: input.messageId };
        },
      },
    });
    assert.equal(resolved, false);
    assert.equal(requested, false);
  });

  it("does not throw when mail fails or the helper throws", async () => {
    await notifyNewMessage({
      messageId,
      deps: {
        requestAlert: async () => ({
          ok: false,
          error: "resend_not_configured",
          messageId,
          retryable: true,
        }),
      },
    });
    await notifyNewMessage({
      messageId,
      deps: {
        requestAlert: async () => {
          throw new Error("mail boom");
        },
      },
    });
  });
});
