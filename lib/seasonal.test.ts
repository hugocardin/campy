import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseSeasonDates,
  parseSeasonRateAmount,
  parseSiteStayMode,
  seasonBookingCheckOut,
} from "./seasonal";

describe("seasonal stay mode", () => {
  it("accepts the three stay modes", () => {
    assert.equal(parseSiteStayMode("both"), "both");
    assert.equal(parseSiteStayMode("Seasonal"), "seasonal");
    assert.equal(parseSiteStayMode("weekly"), undefined);
  });
});

describe("season rates and dates", () => {
  it("parses a season-total amount", () => {
    assert.equal(parseSeasonRateAmount("1200.50"), 1200.5);
    assert.equal(parseSeasonRateAmount("-1"), undefined);
  });

  it("requires an inclusive end date on or after the start", () => {
    assert.deepEqual(
      parseSeasonDates({
        startDate: "2027-05-01",
        endDate: "2027-09-30",
        renewalDeadline: "2027-03-01",
      }),
      {
        startDate: "2027-05-01",
        endDate: "2027-09-30",
        renewalDeadline: "2027-03-01",
      },
    );
    assert.equal(
      parseSeasonDates({
        startDate: "2027-09-30",
        endDate: "2027-05-01",
        renewalDeadline: "",
      }),
      undefined,
    );
  });

  it("stores the day after the inclusive end as checkout", () => {
    assert.equal(seasonBookingCheckOut("2027-09-30"), "2027-10-01");
  });
});
