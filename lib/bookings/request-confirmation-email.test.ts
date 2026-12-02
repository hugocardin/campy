import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { requestBookingConfirmationEmail } from "./request-confirmation-email";
import type { ConfirmationEmailOutcomeInput } from "./confirmation-email-retry";

describe("requestBookingConfirmationEmail", () => {
  const bookingId = "22222222-2222-4222-8222-222222222222";

  it("returns ok when function reports success", async () => {
    const result = await requestBookingConfirmationEmail({
      bookingId,
      locale: "en-CA",
      persistOutcome: false,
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
      persistOutcome: false,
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
      persistOutcome: false,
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
      persistOutcome: false,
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
      persistOutcome: false,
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
      persistOutcome: false,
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
      persistOutcome: false,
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

  it("persists outcomes by default and keeps result if persist throws", async () => {
    const seen: ConfirmationEmailOutcomeInput[] = [];
    const result = await requestBookingConfirmationEmail({
      bookingId,
      invoke: async () => ({
        data: { ok: false, error: "resend_failed", retryable: true },
        error: null,
      }),
      persist: async (input) => {
        seen.push(input.outcome);
        throw new Error("persist boom");
      },
    });
    assert.deepEqual(result, {
      ok: false,
      error: "resend_failed",
      bookingId,
      retryable: true,
    });
    assert.deepEqual(seen, [
      { ok: false, error: "resend_failed", retryable: true },
    ]);
  });

  it("persists success/already_sent clear-error outcomes", async () => {
    const seen: ConfirmationEmailOutcomeInput[] = [];
    await requestBookingConfirmationEmail({
      bookingId,
      invoke: async () => ({
        data: { ok: true, skipped: "already_sent" },
        error: null,
      }),
      persist: async (input) => {
        seen.push(input.outcome);
      },
    });
    assert.deepEqual(seen, [{ ok: true, skipped: "already_sent" }]);
  });
});
