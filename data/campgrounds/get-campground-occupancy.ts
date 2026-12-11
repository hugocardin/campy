import "server-only";

import type { OccupancyRange } from "@/lib/campground-occupancy";
import {
  summarizeOccupancySites,
  type OccupancySiteRow,
  type OccupancySummary,
} from "@/lib/campground-occupancy-summary";
import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

export type CampgroundOccupancySummary = OccupancySummary;
export type CampgroundOccupancySiteRow = OccupancySiteRow;

export type CampgroundOccupancyPayload = {
  range: OccupancyRange;
  summary: OccupancySummary;
  sites: OccupancySiteRow[];
};

type SiteRpcRow = {
  site_id: string;
  site_name: string;
  capacity_site_nights: number;
  booked_site_nights: number;
  pending_site_nights: number;
  blocked_site_nights: number;
  occupancy_rate: number | string | null;
  revenue_confirmed: number | string;
};

function toNumber(value: number | string | null | undefined): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function mapSite(row: SiteRpcRow): OccupancySiteRow {
  return {
    siteId: row.site_id,
    siteName: row.site_name,
    capacityNights: row.capacity_site_nights,
    bookedSiteNights: row.booked_site_nights,
    pendingSiteNights: row.pending_site_nights,
    blockedSiteNights: row.blocked_site_nights,
    occupancyRate: toNumber(row.occupancy_rate),
    revenueConfirmed: toNumber(row.revenue_confirmed) ?? 0,
  };
}

/**
 * Park occupancy for park ops (E3/#143). One DEFINER RPC
 * (`campground_occupancy_by_site`); park totals are derived in TS so the
 * summary and table share one snapshot. Capacity and revenue rules live in SQL;
 * TS sums per-site capacity nights + revenue.
 */
export const getCampgroundOccupancy = cache(
  async (
    campgroundId: string,
    range: OccupancyRange,
    currency: string,
  ): Promise<ActionResult<CampgroundOccupancyPayload>> => {
    try {
      const supabase = await createClient();
      const { data, error } = await supabase.rpc(
        "campground_occupancy_by_site",
        {
          p_campground_id: campgroundId,
          p_from: range.from,
          p_to: range.toExclusive,
        },
      );

      if (error) {
        return mapPostgrestError(error);
      }

      const sites = ((data ?? []) as SiteRpcRow[]).map(mapSite);
      const summary = summarizeOccupancySites({
        campgroundId,
        currency,
        range,
        sites,
      });

      return resultSuccess({ range, summary, sites });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
