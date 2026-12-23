import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { notifyConfirmedBooking } from "./notify-confirmed-booking";

describe("notifyConfirmedBooking", () => {
  const bookingId = "22222222-2222-4222-8222-222222222222";

  it("stamps locale first, then sends guest and owner mail in parallel", async () => {
    const order: string[] = [];
    let ownerStartedBeforeGuestFinished = false;
    let guestFinished = false;
    await notifyConfirmedBooking({
      bookingId,
      locale: "fr",
      deps: {
        stampLocale: async () => {
          order.push("stamp");
        },
        requestGuest: async () => {
          order.push("guest-start");
          await new Promise((resolve) => setTimeout(resolve, 40));
          guestFinished = true;
          order.push("guest-end");
          return { ok: true, bookingId };
        },
        requestOwner: async () => {
          ownerStartedBeforeGuestFinished = !guestFinished;
          order.push("owner");
          return { ok: true, bookingId };
        },
      },
    });
    assert.equal(order[0], "stamp");
    assert.ok(order.includes("guest-start"));
    assert.ok(order.includes("owner"));
    assert.equal(ownerStartedBeforeGuestFinished, true);
  });

  it("still notifies the owner when the guest email fails", async () => {
    let ownerCalled = 0;
    await notifyConfirmedBooking({
      bookingId,
      deps: {
        requestGuest: async () => ({
          ok: false,
          error: "resend_failed",
          bookingId,
          retryable: true,
        }),
        requestOwner: async () => {
          ownerCalled += 1;
          return { ok: true, bookingId };
        },
      },
    });
    assert.equal(ownerCalled, 1);
  });

  it("does not throw when owner notify throws or guest notify throws", async () => {
    await notifyConfirmedBooking({
      bookingId,
      deps: {
        stampLocale: async () => {
          throw new Error("stamp boom");
        },
        requestGuest: async () => {
          throw new Error("guest boom");
        },
        requestOwner: async () => {
          throw new Error("owner boom");
        },
      },
    });
  });
});
