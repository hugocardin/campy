import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { notifyParkCancelledBooking } from "./notify-park-cancelled-booking";

describe("notifyParkCancelledBooking", () => {
  const bookingId = "22222222-2222-4222-8222-222222222222";

  it("invokes the guest cancellation email", async () => {
    let called = 0;
    await notifyParkCancelledBooking({
      bookingId,
      deps: {
        requestGuest: async (input) => {
          called += 1;
          assert.equal(input.bookingId, bookingId);
          return { ok: true, bookingId };
        },
      },
    });
    assert.equal(called, 1);
  });

  it("does not throw when the email request fails or throws", async () => {
    await notifyParkCancelledBooking({
      bookingId,
      deps: {
        requestGuest: async () => ({
          ok: false,
          error: "resend_failed",
          bookingId,
          retryable: true,
        }),
      },
    });
    await notifyParkCancelledBooking({
      bookingId,
      deps: {
        requestGuest: async () => {
          throw new Error("network");
        },
      },
    });
  });
});
