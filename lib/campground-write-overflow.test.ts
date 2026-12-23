import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { campgroundNumericOverflowField } from "./campground-write-overflow";

describe("campgroundNumericOverflowField", () => {
  it("maps a pet-fee-only write to pet_fee_amount", () => {
    assert.equal(
      campgroundNumericOverflowField({
        petFeeAmount: true,
        commissionValue: false,
      }),
      "campground.pet_fee_amount",
    );
  });

  it("maps a commission-only write to commission_value", () => {
    assert.equal(
      campgroundNumericOverflowField({
        petFeeAmount: false,
        commissionValue: true,
      }),
      "campground.commission_value",
    );
  });

  it("returns null when both numeric(8,2) columns were written", () => {
    assert.equal(
      campgroundNumericOverflowField({
        petFeeAmount: true,
        commissionValue: true,
      }),
      null,
    );
  });
});
