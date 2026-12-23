import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FunctionsHttpError } from "@supabase/supabase-js";
import {
  requestOwnerBookingNotification,
  requestParkOpsEmail,
} from "./request-park-ops-email";

describe("requestParkOpsEmail", () => {
  const bookingId = "22222222-2222-4222-8222-222222222222";

  it("returns ok when the function reports success", async () => {
    const result = await requestOwnerBookingNotification({
      bookingId,
      invoke: async () => ({
        data: { ok: true, booking_id: bookingId, sent: 2, failed: 0 },
        error: null,
      }),
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.sent, 2);
      assert.equal(result.bookingId, bookingId);
    }
  });

  it("maps invoke transport errors without throwing", async () => {
    const result = await requestParkOpsEmail({
      mode: "booking_confirmed",
      bookingId,
      invoke: async () => ({
        data: null,
        error: { message: "FunctionsFetchError", name: "FunctionsFetchError" },
      }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "FunctionsFetchError");
      assert.equal(result.retryable, true);
    }
  });

  it("parses FunctionsHttpError JSON body", async () => {
    const response = new Response(
      JSON.stringify({
        ok: false,
        error: "resend_not_configured",
        retryable: true,
      }),
      { status: 503, headers: { "content-type": "application/json" } },
    );
    const result = await requestOwnerBookingNotification({
      bookingId,
      invoke: async () => ({
        data: null,
        error: new FunctionsHttpError(response),
      }),
    });
    assert.deepEqual(result, {
      ok: false,
      error: "resend_not_configured",
      bookingId,
      status: 503,
      retryable: true,
    });
  });

  it("swallows unexpected throws", async () => {
    const result = await requestParkOpsEmail({
      mode: "arrivals_digest",
      invoke: async () => {
        throw new Error("boom");
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "boom");
  });

  it("maps digest skip and soft-fail counts", async () => {
    const result = await requestParkOpsEmail({
      mode: "arrivals_digest",
      invoke: async () => ({
        data: {
          ok: true,
          digest_date: "2026-12-23",
          parks: 2,
          sent: 1,
          skipped: 1,
          failed: 0,
          soft_failed: 1,
        },
        error: null,
      }),
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.parks, 2);
      assert.equal(result.skippedCount, 1);
      assert.equal(result.softFailed, 1);
    }
  });
});
