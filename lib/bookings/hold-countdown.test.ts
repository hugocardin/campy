import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatHoldRemaining,
  holdRemainingMs,
  isHoldExpired,
} from "./hold-countdown";

describe("holdRemainingMs", () => {
  it("returns remaining milliseconds until expiry", () => {
    const now = Date.parse("2030-01-01T00:00:00.000Z");
    assert.equal(
      holdRemainingMs("2030-01-01T00:00:30.000Z", now),
      30_000,
    );
  });

  it("clamps a past expiry to zero", () => {
    const now = Date.parse("2030-01-01T00:01:00.000Z");
    assert.equal(holdRemainingMs("2030-01-01T00:00:00.000Z", now), 0);
  });

  it("returns null for missing or invalid timestamps", () => {
    assert.equal(holdRemainingMs(null, Date.now()), null);
    assert.equal(holdRemainingMs("not-a-date", Date.now()), null);
  });
});

describe("isHoldExpired", () => {
  it("is true only when a parseable expiry is at or before now", () => {
    const now = Date.parse("2030-01-01T00:00:00.000Z");
    assert.equal(isHoldExpired("2030-01-01T00:00:00.000Z", now), true);
    assert.equal(isHoldExpired("2030-01-01T00:00:01.000Z", now), false);
    assert.equal(isHoldExpired(null, now), false);
  });

  it("does not treat a missing or invalid expiry as expired", () => {
    const now = Date.parse("2030-01-01T00:00:00.000Z");
    assert.equal(isHoldExpired(undefined, now), false);
    assert.equal(isHoldExpired("not-a-date", now), false);
    assert.equal(isHoldExpired("2030-01-01T00:00:00.000Z", Number.NaN), false);
  });
});

describe("formatHoldRemaining", () => {
  it("formats minutes and seconds", () => {
    assert.equal(formatHoldRemaining(0), "00:00");
    assert.equal(formatHoldRemaining(1_000), "00:01");
    assert.equal(formatHoldRemaining(65_000), "01:05");
  });

  it("includes hours when an hour or more remains", () => {
    assert.equal(formatHoldRemaining(3_661_000), "1:01:01");
  });

  it("rounds a partial second up so the display does not skip 00:01", () => {
    assert.equal(formatHoldRemaining(1), "00:01");
  });
});
