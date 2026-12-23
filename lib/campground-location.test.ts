import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hasValidCampgroundLocation } from "./campground-location";

describe("hasValidCampgroundLocation", () => {
  it("accepts finite in-range coordinates", () => {
    assert.equal(
      hasValidCampgroundLocation({ lat: 49.68, lng: -123.15 }),
      true,
    );
  });

  it("rejects missing, Null Island, and out-of-range coordinates", () => {
    assert.equal(hasValidCampgroundLocation(null), false);
    assert.equal(hasValidCampgroundLocation({ lat: 0, lng: 0 }), false);
    assert.equal(hasValidCampgroundLocation({ lat: 91, lng: 0 }), false);
    assert.equal(
      hasValidCampgroundLocation({ lat: Number.NaN, lng: -123 }),
      false,
    );
  });
});
