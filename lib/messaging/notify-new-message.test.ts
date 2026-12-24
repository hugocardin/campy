import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { notifyNewMessage } from "./notify-new-message";

describe("notifyNewMessage", () => {
  const messageId = "55555555-5555-4555-8555-555555555555";
  const threadId = "11111111-1111-4111-8111-111111111111";

  it("invokes the alert for a known message id", async () => {
    let called: { messageId: string; locale?: string | null } | null = null;
    await notifyNewMessage({
      messageId,
      locale: "fr",
      deps: {
        requestAlert: async (input) => {
          called = input;
          return { ok: true, messageId: input.messageId };
        },
      },
    });
    assert.deepEqual(called, { messageId, locale: "fr" });
  });

  it("resolves the latest message after a thread start", async () => {
    let requested: string | null = null;
    await notifyNewMessage({
      threadId,
      deps: {
        resolveLatestMessageId: async () => messageId,
        requestAlert: async (input) => {
          requested = input.messageId;
          return { ok: true, messageId: input.messageId };
        },
      },
    });
    assert.equal(requested, messageId);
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
