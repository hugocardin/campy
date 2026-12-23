import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeStayParty,
  parseAgeBandsSnapshot,
  parseBandPerPersonRule,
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

  it("prices and counts children above the highest band as adults", () => {
    const party = { adults: 1, childAges: [16, 17] };
    assert.equal(stayPartyCapacityCount(party, aliceBands), 3);
    const breakdown = partyNightlyBreakdown(
      { perPerson: { amount: 10, included: 2 } },
      party,
      aliceBands,
    );
    assert.equal(breakdown.paidAdults, 1);
    assert.equal(breakdown.nightlySurcharge, 10);
    assert.equal(breakdown.bands.length, 0);
  });

  it("charges a paid band that does not count toward included slots", () => {
    const bands = parseAgeBandsSnapshot([
      {
        code: "teen",
        age_min: 0,
        age_max: 18,
        nightly_amount: 6,
        counts_toward_capacity: true,
        counts_toward_included: false,
      },
    ]);
    const breakdown = partyNightlyBreakdown(
      { perPerson: { amount: 10, included: 4 } },
      { adults: 1, childAges: [12] },
      bands,
    );
    assert.equal(breakdown.bands[0]?.chargedCount, 1);
    assert.equal(breakdown.nightlySurcharge, 6);
  });

  it("attributes equal-rate included bands to the children in each band", () => {
    const bands = parseAgeBandsSnapshot([
      {
        code: "young",
        age_min: 0,
        age_max: 6,
        nightly_amount: 5,
        counts_toward_capacity: true,
        counts_toward_included: true,
      },
      {
        code: "older",
        age_min: 6,
        age_max: 16,
        nightly_amount: 5,
        counts_toward_capacity: true,
        counts_toward_included: true,
      },
    ]);
    const breakdown = partyNightlyBreakdown(
      { perPerson: { amount: 10, included: 2 } },
      { adults: 1, childAges: [3, 8, 9] },
      bands,
    );
    const young = breakdown.bands.find((band) => band.code === "young");
    const older = breakdown.bands.find((band) => band.code === "older");
    assert.equal(young?.count, 1);
    assert.equal(older?.count, 2);
    assert.equal((young?.chargedCount ?? -1) + (older?.chargedCount ?? -1), 2);
    assert.ok((young?.chargedCount ?? 99) <= 1);
    assert.ok((older?.chargedCount ?? 99) <= 2);
    assert.equal(breakdown.nightlySurcharge, 10);
  });

  it("keeps included slots when the adult amount is zero or omitted", () => {
    assert.deepEqual(parseBandPerPersonRule({ perPerson: { amount: 0, included: 2 } }), {
      amount: 0,
      included: 2,
    });
    assert.deepEqual(parseBandPerPersonRule({ perPerson: { included: 2 } }), {
      amount: 0,
      included: 2,
    });
    const breakdown = partyNightlyBreakdown(
      { perPerson: { included: 2 } },
      { adults: 2, childAges: [8] },
      aliceBands,
    );
    assert.equal(breakdown.paidAdults, 0);
    assert.equal(breakdown.bands.find((band) => band.code === "child")?.chargedCount, 1);
    assert.equal(breakdown.nightlySurcharge, 8);
  });

  it("falls through a zero or non-positive alias to a later usable key", () => {
    assert.deepEqual(
      parseBandPerPersonRule({
        perPerson: { amount: 0, included: 1 },
        per_person: { amount: 10, included: 1 },
      }),
      { amount: 10, included: 1 },
    );
    assert.deepEqual(
      parseBandPerPersonRule({
        perPerson: { amount: -3, included: 4 },
        "per-person": { amount: 4, included: 1 },
      }),
      { amount: 4, included: 1 },
    );
    assert.deepEqual(
      parseBandPerPersonRule({
        perPerson: { amount: Number.NaN, included: 2 },
        per_person: { amount: 8, included: 0 },
      }),
      { amount: 8, included: 0 },
    );
    const banded = partyNightlyBreakdown(
      {
        perPerson: { amount: 0, included: 1 },
        per_person: { amount: 10, included: 1 },
      },
      { adults: 2, childAges: [] },
      aliceBands,
    );
    assert.equal(banded.paidAdults, 1);
    assert.equal(banded.nightlySurcharge, 10);
    const legacy = partyNightlyBreakdown(
      {
        perPerson: { amount: 0, included: 1 },
        per_person: { amount: 10, included: 1 },
      },
      { adults: 2, childAges: [] },
      [],
    );
    assert.equal(legacy.nightlySurcharge, 10);
  });

  it("rejects invalid stay parties", () => {
    assert.equal(normalizeStayParty(0, []), null);
    assert.equal(normalizeStayParty(2, [8, 8, 8, 8, 8, 8, 8, 8, 8]), null);
    assert.equal(normalizeStayParty(2, [-1]), null);
    assert.equal(normalizeStayParty(2, [18]), null);
    assert.equal(normalizeStayParty(18, [1, 2, 3]), null);
    assert.equal(normalizeStayParty(2, "8"), null);
    assert.equal(normalizeStayParty(2, { age: 8 }), null);
    assert.deepEqual(normalizeStayParty(2, null), { adults: 2, childAges: [] });
    assert.deepEqual(normalizeStayParty("2", [0, 8]), {
      adults: 2,
      childAges: [0, 8],
    });
  });
});
