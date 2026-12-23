import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildParkOpsEmailInvokeBody } from "./park-ops-email";

describe("buildParkOpsEmailInvokeBody", () => {
  it("builds a booking_confirmed body", () => {
    assert.deepEqual(
      buildParkOpsEmailInvokeBody({
        mode: "booking_confirmed",
        bookingId: "abc",
      }),
      { mode: "booking_confirmed", booking_id: "abc" },
    );
  });

  it("omits digest_date when unknown", () => {
    assert.deepEqual(buildParkOpsEmailInvokeBody({ mode: "arrivals_digest" }), {
      mode: "arrivals_digest",
    });
  });
});
