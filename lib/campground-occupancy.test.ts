import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultOccupancyRange,
  formatOccupancyPercent,
  OCCUPANCY_MAX_NIGHTS,
  overlapNights,
  parseOccupancyRange,
  resolveOccupancyRangeFromSearchParams,
} from "./campground-occupancy";
import { addUtcDays } from "./site-availability-blocks";

describe("defaultOccupancyRange", () => {
  it("uses the calendar month of the injected now (UTC getters)", () => {
    const range = defaultOccupancyRange(
      new Date(Date.UTC(2026, 2, 15, 12, 0, 0)),
    );
    assert.equal(range.from, "2026-03-01");
    assert.equal(range.lastNight, "2026-03-31");
    assert.equal(range.toExclusive, "2026-04-01");
    assert.equal(range.nights, 31);
  });
});

describe("parseOccupancyRange", () => {
  it("accepts inclusive first/last night", () => {
    const parsed = parseOccupancyRange({
      from: "2026-07-01",
      lastNight: "2026-07-03",
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.toExclusive, "2026-07-04");
    assert.equal(parsed.nights, 3);
  });

  it("rejects inverted or empty ranges", () => {
    assert.equal(
      parseOccupancyRange({ from: "2026-07-03", lastNight: "2026-07-01" }).ok,
      false,
    );
  });

  it("rejects ranges longer than the SQL cap", () => {
    const from = "2026-01-01";
    const lastNight = addUtcDays(from, OCCUPANCY_MAX_NIGHTS);
    const tooLong = parseOccupancyRange({ from, lastNight });
    assert.equal(tooLong.ok, false);
    if (tooLong.ok) return;
    assert.equal(tooLong.reason, "too_long");
  });
});

describe("resolveOccupancyRangeFromSearchParams", () => {
  it("defaults when both params are absent", () => {
    const resolved = resolveOccupancyRangeFromSearchParams({});
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal("defaulted" in resolved && resolved.defaulted, true);
  });

  it("defaults to the park/operator local month on a Canadian month-end evening", () => {
    // 2026-03-31 23:30 America/Toronto = 2026-04-01 03:30 UTC — UTC month would be April.
    const resolved = resolveOccupancyRangeFromSearchParams(
      {},
      {
        timeZone: "America/Toronto",
        now: new Date("2026-04-01T03:30:00.000Z"),
      },
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.from, "2026-03-01");
    assert.equal(resolved.lastNight, "2026-03-31");
  });

  it("uses an explicit park timezone", () => {
    // Still March in Vancouver; would already be April in UTC.
    const resolved = resolveOccupancyRangeFromSearchParams(
      {},
      {
        timeZone: "America/Vancouver",
        now: new Date("2026-04-01T04:30:00.000Z"),
      },
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.from, "2026-03-01");
    assert.equal(resolved.lastNight, "2026-03-31");
  });

  it("falls back when timeZone is empty (no RangeError)", () => {
    // Empty must go through resolveParkTimeZone, not straight into Intl.
    const resolved = resolveOccupancyRangeFromSearchParams(
      {},
      {
        timeZone: "",
        now: new Date("2026-04-01T03:30:00.000Z"),
      },
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.from, "2026-03-01");
    assert.equal(resolved.lastNight, "2026-03-31");
  });

  it("defaults across a year rollover in Toronto", () => {
    // 2026-12-31 23:30 America/Toronto = 2027-01-01 04:30 UTC
    const resolved = resolveOccupancyRangeFromSearchParams(
      {},
      {
        timeZone: "America/Toronto",
        now: new Date("2027-01-01T04:30:00.000Z"),
      },
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.from, "2026-12-01");
    assert.equal(resolved.lastNight, "2026-12-31");
  });

  it("does not over-correct early morning on the 1st in Toronto", () => {
    // 2026-04-01 00:30 EDT = 2026-04-01 04:30 UTC — already April locally.
    const resolved = resolveOccupancyRangeFromSearchParams(
      {},
      {
        timeZone: "America/Toronto",
        now: new Date("2026-04-01T04:30:00.000Z"),
      },
    );
    assert.equal(resolved.ok, true);
    if (!resolved.ok) return;
    assert.equal(resolved.from, "2026-04-01");
    assert.equal(resolved.lastNight, "2026-04-30");
  });

  it("requires both params when either is present", () => {
    const resolved = resolveOccupancyRangeFromSearchParams({
      from: "2026-07-01",
    });
    assert.equal(resolved.ok, false);
  });
});

describe("overlapNights", () => {
  it("counts partial overlap of half-open ranges", () => {
    assert.equal(
      overlapNights("2026-07-01", "2026-07-05", "2026-07-03", "2026-07-10"),
      2,
    );
    assert.equal(
      overlapNights("2026-07-01", "2026-07-05", "2026-07-05", "2026-07-10"),
      0,
    );
  });
});

describe("formatOccupancyPercent", () => {
  it("formats finite rates and dashes null", () => {
    assert.equal(formatOccupancyPercent(0.125, "en-CA"), "12.5%");
    assert.equal(formatOccupancyPercent(null, "en-CA"), "—");
  });
});
