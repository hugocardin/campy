import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { requestBookingConfirmationEmail } from "./request-confirmation-email";

describe("requestBookingConfirmationEmail", () => {
  const bookingId = "22222222-2222-4222-8222-222222222222";
  // Unit tests skip DB persist (server-only); production defaults to true.
  const noPersist = { persistOutcome: false as const };

  it("returns ok when function reports success", async () => {
    const result = await requestBookingConfirmationEmail({
      bookingId,
      locale: "en-CA",
      ...noPersist,
      invoke: async () => ({
        data: { ok: true, booking_id: bookingId },
        error: null,
      }),
    });
    assert.deepEqual(result, { ok: true, bookingId });
  });

  it("passes through skipped", async () => {
    const result = await requestBookingConfirmationEmail({
      bookingId,
      ...noPersist,
      invoke: async () => ({
        data: { ok: true, skipped: "already_sent" },
        error: null,
      }),
    });
    assert.deepEqual(result, {
      ok: true,
      bookingId,
      skipped: "already_sent",
    });
  });

  it("maps invoke transport errors without throwing", async () => {
    const result = await requestBookingConfirmationEmail({
      bookingId,
      ...noPersist,
      invoke: async () => ({
        data: null,
        error: { message: "FunctionsFetchError", name: "FunctionsFetchError" },
      }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "FunctionsFetchError");
      assert.equal(result.bookingId, bookingId);
      assert.equal(result.retryable, true);
    }
  });

  it("parses FunctionsHttpError JSON body for error + retryable", async () => {
    const response = new Response(
      JSON.stringify({
        ok: false,
        error: "claim_in_progress",
        retryable: true,
        booking_id: bookingId,
      }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
    const result = await requestBookingConfirmationEmail({
      bookingId,
      ...noPersist,
      invoke: async () => ({
        data: null,
        error: new FunctionsHttpError(response),
      }),
    });
    assert.deepEqual(result, {
      ok: false,
      error: "claim_in_progress",
      bookingId,
      status: 409,
      retryable: true,
    });
  });

  it("defaults non-JSON 5xx FunctionsHttpError to retryable", async () => {
    const response = new Response("gateway timeout", { status: 504 });
    const result = await requestBookingConfirmationEmail({
      bookingId,
      ...noPersist,
      invoke: async () => ({
        data: null,
        error: new FunctionsHttpError(response),
      }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 504);
      assert.equal(result.retryable, true);
    }
  });

  it("maps function body errors without throwing", async () => {
    const result = await requestBookingConfirmationEmail({
      bookingId,
      ...noPersist,
      invoke: async () => ({
        data: { ok: false, error: "resend_not_configured" },
        error: null,
      }),
    });
    assert.deepEqual(result, {
      ok: false,
      error: "resend_not_configured",
      bookingId,
      retryable: true,
    });
  });

  it("swallows unexpected throws", async () => {
    const result = await requestBookingConfirmationEmail({
      bookingId,
      ...noPersist,
      invoke: async () => {
        throw new Error("boom");
      },
    });
    assert.deepEqual(result, {
      ok: false,
      error: "boom",
      bookingId,
      retryable: true,
    });
  });
});
