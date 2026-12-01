import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOOKING_MAX_NIGHTS,
  bookingTodayUtcDate,
  estimateBookingTotal,
  parseCreateBookingStay,
} from "./create";

describe("parseCreateBookingStay", () => {
  it("converts inclusive last night to exclusive check_out", () => {
    const result = parseCreateBookingStay(
      { checkIn: "2030-06-01", lastNight: "2030-06-03" },
      { todayUtc: "2030-01-01", minStayNights: 1 },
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
      { todayUtc: "2030-01-01" },
    );
    assert.deepEqual(result, { ok: false, reason: "in_past" });
  });

  it("rejects below min stay", () => {
    const result = parseCreateBookingStay(
      { checkIn: "2030-06-01", lastNight: "2030-06-01" },
      { todayUtc: "2030-01-01", minStayNights: 2 },
    );
    assert.deepEqual(result, { ok: false, reason: "below_min_stay" });
  });

  it("rejects over max nights", () => {
    const long = parseCreateBookingStay(
      { checkIn: "2030-01-01", lastNight: "2030-04-15" },
      { todayUtc: "2029-12-01" },
    );
    assert.equal(long.ok, false);
    if (long.ok) return;
    assert.equal(long.reason, "too_long");
    assert.ok(BOOKING_MAX_NIGHTS >= 1);
  });
});

describe("bookingTodayUtcDate", () => {
  it("formats UTC calendar date", () => {
    assert.equal(
      bookingTodayUtcDate(new Date(Date.UTC(2026, 11, 1, 15, 0, 0))),
      "2026-12-01",
    );
  });
});

describe("estimateBookingTotal", () => {
  it("rounds to cents", () => {
    assert.equal(estimateBookingTotal(12.5, 3), 37.5);
    assert.equal(estimateBookingTotal(10.333, 2), 20.67);
  });
});
