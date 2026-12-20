import "server-only";

import type { Campground } from "@/entities/campground";
import {
  chunkIds,
  summarizeSearchCards,
  type SearchCardParkAmenityInput,
  type SearchCardSiteInput,
} from "@/lib/search-card-summary";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

const ID_CHUNK = 80;

type SiteRow = {
  id: string;
  campground_id: string;
  max_rig_length: number | null;
  electricity_amps: number[] | null;
};

type SiteAmenityRow = {
  site_id: string;
  amenities: { code: string } | { code: string }[] | null;
};

type ParkAmenityRow = {
  campground_id: string;
  amenities: { code: string } | { code: string }[] | null;
};

function amenityCode(
  value: { code: string } | { code: string }[] | null,
): string | null {
  const row = Array.isArray(value) ? value[0] : value;
  const code = row?.code?.trim();
  return code ? code : null;
}

async function loadSites(
  campgroundIds: readonly string[],
): Promise<SiteRow[] | null> {
  const supabase = await createClient();
  const rows: SiteRow[] = [];
  for (const chunk of chunkIds(campgroundIds, ID_CHUNK)) {
    const result = await handleDbResponse(
      supabase
        .from("sites")
        .select("id, campground_id, max_rig_length, electricity_amps")
        .in("campground_id", chunk),
    );
    if (!result.success) return null;
    rows.push(...((result.data as SiteRow[]) ?? []));
  }
  return rows;
}

async function loadSiteHookups(
  siteIds: readonly string[],
): Promise<Map<string, { water: boolean; sewer: boolean }> | null> {
  const hookups = new Map<string, { water: boolean; sewer: boolean }>();
  if (siteIds.length === 0) return hookups;
  const supabase = await createClient();
  for (const chunk of chunkIds(siteIds, ID_CHUNK)) {
    const result = await handleDbResponse(
      supabase
        .from("site_amenities")
        .select("site_id, amenities!inner(code)")
        .in("site_id", chunk),
    );
    if (!result.success) return null;
    for (const row of (result.data as SiteAmenityRow[]) ?? []) {
      const code = amenityCode(row.amenities)?.toUpperCase();
      if (code !== "WATER" && code !== "SEWER") continue;
      const current = hookups.get(row.site_id) ?? {
        water: false,
        sewer: false,
      };
      if (code === "WATER") current.water = true;
      if (code === "SEWER") current.sewer = true;
      hookups.set(row.site_id, current);
    }
  }
  return hookups;
}

async function loadParkAmenities(
  campgroundIds: readonly string[],
): Promise<SearchCardParkAmenityInput[] | null> {
  const supabase = await createClient();
  const rows: SearchCardParkAmenityInput[] = [];
  for (const chunk of chunkIds(campgroundIds, ID_CHUNK)) {
    const result = await handleDbResponse(
      supabase
        .from("campground_amenities")
        .select("campground_id, amenities!inner(code)")
        .in("campground_id", chunk),
    );
    if (!result.success) return null;
    for (const row of (result.data as ParkAmenityRow[]) ?? []) {
      const code = amenityCode(row.amenities);
      if (!code) continue;
      rows.push({ campgroundId: row.campground_id, code });
    }
  }
  return rows;
}

/**
 * Attach hookup / spec extras from existing guest-readable site and amenity
 * rows. Search still succeeds when this follow-up read fails.
 */
export async function withSearchCardExtras(
  campgrounds: Campground[],
): Promise<Campground[]> {
  if (campgrounds.length === 0) return campgrounds;
  try {
    const ids = campgrounds.map((campground) => campground.id);
    const sites = await loadSites(ids);
    if (sites == null) return campgrounds;
    const hookups = await loadSiteHookups(sites.map((site) => site.id));
    if (hookups == null) return campgrounds;
    const parkAmenities = await loadParkAmenities(ids);
    if (parkAmenities == null) return campgrounds;

    const siteInputs: SearchCardSiteInput[] = sites.map((site) => {
      const flags = hookups.get(site.id);
      return {
        campgroundId: site.campground_id,
        maxRigLengthFt: site.max_rig_length,
        electricityAmps: site.electricity_amps ?? [],
        hasWater: Boolean(flags?.water),
        hasSewer: Boolean(flags?.sewer),
      };
    });
    const summaries = summarizeSearchCards(ids, siteInputs, parkAmenities);
    return campgrounds.map((campground) => {
      const summary = summaries.get(campground.id);
      if (!summary) return campground;
      return {
        ...campground,
        hookupBadge: summary.hookupBadge,
        maxRigLengthFt: summary.maxRigLengthFt,
        specAmenityCodes: summary.specAmenityCodes,
      };
    });
  } catch (err) {
    handleUnexpectedError(err);
    return campgrounds;
  }
}
