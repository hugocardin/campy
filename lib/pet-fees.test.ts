import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingPetsMax,
  clampBookingPets,
  nightlyPriceWithPetFee,
  parseCampgroundPetFees,
  parsePetFeeSnapshot,
  parseSiteMaxPets,
  siteAllowsPets,
  siteMatchesPetCount,
  stayPetFeeTotal,
} from "./pet-fees";

describe("stayPetFeeTotal", () => {
  it("charges per pet per night", () => {
    assert.equal(stayPetFeeTotal(2, 5, "per_night", 3), 30);
  });

  it("charges per pet once per stay", () => {
    assert.equal(stayPetFeeTotal(2, 10, "per_stay", 3), 20);
  });

  it("is zero when pets, amount, or nights are missing", () => {
    assert.equal(stayPetFeeTotal(0, 5, "per_night", 2), 0);
    assert.equal(stayPetFeeTotal(1, 0, "per_night", 2), 0);
    assert.equal(stayPetFeeTotal(1, 5, "per_night", 0), 0);
  });
});

describe("nightlyPriceWithPetFee", () => {
  it("adds the undated pet amount for both modes", () => {
    assert.equal(
      nightlyPriceWithPetFee(28, 1, { petFeeAmount: 5, petFeeMode: "per_night" }),
      33,
    );
    assert.equal(
      nightlyPriceWithPetFee(28, 1, { petFeeAmount: 10, petFeeMode: "per_stay" }),
      38,
    );
  });

  it("spreads a per-stay fee across dated nights", () => {
    assert.equal(
      nightlyPriceWithPetFee(
        28,
        1,
        { petFeeAmount: 10, petFeeMode: "per_stay" },
        2,
      ),
      33,
    );
  });
});

describe("site pet eligibility", () => {
  it("hides pets when the park is not pet-friendly or max_pets is 0", () => {
    assert.equal(siteAllowsPets(false, null), false);
    assert.equal(siteAllowsPets(true, 0), false);
    assert.equal(siteAllowsPets(true, null), true);
    assert.equal(bookingPetsMax(true, 2), 2);
    assert.equal(bookingPetsMax(true, null), 20);
    assert.equal(clampBookingPets(4, true, 2), 2);
    assert.equal(siteMatchesPetCount(2, true, 1), false);
    assert.equal(siteMatchesPetCount(1, true, null), true);
    assert.equal(siteMatchesPetCount(1, true, 0), false);
  });

  it("parses fee rows and snapshots", () => {
    assert.deepEqual(
      parseCampgroundPetFees({ pet_fee_amount: "5.00", pet_fee_mode: "per_stay" }),
      { petFeeAmount: 5, petFeeMode: "per_stay" },
    );
    assert.equal(parseSiteMaxPets(null), null);
    assert.equal(parseSiteMaxPets(0), 0);
    assert.equal(parseSiteMaxPets(11), null);
    assert.deepEqual(
      parsePetFeeSnapshot({
        pet_fee_amount: 5,
        pet_fee_mode: "per_night",
        pet_fee_total: 20,
      }),
      { petFeeAmount: 5, petFeeMode: "per_night", petFeeTotal: 20 },
    );
  });
});
