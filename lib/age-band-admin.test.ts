import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ageBandToFormRow,
  emptyAgeBandFormRow,
  parseAgeBandsForWrite,
} from "./age-band-admin";

describe("parseAgeBandsForWrite", () => {
  it("accepts an empty list so a park can clear bands", () => {
    assert.deepEqual(parseAgeBandsForWrite([]), { ok: true, bands: [] });
  });

  it("converts inclusive form ages to half-open RPC bounds", () => {
    const result = parseAgeBandsForWrite([
      {
        code: "infant",
        ageFrom: "0",
        ageTo: "5",
        nightlyAmount: "0",
        countsTowardCapacity: false,
        countsTowardIncluded: false,
      },
      {
        code: "child",
        ageFrom: "6",
        ageTo: "15",
        nightlyAmount: "8.00",
        countsTowardCapacity: true,
        countsTowardIncluded: true,
      },
    ]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.bands, [
      {
        code: "infant",
        age_min: 0,
        age_max: 6,
        nightly_amount: 0,
        counts_toward_capacity: false,
        counts_toward_included: false,
        sort_order: 1,
      },
      {
        code: "child",
        age_min: 6,
        age_max: 16,
        nightly_amount: 8,
        counts_toward_capacity: true,
        counts_toward_included: true,
        sort_order: 2,
      },
    ]);
  });

  it("rejects a gap, a missing zero start, and a negative price", () => {
    assert.equal(
      parseAgeBandsForWrite([
        { ageFrom: "1", ageTo: "5", nightlyAmount: "0" },
      ]).ok,
      false,
    );
    assert.deepEqual(
      parseAgeBandsForWrite([
        { ageFrom: "1", ageTo: "5", nightlyAmount: "0" },
      ]),
      { ok: false, reason: "must_start_at_zero" },
    );
    assert.deepEqual(
      parseAgeBandsForWrite([
        { ageFrom: "0", ageTo: "5", nightlyAmount: "0" },
        { ageFrom: "7", ageTo: "15", nightlyAmount: "8" },
      ]),
      { ok: false, reason: "not_contiguous" },
    );
    assert.deepEqual(
      parseAgeBandsForWrite([
        { ageFrom: "0", ageTo: "5", nightlyAmount: "-1" },
      ]),
      { ok: false, reason: "invalid_amount" },
    );
  });

  it("assigns unused band-N codes and treats whitespace as blank", () => {
    const result = parseAgeBandsForWrite([
      {
        code: "band-2",
        ageFrom: "0",
        ageTo: "5",
        nightlyAmount: "0",
      },
      {
        code: "   ",
        ageFrom: "6",
        ageTo: "15",
        nightlyAmount: "8",
      },
    ]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.bands.map((band) => band.code),
      ["band-2", "band-1"],
    );
  });

  it("rejects a blank nightly amount and accepts a French decimal comma", () => {
    assert.deepEqual(
      parseAgeBandsForWrite([
        { ageFrom: "0", ageTo: "5", nightlyAmount: "" },
      ]),
      { ok: false, reason: "invalid_amount" },
    );
    const result = parseAgeBandsForWrite([
      { ageFrom: "0", ageTo: "5", nightlyAmount: "8,50" },
    ]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.bands[0]?.nightly_amount, 8.5);
  });

  it("rejects overlapping inclusive ranges and ages above 17", () => {
    assert.deepEqual(
      parseAgeBandsForWrite([
        { ageFrom: "0", ageTo: "6", nightlyAmount: "0" },
        { ageFrom: "6", ageTo: "15", nightlyAmount: "8" },
      ]),
      { ok: false, reason: "not_contiguous" },
    );
    assert.deepEqual(
      parseAgeBandsForWrite([
        { ageFrom: "0", ageTo: "18", nightlyAmount: "0" },
      ]),
      { ok: false, reason: "invalid_age" },
    );
  });
});

describe("age band form rows", () => {
  it("round-trips stored half-open bounds to inclusive ages", () => {
    assert.deepEqual(
      ageBandToFormRow({
        code: "infant",
        ageMin: 0,
        ageMax: 6,
        nightlyAmount: 0,
        countsTowardCapacity: false,
        countsTowardIncluded: false,
      }),
      {
        code: "infant",
        ageFrom: "0",
        ageTo: "5",
        nightlyAmount: "0",
        countsTowardCapacity: false,
        countsTowardIncluded: false,
      },
    );
  });

  it("starts the next band after the previous inclusive end", () => {
    const next = emptyAgeBandFormRow({
      code: "infant",
      ageFrom: "0",
      ageTo: "5",
      nightlyAmount: "0",
      countsTowardCapacity: false,
      countsTowardIncluded: false,
    });
    assert.equal(next.ageFrom, "6");
  });
});
