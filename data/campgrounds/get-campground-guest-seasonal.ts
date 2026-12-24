import { ActionResult, resultSuccess } from "@/lib/errors";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { parseSiteStayMode, type SiteStayMode } from "@/lib/seasonal";
import { cache } from "react";

export type GuestSeasonalSite = {
  siteId: string;
  siteName: string;
  stayMode: SiteStayMode;
  seasonalRate: number;
  available: boolean;
};

export type GuestSeasonalSeason = {
  seasonId: string;
  seasonName: string;
  startDate: string;
  endDate: string;
  seasonalRate: number | null;
  sites: GuestSeasonalSite[];
};

type GuestSeasonalRpcRow = {
  season_id: string;
  season_name: string;
  start_date: string;
  end_date: string;
  site_id: string;
  site_name: string;
  stay_mode: string;
  seasonal_rate: number | string;
  available: boolean;
};

export const getCampgroundGuestSeasonal = cache(
  async (
    campgroundId: string,
  ): Promise<ActionResult<GuestSeasonalSeason[]>> => {
    try {
      const supabase = await createClient();
      const result = await handleDbResponse(
        supabase.rpc("list_guest_campground_seasonal", {
          p_campground_id: campgroundId,
        }),
      );
      if (!result.success) return result;

      const seasons = new Map<string, GuestSeasonalSeason>();
      for (const raw of (result.data ?? []) as GuestSeasonalRpcRow[]) {
        const rate = Number(raw.seasonal_rate);
        if (!Number.isFinite(rate)) continue;
        const mode = parseSiteStayMode(raw.stay_mode);
        if (!mode) continue;
        let season = seasons.get(String(raw.season_id));
        if (!season) {
          season = {
            seasonId: String(raw.season_id),
            seasonName: String(raw.season_name),
            startDate: String(raw.start_date).slice(0, 10),
            endDate: String(raw.end_date).slice(0, 10),
            seasonalRate: null,
            sites: [],
          };
          seasons.set(season.seasonId, season);
        }
        const available = raw.available === true;
        season.sites.push({
          siteId: String(raw.site_id),
          siteName: String(raw.site_name),
          stayMode: mode,
          seasonalRate: rate,
          available,
        });
        if (available) {
          season.seasonalRate =
            season.seasonalRate == null
              ? rate
              : Math.min(season.seasonalRate, rate);
        }
      }

      return resultSuccess([...seasons.values()]);
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
