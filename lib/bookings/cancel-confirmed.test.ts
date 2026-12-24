import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isConfirmedBookingCancellable,
  isParkCancelledByPark,
  normalizeParkCancelReason,
  parseBookingCancellationRow,
} from "./cancel-confirmed";

describe("confirmed booking cancel helpers", () => {
  it("allows a confirmed stay whose check-in has not passed", () => {
    assert.equal(
      isConfirmedBookingCancellable(
        { status: "confirmed", checkIn: "2026-12-24" },
        "2026-12-24",
      ),
      true,
    );
    assert.equal(
      isConfirmedBookingCancellable(
        { status: "confirmed", checkIn: "2026-12-23" },
        "2026-12-24",
      ),
      false,
    );
    assert.equal(
      isConfirmedBookingCancellable(
        { status: "pending", checkIn: "2026-12-30" },
        "2026-12-24",
      ),
      false,
    );
  });

  it("requires a park reason and caps length", () => {
    assert.deepEqual(normalizeParkCancelReason("  weather  "), {
      ok: true,
      reason: "weather",
    });
    assert.deepEqual(normalizeParkCancelReason("   "), {
      ok: false,
      reason: "required",
    });
    assert.deepEqual(normalizeParkCancelReason("x".repeat(501)), {
      ok: false,
      reason: "too_long",
    });
  });

  it("parses audit rows and detects park cancels", () => {
    const parsed = parseBookingCancellationRow({
      booking_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      actor_role: "owner",
      reason: "  Flooded site  ",
      created_at: "2026-12-24T12:00:00.000Z",
    });
    assert.ok(parsed);
    assert.equal(parsed.cancellation.reason, "Flooded site");
    assert.equal(isParkCancelledByPark(parsed.cancellation), true);
    assert.equal(
      isParkCancelledByPark({
        actorRole: "guest",
        reason: null,
        cancelledAt: "2026-12-24T12:00:00.000Z",
      }),
      false,
    );
  });
});
