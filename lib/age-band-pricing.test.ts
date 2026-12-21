import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseAgeBandsSnapshot,
  partyNightlyBreakdown,
  stayPartyCapacityCount,
} from "./age-band-pricing";
import { sitePriceForNight } from "./site-effective-price";

const aliceBands = parseAgeBandsSnapshot([
  {
    code: "infant",
    age_min: 0,
    age_max: 6,
    nightly_amount: 0,
    counts_toward_capacity: false,
    counts_toward_included: false,
  },
  {
    code: "child",
    age_min: 6,
    age_max: 16,
    nightly_amount: 8,
    counts_toward_capacity: true,
    counts_toward_included: true,
  },
]);

describe("age band pricing", () => {
  it("charges a banded child and ignores an infant for capacity", () => {
    const party = { adults: 2, childAges: [3, 8] };
    assert.equal(stayPartyCapacityCount(party, aliceBands), 3);
    const breakdown = partyNightlyBreakdown(
      { perPerson: { amount: 10, included: 2 } },
      party,
      aliceBands,
    );
    assert.equal(breakdown.paidAdults, 0);
    assert.equal(breakdown.nightlySurcharge, 8);
    assert.equal(
      sitePriceForNight(28, { perPerson: { amount: 10, included: 2 } }, "2030-06-05", 4, {
        party,
        ageBands: aliceBands,
      }),
      36,
    );
  });

  it("prices a park with no bands as all adults", () => {
    const party = { adults: 2, childAges: [8] };
    assert.equal(stayPartyCapacityCount(party, []), 3);
    assert.equal(
      sitePriceForNight(28, { perPerson: { amount: 10, included: 2 } }, "2030-06-05", 3, {
        party,
        ageBands: [],
      }),
      38,
    );
  });

  it("fills leftover included slots with the highest child rate first", () => {
    const breakdown = partyNightlyBreakdown(
      { perPerson: { amount: 10, included: 3 } },
      { adults: 2, childAges: [8] },
      aliceBands,
    );
    assert.equal(breakdown.bands[0]?.chargedCount, 0);
    assert.equal(breakdown.nightlySurcharge, 0);
  });
});
