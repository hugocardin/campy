import "server-only";

import type { OccupancyRange } from "@/lib/campground-occupancy";
import {
  ActionResult,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

export type CampgroundOccupancySummary = {
  campgroundId: string;
  rangeFrom: string;
  rangeTo: string;
  currency: string;
  siteCount: number;
  nightCount: number;
  capacitySiteNights: number;
  bookedSiteNights: number;
  pendingSiteNights: number;
  blockedSiteNights: number;
  occupancyRate: number | null;
  revenueConfirmed: number;
};

export type CampgroundOccupancySiteRow = {
  siteId: string;
  siteName: string;
  nightCount: number;
  bookedSiteNights: number;
  pendingSiteNights: number;
  blockedSiteNights: number;
  occupancyRate: number | null;
  revenueConfirmed: number;
};

export type CampgroundOccupancyPayload = {
  range: OccupancyRange;
  summary: CampgroundOccupancySummary;
  sites: CampgroundOccupancySiteRow[];
};

type SummaryRpcRow = {
  campground_id: string;
  range_from: string;
  range_to: string;
  currency: string;
  site_count: number;
  night_count: number;
  capacity_site_nights: number;
  booked_site_nights: number;
  pending_site_nights: number;
  blocked_site_nights: number;
  occupancy_rate: number | string | null;
  revenue_confirmed: number | string;
};

type SiteRpcRow = {
  site_id: string;
  site_name: string;
  night_count: number;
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

function mapSummary(row: SummaryRpcRow): CampgroundOccupancySummary {
  return {
    campgroundId: row.campground_id,
    rangeFrom: row.range_from,
    rangeTo: row.range_to,
    currency: row.currency,
    siteCount: row.site_count,
    nightCount: row.night_count,
    capacitySiteNights: row.capacity_site_nights,
    bookedSiteNights: row.booked_site_nights,
    pendingSiteNights: row.pending_site_nights,
    blockedSiteNights: row.blocked_site_nights,
    occupancyRate: toNumber(row.occupancy_rate),
    revenueConfirmed: toNumber(row.revenue_confirmed) ?? 0,
  };
}

function mapSite(row: SiteRpcRow): CampgroundOccupancySiteRow {
  return {
    siteId: row.site_id,
    siteName: row.site_name,
    nightCount: row.night_count,
    bookedSiteNights: row.booked_site_nights,
    pendingSiteNights: row.pending_site_nights,
    blockedSiteNights: row.blocked_site_nights,
    occupancyRate: toNumber(row.occupancy_rate),
    revenueConfirmed: toNumber(row.revenue_confirmed) ?? 0,
  };
}

/**
 * Park occupancy stub for park ops (E3). Calls DEFINER RPCs gated by
 * can_manage_campground — support admin can read any park without a
 * bookings SELECT policy of their own.
 */
export const getCampgroundOccupancy = cache(
  async (
    campgroundId: string,
    range: OccupancyRange,
  ): Promise<ActionResult<CampgroundOccupancyPayload>> => {
    try {
      const supabase = await createClient();
      const args = {
        p_campground_id: campgroundId,
        p_from: range.from,
        p_to: range.toExclusive,
      };

      const [summaryRes, sitesRes] = await Promise.all([
        supabase.rpc("campground_occupancy_summary", args),
        supabase.rpc("campground_occupancy_by_site", args),
      ]);

      if (summaryRes.error) {
        return mapPostgrestError(summaryRes.error);
      }
      if (sitesRes.error) {
        return mapPostgrestError(sitesRes.error);
      }

      const summaryRows = (summaryRes.data ?? []) as SummaryRpcRow[];
      const summaryRow = summaryRows[0];
      if (!summaryRow) {
        return resultError(DbErrorCode.DB_NOT_FOUND);
      }

      const sites = ((sitesRes.data ?? []) as SiteRpcRow[]).map(mapSite);

      return resultSuccess({
        range,
        summary: mapSummary(summaryRow),
        sites,
      });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
