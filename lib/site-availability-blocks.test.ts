import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addUtcDays,
  availabilityListFloorUtcDate,
  inclusiveLastNight,
  isIsoDateString,
  nightsBetween,
  normalizeAvailabilityNote,
  parseSiteAvailabilityBlockInput,
  SITE_AVAILABILITY_MAX_NIGHTS,
  SITE_AVAILABILITY_NOTE_MAX,
} from "./site-availability-blocks";

describe("isIsoDateString", () => {
  it("accepts real calendar YYYY-MM-DD", () => {
    assert.equal(isIsoDateString("2026-07-04"), true);
    assert.equal(isIsoDateString("2026-02-28"), true);
  });

  it("rejects non-dates and impossible days", () => {
    assert.equal(isIsoDateString("2026-02-31"), false);
    assert.equal(isIsoDateString("2026-13-01"), false);
    assert.equal(isIsoDateString("07/04/2026"), false);
    assert.equal(isIsoDateString(""), false);
    assert.equal(isIsoDateString(null), false);
  });
});

describe("addUtcDays / inclusiveLastNight", () => {
  it("adds and subtracts calendar days in UTC", () => {
    assert.equal(addUtcDays("2026-07-04", 1), "2026-07-05");
    assert.equal(addUtcDays("2026-12-31", 1), "2027-01-01");
    assert.equal(inclusiveLastNight("2026-07-06"), "2026-07-05");
  });
});

describe("nightsBetween", () => {
  it("counts half-open nights", () => {
    assert.equal(nightsBetween("2026-07-04", "2026-07-05"), 1);
    assert.equal(nightsBetween("2026-07-04", "2026-07-07"), 3);
  });
});

describe("normalizeAvailabilityNote", () => {
  it("trims empty to null and keeps text", () => {
    assert.deepEqual(normalizeAvailabilityNote("  "), {
      ok: true,
      note: null,
    });
    assert.deepEqual(normalizeAvailabilityNote("  Maintenance  "), {
      ok: true,
      note: "Maintenance",
    });
  });

  it("rejects overlong, C0, and C1 control characters", () => {
    assert.equal(
      normalizeAvailabilityNote("x".repeat(SITE_AVAILABILITY_NOTE_MAX + 1)).ok,
      false,
    );
    assert.equal(normalizeAvailabilityNote("bad\nline").ok, false);
    assert.equal(normalizeAvailabilityNote("bad\u0085line").ok, false);
  });
});

describe("parseSiteAvailabilityBlockInput", () => {
  it("accepts inclusive first/last and stores exclusive ends_on", () => {
    const result = parseSiteAvailabilityBlockInput({
      firstNight: "2026-07-04",
      lastNight: "2026-07-04",
      note: " Closed for fireworks ",
    });
    assert.deepEqual(result, {
      ok: true,
      startsOn: "2026-07-04",
      endsOn: "2026-07-05",
      note: "Closed for fireworks",
      nights: 1,
      firstNight: "2026-07-04",
      lastNight: "2026-07-04",
    });
  });

  it("accepts a multi-night inclusive range", () => {
    const result = parseSiteAvailabilityBlockInput({
      firstNight: "2026-07-04",
      lastNight: "2026-07-06",
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.startsOn, "2026-07-04");
      assert.equal(result.endsOn, "2026-07-07");
      assert.equal(result.nights, 3);
    }
  });

  it("rejects inverted ranges", () => {
    assert.equal(
      parseSiteAvailabilityBlockInput({
        firstNight: "2026-07-05",
        lastNight: "2026-07-04",
      }).ok,
      false,
    );
  });

  it("rejects ranges longer than the max nights cap", () => {
    const firstNight = "2020-01-01";
    const lastNight = addUtcDays(
      firstNight,
      SITE_AVAILABILITY_MAX_NIGHTS,
    );
    const tooLong = parseSiteAvailabilityBlockInput({
      firstNight,
      lastNight,
    });
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) {
      assert.equal(tooLong.reason, "too_long");
    }
  });
});

describe("availabilityListFloorUtcDate", () => {
  it("returns UTC today minus one day", () => {
    const floor = availabilityListFloorUtcDate(
      new Date(Date.UTC(2026, 6, 4, 15, 0, 0)),
    );
    assert.equal(floor, "2026-07-03");
  });
});
