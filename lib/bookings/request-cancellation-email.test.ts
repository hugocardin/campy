import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requestBookingCancellationEmail } from "./request-cancellation-email";

describe("requestBookingCancellationEmail", () => {
  const bookingId = "22222222-2222-4222-8222-222222222222";

  it("returns ok when the function reports success", async () => {
    const result = await requestBookingCancellationEmail({
      bookingId,
      invoke: async () => ({
        data: { ok: true, booking_id: bookingId },
        error: null,
      }),
    });
    assert.deepEqual(result, { ok: true, bookingId });
  });

  it("maps invoke errors without throwing", async () => {
    const result = await requestBookingCancellationEmail({
      bookingId,
      invoke: async () => ({
        data: null,
        error: { message: "fetch failed", name: "FunctionsFetchError" },
      }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.bookingId, bookingId);
      assert.equal(result.retryable, true);
    }
  });

  it("does not throw when invoke throws", async () => {
    const result = await requestBookingCancellationEmail({
      bookingId,
      invoke: async () => {
        throw new Error("boom");
      },
    });
    assert.equal(result.ok, false);
  });
});
