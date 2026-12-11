/**
 * Derive park occupancy totals from per-site rows (E3).
 * Keeps the UI on one RPC snapshot so park totals match the table.
 */

import type { OccupancyRange } from "@/lib/campground-occupancy";

export type OccupancySiteRow = {
  siteId: string;
  siteName: string;
  /** Capacity site-nights in range (lifetime-clamped; SQL `capacity_site_nights`). */
  capacityNights: number;
  bookedSiteNights: number;
  pendingSiteNights: number;
  blockedSiteNights: number;
  occupancyRate: number | null;
  revenueConfirmed: number;
};

export type OccupancySummary = {
  campgroundId: string;
  rangeFrom: string;
  rangeTo: string;
  currency: string;
  siteCount: number;
  /** Calendar nights in the requested window (`range.nights`). */
  nightCount: number;
  capacitySiteNights: number;
  bookedSiteNights: number;
  pendingSiteNights: number;
  blockedSiteNights: number;
  occupancyRate: number | null;
  revenueConfirmed: number;
};

export function summarizeOccupancySites(options: {
  campgroundId: string;
  currency: string;
  range: OccupancyRange;
  sites: OccupancySiteRow[];
}): OccupancySummary {
  const { campgroundId, currency, range, sites } = options;
  const siteCount = sites.length;
  const nightCount = range.nights;
  const bookedSiteNights = sites.reduce((n, s) => n + s.bookedSiteNights, 0);
  const pendingSiteNights = sites.reduce((n, s) => n + s.pendingSiteNights, 0);
  const blockedSiteNights = sites.reduce((n, s) => n + s.blockedSiteNights, 0);
  const revenueConfirmed = roundMoney(
    sites.reduce((n, s) => n + s.revenueConfirmed, 0),
  );
  // Sum per-site capacity (lifetime-clamped), not siteCount × window nights.
  const capacitySiteNights = sites.reduce((n, s) => n + s.capacityNights, 0);

  return {
    campgroundId,
    rangeFrom: range.from,
    rangeTo: range.toExclusive,
    currency,
    siteCount,
    nightCount,
    capacitySiteNights,
    bookedSiteNights,
    pendingSiteNights,
    blockedSiteNights,
    occupancyRate:
      capacitySiteNights === 0
        ? null
        : roundRate(bookedSiteNights / capacitySiteNights),
    revenueConfirmed,
  };
}

function roundRate(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}
