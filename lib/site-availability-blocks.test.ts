import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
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

  it("rejects overlong and control characters", () => {
    assert.equal(
      normalizeAvailabilityNote("x".repeat(SITE_AVAILABILITY_NOTE_MAX + 1)).ok,
      false,
    );
    assert.equal(normalizeAvailabilityNote("bad\nline").ok, false);
  });
});

describe("parseSiteAvailabilityBlockInput", () => {
  it("accepts a one-night block", () => {
    const result = parseSiteAvailabilityBlockInput({
      startsOn: "2026-07-04",
      endsOn: "2026-07-05",
      note: " Closed for fireworks ",
    });
    assert.deepEqual(result, {
      ok: true,
      startsOn: "2026-07-04",
      endsOn: "2026-07-05",
      note: "Closed for fireworks",
      nights: 1,
    });
  });

  it("rejects inverted and zero-night ranges", () => {
    assert.equal(
      parseSiteAvailabilityBlockInput({
        startsOn: "2026-07-05",
        endsOn: "2026-07-05",
      }).ok,
      false,
    );
    assert.equal(
      parseSiteAvailabilityBlockInput({
        startsOn: "2026-07-05",
        endsOn: "2026-07-04",
      }).ok,
      false,
    );
  });

  it("rejects ranges longer than the max nights cap", () => {
    const start = "2020-01-01";
    const endMs =
      Date.UTC(2020, 0, 1) +
      (SITE_AVAILABILITY_MAX_NIGHTS + 1) * 86_400_000;
    const end = new Date(endMs).toISOString().slice(0, 10);
    const tooLong = parseSiteAvailabilityBlockInput({
      startsOn: start,
      endsOn: end,
    });
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) {
      assert.equal(tooLong.reason, "too_long");
    }
  });
});
