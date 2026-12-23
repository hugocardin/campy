import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOOKING_MAX_NIGHTS,
  bookingEarliestCheckInUtcDate,
  bookingTodayUtcDate,
  estimateBookingTotal,
  estimateStayTotal,
  parseCreateBookingStay,
} from "./create";

describe("parseCreateBookingStay", () => {
  it("converts inclusive last night to exclusive check_out", () => {
    const result = parseCreateBookingStay(
      { checkIn: "2030-06-01", lastNight: "2030-06-03" },
      { earliestCheckInUtc: "2030-01-01", minStayNights: 1 },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.checkIn, "2030-06-01");
    assert.equal(result.checkOut, "2030-06-04");
    assert.equal(result.nights, 3);
  });

  it("rejects past check-in", () => {
    const result = parseCreateBookingStay(
      { checkIn: "2020-01-01", lastNight: "2020-01-02" },
      { earliestCheckInUtc: "2030-01-01" },
    );
    assert.deepEqual(result, { ok: false, reason: "in_past" });
  });

  it("rejects malformed check-in and last night", () => {
    assert.deepEqual(
      parseCreateBookingStay(
        { checkIn: "06/01/2030", lastNight: "2030-06-03" },
        { earliestCheckInUtc: "2030-01-01" },
      ),
      { ok: false, reason: "invalid_check_in" },
    );
    assert.deepEqual(
      parseCreateBookingStay(
        { checkIn: "2030-06-01", lastNight: "not-a-date" },
        { earliestCheckInUtc: "2030-01-01" },
      ),
      { ok: false, reason: "invalid_last_night" },
    );
  });

  it("rejects last night before check-in", () => {
    assert.deepEqual(
      parseCreateBookingStay(
        { checkIn: "2030-06-03", lastNight: "2030-06-01" },
        { earliestCheckInUtc: "2030-01-01" },
      ),
      { ok: false, reason: "range" },
    );
  });

  it("allows UTC yesterday (Americas evening floor)", () => {
    const result = parseCreateBookingStay(
      { checkIn: "2030-01-01", lastNight: "2030-01-02" },
      { earliestCheckInUtc: "2030-01-01", minStayNights: 1 },
    );
    assert.equal(result.ok, true);
  });

  it("rejects below min stay", () => {
    const result = parseCreateBookingStay(
      { checkIn: "2030-06-01", lastNight: "2030-06-01" },
      { earliestCheckInUtc: "2030-01-01", minStayNights: 2 },
    );
    assert.deepEqual(result, { ok: false, reason: "below_min_stay" });
  });

  it("rejects over max nights", () => {
    const long = parseCreateBookingStay(
      { checkIn: "2030-01-01", lastNight: "2030-04-15" },
      { earliestCheckInUtc: "2029-12-01" },
    );
    assert.equal(long.ok, false);
    if (long.ok) return;
    assert.equal(long.reason, "too_long");
    assert.ok(BOOKING_MAX_NIGHTS >= 1);
  });
});

describe("bookingTodayUtcDate / earliest", () => {
  it("formats UTC calendar date", () => {
    assert.equal(
      bookingTodayUtcDate(new Date(Date.UTC(2026, 11, 1, 15, 0, 0))),
      "2026-12-01",
    );
  });

  it("earliest is today minus one UTC day", () => {
    assert.equal(
      bookingEarliestCheckInUtcDate(new Date(Date.UTC(2026, 11, 1, 15, 0, 0))),
      "2026-11-30",
    );
  });
});

describe("estimateBookingTotal / estimateStayTotal", () => {
  it("rounds to cents from base × nights", () => {
    assert.equal(estimateBookingTotal(12.5, 3), 37.5);
    assert.equal(estimateBookingTotal(10.333, 2), 20.67);
  });

  it("applies weekend rules for a stay window", () => {
    assert.equal(
      estimateStayTotal(
        40,
        { weekend: { multiplier: 1.5 } },
        "2030-06-07",
        "2030-06-10",
      ),
      160,
    );
  });

  it("applies per-person when guests set", () => {
    assert.equal(
      estimateStayTotal(
        40,
        { perPerson: { amount: 10, included: 2 } },
        "2030-06-05",
        "2030-06-07",
        4,
      ),
      120,
    );
  });
});
