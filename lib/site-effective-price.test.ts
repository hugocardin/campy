import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BOOKING_MAX_NIGHTS } from "@/lib/bookings/limits";
import { GUEST_MAX_PRICE_CAP } from "@/lib/campground-price";
import {
  applyPerPersonNightlySurcharge,
  isoDowUtc,
  pricingRulesHavePerPerson,
  siteEffectiveNightlyPrice,
  sitePriceForNight,
  siteStayTotalPrice,
} from "./site-effective-price";

describe("BOOKING_MAX_NIGHTS pin", () => {
  it("matches the shared booking limit used by dated pricing", () => {
    assert.equal(BOOKING_MAX_NIGHTS, 90);
  });
});

describe("isoDowUtc", () => {
  it("maps Fri/Sat to ISO 5/6", () => {
    assert.equal(isoDowUtc("2030-06-07"), 5);
    assert.equal(isoDowUtc("2030-06-08"), 6);
    assert.equal(isoDowUtc("2030-06-09"), 7);
  });
});

describe("sitePriceForNight", () => {
  it("returns base when rules empty / missing", () => {
    assert.equal(sitePriceForNight(40, {}, "2030-06-07"), 40);
    assert.equal(sitePriceForNight(40, null, "2030-06-03"), 40);
  });

  it("applies weekend multiplier on Fri/Sat only", () => {
    const rules = { weekend: { multiplier: 1.25 } };
    assert.equal(sitePriceForNight(40, rules, "2030-06-07"), 50); // Fri
    assert.equal(sitePriceForNight(40, rules, "2030-06-08"), 50); // Sat
    assert.equal(sitePriceForNight(40, rules, "2030-06-09"), 40); // Sun
    assert.equal(sitePriceForNight(40, rules, "2030-06-05"), 40); // Wed
  });

  it("rounds multipliers like Postgres numeric half-up", () => {
    assert.equal(
      sitePriceForNight(30.06, { weekend: { multiplier: 1.25 } }, "2030-06-07"),
      37.58,
    );
    // Cases where bare Math.round drifts without toFixed snap:
    assert.equal(
      sitePriceForNight(25.7, { weekend: { multiplier: 1.15 } }, "2030-06-07"),
      29.56,
    );
    assert.equal(
      sitePriceForNight(25.65, { weekend: { multiplier: 0.7 } }, "2030-06-07"),
      17.96,
    );
    assert.equal(
      sitePriceForNight(40, { weekend: { amount: 1.005 } }, "2030-06-07"),
      1.01,
    );
  });

  it("applies weekend amount as absolute override", () => {
    assert.equal(
      sitePriceForNight(40, { weekend: { amount: 55 } }, "2030-06-07"),
      55,
    );
  });

  it("accepts numeric strings for amount/multiplier", () => {
    assert.equal(
      sitePriceForNight(40, { weekend: { amount: "55" } }, "2030-06-07"),
      55,
    );
  });

  it("applies season amount then weekend multiplier", () => {
    const rules = {
      season: { start: "06-01", end: "08-31", amount: 60 },
      weekend: { multiplier: 1.5 },
    };
    assert.equal(sitePriceForNight(40, rules, "2030-06-07"), 90);
    assert.equal(sitePriceForNight(40, rules, "2030-06-05"), 60);
    assert.equal(sitePriceForNight(40, rules, "2030-05-03"), 60);
  });

  it("skips unusable matching seasons and tries the next", () => {
    const rules = {
      seasons: [
        { start: "06-01", end: "08-31", multiplier: 0 },
        { start: "07-01", end: "07-31", amount: 80 },
      ],
    };
    assert.equal(sitePriceForNight(40, rules, "2030-07-15"), 80);
  });

  it("falls through seasons:null to season", () => {
    const rules = {
      seasons: null,
      season: { start: "06-01", end: "08-31", amount: 70 },
    };
    assert.equal(sitePriceForNight(40, rules, "2030-06-15"), 70);
  });

  it("supports year-wrapping seasons and leap Feb 29", () => {
    const rules = {
      seasons: [{ start: "11-01", end: "02-28", multiplier: 2 }],
    };
    assert.equal(sitePriceForNight(30, rules, "2030-11-15"), 60);
    assert.equal(sitePriceForNight(30, rules, "2031-01-10"), 60);
    assert.equal(sitePriceForNight(30, rules, "2028-02-29"), 60);
    assert.equal(sitePriceForNight(30, rules, "2030-07-01"), 30);

    const leapEnd = {
      season: { start: "12-01", end: "02-29", amount: 50 },
    };
    assert.equal(sitePriceForNight(30, leapEnd, "2028-02-29"), 50);
  });

  it("ignores per-person when guests omitted", () => {
    const rules = {
      perPerson: { amount: 10, included: 2 },
      "per-person": { amount: 99 },
    };
    assert.equal(sitePriceForNight(40, rules, "2030-06-05"), 40);
  });

  it("applies per-person after weekend/season when guests set", () => {
    const rules = {
      perPerson: { amount: 10, included: 2 },
      "per-person": { amount: 99 },
    };
    // Prefer perPerson over per-person; 4 guests → 2 extras × 10.
    assert.equal(sitePriceForNight(40, rules, "2030-06-05", 4), 60);
    assert.equal(sitePriceForNight(40, rules, "2030-06-05", 2), 40);
    assert.equal(sitePriceForNight(40, rules, "2030-06-05", 1), 40);

    const withWeekend = {
      weekend: { multiplier: 1.5 },
      perPerson: { amount: 10, included: 2 },
    };
    // Fri base 40 → weekend 60 → +20 for 4 guests.
    assert.equal(sitePriceForNight(40, withWeekend, "2030-06-07", 4), 80);
  });

  it("defaults included to 0 and prefers key aliases", () => {
    assert.equal(
      sitePriceForNight(40, { per_person: { amount: 5 } }, "2030-06-05", 2),
      50,
    );
    assert.equal(
      sitePriceForNight(40, { "per-person": { amount: 7 } }, "2030-06-05", 1),
      47,
    );
  });

  it("falls through unusable alias to next key (SQL parity)", () => {
    // perPerson amount 0 is unusable → use per_person amount 5.
    assert.equal(
      sitePriceForNight(
        40,
        { perPerson: { amount: 0 }, per_person: { amount: 5 } },
        "2030-06-05",
        2,
      ),
      50,
    );
  });

  it("clamps huge included to GUEST_COUNT_MAX (SQL parity)", () => {
    // included 1e10 would overflow in SQL integer cast; clamp → all guests free.
    assert.equal(
      sitePriceForNight(
        40,
        { perPerson: { amount: 5, included: 1e10 } },
        "2030-06-05",
        2,
      ),
      40,
    );
  });

  it("clamps over-cap per-person surcharge (does not undercharge)", () => {
    const rules = { perPerson: { amount: 50_000, included: 0 } };
    assert.equal(
      applyPerPersonNightlySurcharge(40, rules, 3),
      GUEST_MAX_PRICE_CAP,
    );
    assert.equal(
      sitePriceForNight(40, rules, "2030-06-05", 3),
      GUEST_MAX_PRICE_CAP,
    );
  });

  it("detects usable per-person rules for book-required guests", () => {
    assert.equal(pricingRulesHavePerPerson({ perPerson: { amount: 5 } }), true);
    assert.equal(
      pricingRulesHavePerPerson({ perPerson: { amount: 0 }, per_person: { amount: 3 } }),
      true,
    );
    assert.equal(pricingRulesHavePerPerson({ perPerson: { amount: 0 } }), false);
    assert.equal(pricingRulesHavePerPerson({}), false);
  });

  it("rejects NaN / Infinity amounts (SQL parity)", () => {
    assert.equal(
      sitePriceForNight(40, { perPerson: { amount: "NaN" } }, "2030-06-05", 2),
      40,
    );
    assert.equal(
      sitePriceForNight(
        40,
        { perPerson: { amount: "Infinity" } },
        "2030-06-05",
        2,
      ),
      40,
    );
    assert.equal(
      pricingRulesHavePerPerson({ perPerson: { amount: "NaN" } }),
      false,
    );
    // Unusable NaN falls through to next alias.
    assert.equal(
      sitePriceForNight(
        40,
        { perPerson: { amount: "NaN" }, per_person: { amount: 5 } },
        "2030-06-05",
        2,
      ),
      50,
    );
  });

  it("ignores malformed / out-of-bounds rules", () => {
    assert.equal(
      sitePriceForNight(40, { weekend: { multiplier: -1 } }, "2030-06-07"),
      40,
    );
    assert.equal(
      sitePriceForNight(
        40,
        { season: { start: "99-99", end: "01-01", amount: 9 } },
        "2030-06-05",
      ),
      40,
    );
    // Tiny multiplier would round to 0 — ignored
    assert.equal(
      sitePriceForNight(4, { weekend: { multiplier: 0.001 } }, "2030-06-07"),
      4,
    );
  });
});

