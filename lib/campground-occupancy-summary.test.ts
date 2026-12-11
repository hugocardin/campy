import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseOccupancyRange } from "./campground-occupancy";
import { summarizeOccupancySites } from "./campground-occupancy-summary";

describe("summarizeOccupancySites", () => {
  it("sums site rows into park totals", () => {
    const parsed = parseOccupancyRange({
      from: "2026-07-01",
      lastNight: "2026-07-10",
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const summary = summarizeOccupancySites({
      campgroundId: "11111111-1111-4111-8111-111111111111",
      currency: "CAD",
      range: parsed,
      sites: [
        {
          siteId: "a",
          siteName: "A",
          capacityNights: 10,
          bookedSiteNights: 4,
          pendingSiteNights: 1,
          blockedSiteNights: 2,
          occupancyRate: 0.4,
          revenueConfirmed: 100.55,
        },
        {
          siteId: "b",
          siteName: "B",
          // Site created mid-range → fewer capacity nights than the window.
          capacityNights: 4,
          bookedSiteNights: 0,
          pendingSiteNights: 0,
          blockedSiteNights: 3,
          occupancyRate: 0,
          revenueConfirmed: 0.1,
        },
      ],
    });

    assert.equal(summary.siteCount, 2);
    assert.equal(summary.nightCount, 10);
    assert.equal(summary.capacitySiteNights, 14);
    assert.equal(summary.bookedSiteNights, 4);
    assert.equal(summary.pendingSiteNights, 1);
    assert.equal(summary.blockedSiteNights, 5);
    assert.equal(summary.occupancyRate, 0.2857);
    assert.equal(summary.revenueConfirmed, 100.65);
  });

  it("returns null occupancy when there are no sites", () => {
    const parsed = parseOccupancyRange({
      from: "2026-07-01",
      lastNight: "2026-07-01",
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const summary = summarizeOccupancySites({
      campgroundId: "11111111-1111-4111-8111-111111111111",
      currency: "CAD",
      range: parsed,
      sites: [],
    });
    assert.equal(summary.capacitySiteNights, 0);
    assert.equal(summary.occupancyRate, null);
  });

  it("returns null occupancy when every site has zero capacity", () => {
    const parsed = parseOccupancyRange({
      from: "2026-01-01",
      lastNight: "2026-01-31",
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;

    const summary = summarizeOccupancySites({
      campgroundId: "11111111-1111-4111-8111-111111111111",
      currency: "CAD",
      range: parsed,
      sites: [
        {
          siteId: "a",
          siteName: "A",
          capacityNights: 0,
          bookedSiteNights: 0,
          pendingSiteNights: 0,
          blockedSiteNights: 0,
          occupancyRate: null,
          revenueConfirmed: 0,
        },
        {
          siteId: "b",
          siteName: "B",
          capacityNights: 0,
          bookedSiteNights: 0,
          pendingSiteNights: 0,
          blockedSiteNights: 0,
          occupancyRate: null,
          revenueConfirmed: 0,
        },
      ],
    });

    assert.equal(summary.siteCount, 2);
    assert.equal(summary.nightCount, 31);
    assert.equal(summary.capacitySiteNights, 0);
    assert.equal(summary.occupancyRate, null);
  });
});
