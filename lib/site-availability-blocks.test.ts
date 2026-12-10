import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addUtcDays,
  availabilityListFloorUtcDate,
  inclusiveLastNight,
  isIsoDateString,
  nightIsBlocked,
  nightsBetween,
  normalizeAvailabilityNote,
  parseBulkBlockIds,
  parseBulkSiteIds,
  parseBulkUuids,
  parseSiteAvailabilityBlockInput,
  shiftUtcMonth,
  SITE_AVAILABILITY_BULK_MAX_SITES,
  SITE_AVAILABILITY_MAX_NIGHTS,
  SITE_AVAILABILITY_NOTE_MAX,
  utcDaysInMonth,
  utcMonthBeforeFloor,
  utcMonthBeforeListFloor,
} from "./site-availability-blocks";

const SAMPLE_UUID_A = "11111111-1111-4111-8111-111111111111";
const SAMPLE_UUID_B = "22222222-2222-4222-8222-222222222222";

function isUuidForTest(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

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

describe("parseBulkUuids / parseBulkSiteIds / parseBulkBlockIds", () => {
  it("accepts unique uuid lists", () => {
    assert.deepEqual(
      parseBulkUuids([SAMPLE_UUID_A, SAMPLE_UUID_B], isUuidForTest, 10),
      { ok: true, ids: [SAMPLE_UUID_A, SAMPLE_UUID_B] },
    );
    assert.deepEqual(parseBulkSiteIds([SAMPLE_UUID_A, SAMPLE_UUID_B], isUuidForTest), {
      ok: true,
      siteIds: [SAMPLE_UUID_A, SAMPLE_UUID_B],
    });
    assert.deepEqual(
      parseBulkBlockIds([SAMPLE_UUID_A], isUuidForTest),
      { ok: true, blockIds: [SAMPLE_UUID_A] },
    );
  });

  it("rejects empty, duplicate, invalid, and oversized lists", () => {
    assert.equal(parseBulkSiteIds([], isUuidForTest).ok, false);
    assert.equal(
      parseBulkSiteIds([SAMPLE_UUID_A, SAMPLE_UUID_A], isUuidForTest).ok,
      false,
    );
    assert.equal(parseBulkSiteIds(["not-a-uuid"], isUuidForTest).ok, false);
    const tooMany = Array.from(
      { length: SITE_AVAILABILITY_BULK_MAX_SITES + 1 },
      (_, i) =>
        `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
    );
    assert.equal(parseBulkSiteIds(tooMany, isUuidForTest).ok, false);
  });
});

describe("nightIsBlocked / utcDaysInMonth / shiftUtcMonth / floor month", () => {
  it("tests half-open night membership", () => {
    assert.equal(nightIsBlocked("2026-07-04", "2026-07-04", "2026-07-06"), true);
    assert.equal(nightIsBlocked("2026-07-05", "2026-07-04", "2026-07-06"), true);
    assert.equal(nightIsBlocked("2026-07-06", "2026-07-04", "2026-07-06"), false);
  });

  it("lists UTC days in a month and shifts months", () => {
    const feb = utcDaysInMonth(2026, 2);
    assert.equal(feb.length, 28);
    assert.equal(feb[0], "2026-02-01");
    assert.equal(feb.at(-1), "2026-02-28");
    assert.deepEqual(shiftUtcMonth(2026, 1, -1), { year: 2025, month: 12 });
    assert.deepEqual(shiftUtcMonth(2025, 12, 1), { year: 2026, month: 1 });
  });

  it("detects months before the availability list floor", () => {
    const now = new Date(Date.UTC(2026, 6, 4, 15, 0, 0));
    // Floor is 2026-07-03 → July is OK; June is before floor.
    assert.equal(utcMonthBeforeFloor(2026, 7, now), false);
    assert.equal(utcMonthBeforeFloor(2026, 6, now), true);
    assert.equal(utcMonthBeforeListFloor(2026, 7, "2026-07-03"), false);
    assert.equal(utcMonthBeforeListFloor(2026, 6, "2026-07-03"), true);
    // Malformed floor: do not treat as before-floor (prev-month stays enabled).
    assert.equal(utcMonthBeforeListFloor(2026, 6, "not-a-date"), false);
  });
});
