import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { parseSiteStayMode, type SiteStayMode } from "@/lib/seasonal";
import { cache } from "react";

export type SeasonalSiteRow = {
  id: string;
  name: string;
  stayMode: SiteStayMode;
  siteTypeId: number;
  siteTypeCode: string;
};

export type SeasonalSeasonRow = {
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  renewalDeadline: string | null;
  active: boolean;
};

export type SeasonalTypeRateRow = {
  seasonId: string;
  siteTypeId: number;
  amount: number;
};

export type SeasonalSiteRateRow = {
  seasonId: string;
  siteId: string;
  amount: number;
};

type SeasonalRosterRpcRow = {
  booking_id: string;
  site_id: string;
  site_name: string;
  guest_name: string | null;
  status_name: string;
  total_price: number;
  check_in: string;
  check_out: string;
};

export type SeasonalRosterRow = {
  bookingId: string;
  siteId: string;
  siteName: string;
  guestName: string | null;
  statusName: string;
  totalPrice: number;
  checkIn: string;
  checkOut: string;
};

export type CampgroundSeasonalData = {
  sites: SeasonalSiteRow[];
  seasons: SeasonalSeasonRow[];
  typeRates: SeasonalTypeRateRow[];
  siteRates: SeasonalSiteRateRow[];
  roster: SeasonalRosterRow[];
  selectedSeasonId: string | null;
};

export const getCampgroundSeasonal = cache(
  async (
    campgroundId: string,
    seasonId?: string,
  ): Promise<ActionResult<CampgroundSeasonalData>> => {
    try {
      const supabase = await createClient();
      const sitesResult = await handleDbResponse(
        supabase
          .from("sites")
          .select("id, name, stay_mode, site_type_id, site_types!inner(code)")
          .eq("campground_id", campgroundId)
          .order("name"),
      );
      if (!sitesResult.success) return sitesResult;

      const seasonsResult = await handleDbResponse(
        supabase
          .from("campground_seasons")
          .select(
            "id, name, start_date, end_date, renewal_deadline, active",
          )
          .eq("campground_id", campgroundId)
          .order("start_date", { ascending: false }),
      );
      if (!seasonsResult.success) return seasonsResult;

      const seasons = (seasonsResult.data ?? []).map((row) => ({
        id: String(row.id),
        name: String(row.name),
        startDate: String(row.start_date),
        endDate: String(row.end_date),
        renewalDeadline:
          row.renewal_deadline == null ? null : String(row.renewal_deadline),
        active: row.active === true,
      }));

      const selected =
        seasons.find((season) => season.id === seasonId) ?? seasons[0] ?? null;

      const seasonIds = seasons.map((season) => season.id);
      let typeRates: SeasonalTypeRateRow[] = [];
      let siteRates: SeasonalSiteRateRow[] = [];
      if (seasonIds.length > 0) {
        const typeResult = await handleDbResponse(
          supabase
            .from("campground_season_site_type_rates")
            .select("season_id, site_type_id, amount")
            .in("season_id", seasonIds),
        );
        if (!typeResult.success) return typeResult;
        typeRates = (typeResult.data ?? []).map((row) => ({
          seasonId: String(row.season_id),
          siteTypeId: Number(row.site_type_id),
          amount: Number(row.amount),
        }));

        const siteRateResult = await handleDbResponse(
          supabase
            .from("campground_season_site_rates")
            .select("season_id, site_id, amount")
            .in("season_id", seasonIds),
        );
        if (!siteRateResult.success) return siteRateResult;
        siteRates = (siteRateResult.data ?? []).map((row) => ({
          seasonId: String(row.season_id),
          siteId: String(row.site_id),
          amount: Number(row.amount),
        }));
      }

      let roster: SeasonalRosterRow[] = [];
      if (selected) {
        const rosterResult = await handleDbResponse(
          supabase.rpc("list_seasonal_roster", { p_season_id: selected.id }),
        );
        if (!rosterResult.success) return rosterResult;
        roster = ((rosterResult.data ?? []) as SeasonalRosterRpcRow[]).map(
          (row) => ({
            bookingId: String(row.booking_id),
            siteId: String(row.site_id),
            siteName: String(row.site_name),
            guestName:
              typeof row.guest_name === "string" && row.guest_name.trim() !== ""
                ? row.guest_name
                : null,
            statusName: String(row.status_name),
            totalPrice: Number(row.total_price),
            checkIn: String(row.check_in),
            checkOut: String(row.check_out),
          }),
        );
      }

      const sites = (sitesResult.data ?? []).flatMap((row) => {
        const mode = parseSiteStayMode(row.stay_mode) ?? "nightly";
        const embed = row.site_types as { code?: unknown } | { code?: unknown }[];
        const code = Array.isArray(embed) ? embed[0]?.code : embed?.code;
        return [
          {
            id: String(row.id),
            name: String(row.name),
            stayMode: mode,
            siteTypeId: Number(row.site_type_id),
            siteTypeCode: typeof code === "string" ? code : "",
          },
        ];
      });

      return resultSuccess({
        sites,
        seasons,
        typeRates,
        siteRates,
        roster,
        selectedSeasonId: selected?.id ?? null,
      });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
