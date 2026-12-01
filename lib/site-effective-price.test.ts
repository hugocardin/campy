import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isoDowUtc,
  siteEffectiveNightlyPrice,
  sitePriceForNight,
  siteStayTotalPrice,
} from "./site-effective-price";

describe("isoDowUtc", () => {
  it("maps Fri/Sat to ISO 5/6", () => {
    // 2030-06-07 = Friday, 2030-06-08 = Saturday, 2030-06-09 = Sunday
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

  it("applies weekend amount as absolute override", () => {
    assert.equal(
      sitePriceForNight(40, { weekend: { amount: 55 } }, "2030-06-07"),
      55,
    );
  });

  it("applies season amount then weekend multiplier", () => {
    const rules = {
      season: { start: "06-01", end: "08-31", amount: 60 },
      weekend: { multiplier: 1.5 },
    };
    // Fri in season: 60 * 1.5
    assert.equal(sitePriceForNight(40, rules, "2030-06-07"), 90);
    // Wed in season: 60
    assert.equal(sitePriceForNight(40, rules, "2030-06-05"), 60);
    // Fri outside season: 40 * 1.5
    assert.equal(sitePriceForNight(40, rules, "2030-05-03"), 60);
  });

  it("supports year-wrapping seasons", () => {
    const rules = {
      seasons: [{ start: "11-01", end: "02-28", multiplier: 2 }],
    };
    assert.equal(sitePriceForNight(30, rules, "2030-11-15"), 60);
    assert.equal(sitePriceForNight(30, rules, "2031-01-10"), 60);
    assert.equal(sitePriceForNight(30, rules, "2030-07-01"), 30);
  });

  it("ignores per-person rules until guest count exists", () => {
    const rules = {
      perPerson: { amount: 10, included: 2 },
      "per-person": { amount: 99 },
    };
    assert.equal(sitePriceForNight(40, rules, "2030-06-05"), 40);
  });

  it("ignores malformed rules", () => {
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
  });
});

describe("siteStayTotalPrice / effective nightly", () => {
  it("averages weekend stay nights", () => {
    const rules = { weekend: { multiplier: 1.5 } };
    // Fri–Sun inclusive last night Sun → nights Fri,Sat,Sun = 3
    // checkOut exclusive = Mon 2030-06-10
    // Fri 60 + Sat 60 + Sun 40 = 160; avg ≈ 53.33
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

  it("returns null for invalid/partial dates", () => {
    assert.equal(
      siteEffectiveNightlyPrice(40, {}, "2030-06-01", null),
      null,
    );
    assert.equal(
      siteEffectiveNightlyPrice(40, {}, "nope", "2030-06-02"),
      null,
    );
  });
});