describe("siteStayTotalPrice / effective nightly", () => {
  it("averages weekend stay nights", () => {
    const rules = { weekend: { multiplier: 1.5 } };
    assert.equal(
      siteStayTotalPrice(40, rules, "2030-06-07", "2030-06-10"),
      160,
    );
    assert.equal(
      siteEffectiveNightlyPrice(40, rules, "2030-06-07", "2030-06-10"),
      53.33,
    );
  });

  it("returns base when dates omitted", () => {
    assert.equal(siteEffectiveNightlyPrice(42.5, { weekend: { amount: 99 } }), 42.5);
  });

  it("applies per-person on undated base when guests set", () => {
    assert.equal(
      siteEffectiveNightlyPrice(
        40,
        { perPerson: { amount: 10, included: 2 }, weekend: { amount: 99 } },
        null,
        null,
        4,
      ),
      60,
    );
  });

  it("returns null/0 for invalid/partial/too-long dates", () => {
    assert.equal(
      siteEffectiveNightlyPrice(40, {}, "2030-06-01", null),
      null,
    );
    assert.equal(
      siteEffectiveNightlyPrice(40, {}, "nope", "2030-06-02"),
      null,
    );
    assert.equal(
      siteStayTotalPrice(40, {}, "2030-01-01", "2030-06-01"),
      0,
    );
  });
});
