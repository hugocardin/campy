import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { requestMessageAlertEmail } from "./request-message-alert-email";

describe("requestMessageAlertEmail", () => {
  const messageId = "55555555-5555-4555-8555-555555555555";

  it("returns ok when the function reports success", async () => {
    const result = await requestMessageAlertEmail({
      messageId,
      locale: "en",
      invoke: async () => ({
        data: { ok: true, message_id: messageId, sent: 1 },
        error: null,
      }),
    });
    assert.deepEqual(result, { ok: true, messageId, sent: 1 });
  });

  it("passes through skipped opt-out", async () => {
    const result = await requestMessageAlertEmail({
      messageId,
      invoke: async () => ({
        data: { ok: true, skipped: "no_recipients" },
        error: null,
      }),
    });
    assert.deepEqual(result, {
      ok: true,
      messageId,
      skipped: "no_recipients",
    });
  });

  it("maps invoke transport errors without throwing", async () => {
    const result = await requestMessageAlertEmail({
      messageId,
      invoke: async () => ({
        data: null,
        error: { message: "FunctionsFetchError", name: "FunctionsFetchError" },
      }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "FunctionsFetchError");
      assert.equal(result.messageId, messageId);
      assert.equal(result.retryable, true);
    }
  });

  it("parses FunctionsHttpError JSON body for missing Resend", async () => {
    const response = new Response(
      JSON.stringify({
        ok: false,
        error: "resend_not_configured",
        retryable: true,
      }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
    const result = await requestMessageAlertEmail({
      messageId,
      invoke: async () => ({
        data: null,
        error: new FunctionsHttpError(response),
      }),
    });
    assert.deepEqual(result, {
      ok: false,
      error: "resend_not_configured",
      messageId,
      status: 503,
      retryable: true,
    });
  });

  it("swallows unexpected throws", async () => {
    const result = await requestMessageAlertEmail({
      messageId,
      invoke: async () => {
        throw new Error("boom");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "boom");
  });
});
