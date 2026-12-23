import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  bookingPetsMax,
  clampBookingPets,
  nightlyPriceWithPetFee,
  parseCampgroundPetFees,
  parseMaxPetsWriteInput,
  parsePetFeeAmountInput,
  parsePetFeeModeInput,
  resolvePetFeeAmountWrite,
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

describe("park-ops pet fee writes", () => {
  it("parses fee amounts, including blank as 0 and a French comma", () => {
    assert.equal(parsePetFeeAmountInput(""), 0);
    assert.equal(parsePetFeeAmountInput("0"), 0);
    assert.equal(parsePetFeeAmountInput("7.50"), 7.5);
    assert.equal(parsePetFeeAmountInput("7,50"), 7.5);
    assert.equal(parsePetFeeAmountInput(5), 5);
    assert.equal(parsePetFeeAmountInput("-1"), undefined);
    assert.equal(parsePetFeeAmountInput("1.234"), undefined);
    assert.equal(parsePetFeeAmountInput("NaN"), undefined);
    assert.equal(parsePetFeeAmountInput("1000000"), undefined);
  });

  it("rejects a missing fee on update and defaults a missing fee on create", () => {
    assert.equal(
      resolvePetFeeAmountWrite(undefined, { defaultIfMissing: false }),
      undefined,
    );
    assert.equal(
      resolvePetFeeAmountWrite(null, { defaultIfMissing: false }),
      undefined,
    );
    assert.equal(resolvePetFeeAmountWrite("", { defaultIfMissing: false }), 0);
    assert.equal(
      resolvePetFeeAmountWrite("7.50", { defaultIfMissing: false }),
      7.5,
    );
    assert.equal(
      resolvePetFeeAmountWrite(undefined, { defaultIfMissing: true }),
      0,
    );
    assert.equal(resolvePetFeeAmountWrite(null, { defaultIfMissing: true }), 0);
  });

  it("accepts only per_night and per_stay", () => {
    assert.equal(parsePetFeeModeInput("per_night"), "per_night");
    assert.equal(parsePetFeeModeInput("per_stay"), "per_stay");
    assert.equal(parsePetFeeModeInput("weekly"), undefined);
    assert.equal(parsePetFeeModeInput(""), undefined);
  });

  it("parses nullable max_pets in 0..10 and rejects out of range", () => {
    assert.deepEqual(parseMaxPetsWriteInput(""), { ok: true, maxPets: null });
    assert.deepEqual(parseMaxPetsWriteInput(null), { ok: true, maxPets: null });
    assert.deepEqual(parseMaxPetsWriteInput("0"), { ok: true, maxPets: 0 });
    assert.deepEqual(parseMaxPetsWriteInput(10), { ok: true, maxPets: 10 });
    assert.deepEqual(parseMaxPetsWriteInput("11"), { ok: false });
    assert.deepEqual(parseMaxPetsWriteInput("-1"), { ok: false });
    assert.deepEqual(parseMaxPetsWriteInput("1.5"), { ok: false });
    assert.deepEqual(parseMaxPetsWriteInput("pets"), { ok: false });
  });
});
