import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSimulatedPaymentsEnabled } from "./simulated-pay";

describe("isSimulatedPaymentsEnabled", () => {
  it("requires exact 1", () => {
    assert.equal(isSimulatedPaymentsEnabled({ CAMPY_SIMULATED_PAYMENTS: "1" }), true);
    assert.equal(isSimulatedPaymentsEnabled({ CAMPY_SIMULATED_PAYMENTS: "true" }), false);
    assert.equal(isSimulatedPaymentsEnabled({}), false);
  });
});
