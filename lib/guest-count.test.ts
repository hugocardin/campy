import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GUEST_COUNT_MAX,
  GUEST_COUNT_MIN,
  formatGuestCountParam,
  normalizeGuestCount,
  parseGuestCount,
} from "./guest-count";

describe("parseGuestCount / formatGuestCountParam", () => {
  it("accepts integers in range", () => {
    assert.equal(parseGuestCount("1"), 1);
    assert.equal(parseGuestCount("20"), 20);
    assert.equal(parseGuestCount(" 3 "), 3);
  });

  it("rejects junk, zero, floats, and out of range", () => {
    assert.equal(parseGuestCount(""), undefined);
    assert.equal(parseGuestCount(undefined), undefined);
    assert.equal(parseGuestCount("0"), undefined);
    assert.equal(parseGuestCount("-1"), undefined);
    assert.equal(parseGuestCount("2.5"), undefined);
    assert.equal(parseGuestCount("21"), undefined);
    assert.equal(parseGuestCount("abc"), undefined);
  });

  it("round-trips format", () => {
    assert.equal(formatGuestCountParam(4), "4");
    assert.equal(formatGuestCountParam(GUEST_COUNT_MIN), "1");
    assert.equal(formatGuestCountParam(GUEST_COUNT_MAX), "20");
    assert.equal(formatGuestCountParam(undefined), undefined);
    assert.equal(formatGuestCountParam(0), undefined);
  });
});

describe("normalizeGuestCount", () => {
  it("accepts numbers and digit strings in range", () => {
    assert.equal(normalizeGuestCount(4), 4);
    assert.equal(normalizeGuestCount("4"), 4);
    assert.equal(normalizeGuestCount(" 2 "), 2);
  });

  it("rejects out-of-range / junk / non-string non-number", () => {
    assert.equal(normalizeGuestCount(0), undefined);
    assert.equal(normalizeGuestCount(21), undefined);
    assert.equal(normalizeGuestCount(2.5), undefined);
    assert.equal(normalizeGuestCount(null), undefined);
    assert.equal(normalizeGuestCount({}), undefined);
  });
});
