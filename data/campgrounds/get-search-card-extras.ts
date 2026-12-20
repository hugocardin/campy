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
/** PostgREST default max rows. Page until a short page so extras are not truncated. */
const PAGE_SIZE = 1000;
const HOOKUP_CODES = ["WATER", "SEWER"] as const;

type SiteRow = {
  id: string;
  campground_id: string;
  max_rig_length: number | null;
  electricity_amps: number[] | null;
};

type SiteAmenityRow = {
  site_id: string;
  amenity_id: string;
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

async function fetchAllPages<T>(
  loadPage: (
    from: number,
    to: number,
  ) => Parameters<typeof handleDbResponse<T>>[0],
): Promise<T[] | null> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const result = await handleDbResponse(loadPage(from, from + PAGE_SIZE - 1));
    if (!result.success) return null;
    const page = result.data ?? [];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

async function loadSites(
  campgroundIds: readonly string[],
): Promise<SiteRow[] | null> {
  const supabase = await createClient();
  const pages = await Promise.all(
    chunkIds(campgroundIds, ID_CHUNK).map((chunk) =>
      fetchAllPages<SiteRow>((from, to) =>
        supabase
          .from("sites")
          .select("id, campground_id, max_rig_length, electricity_amps")
          .in("campground_id", chunk)
          .order("id")
          .range(from, to),
      ),
    ),
  );
  if (pages.some((page) => page == null)) return null;
  return pages.flatMap((page) => page ?? []);
}

async function loadSiteHookups(
  siteIds: readonly string[],
): Promise<Map<string, { water: boolean; sewer: boolean }> | null> {
  const hookups = new Map<string, { water: boolean; sewer: boolean }>();
  if (siteIds.length === 0) return hookups;

  const supabase = await createClient();
  const pages = await Promise.all(
    chunkIds(siteIds, ID_CHUNK).map((chunk) =>
      fetchAllPages<SiteAmenityRow>((from, to) =>
        supabase
          .from("site_amenities")
          .select("site_id, amenity_id, amenities!inner(code)")
          .in("site_id", chunk)
          .in("amenities.code", [...HOOKUP_CODES])
          .order("site_id")
          .order("amenity_id")
          .range(from, to),
      ),
    ),
  );
  if (pages.some((page) => page == null)) return null;

  for (const row of pages.flatMap((page) => page ?? [])) {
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
  return hookups;
}

async function loadParkAmenities(
  campgroundIds: readonly string[],
): Promise<SearchCardParkAmenityInput[] | null> {
  const supabase = await createClient();
  const pages = await Promise.all(
    chunkIds(campgroundIds, ID_CHUNK).map((chunk) =>
      fetchAllPages<ParkAmenityRow>((from, to) =>
        supabase
          .from("campground_amenities")
          .select("campground_id, amenities!inner(code)")
          .in("campground_id", chunk)
          .order("campground_id")
          .order("amenity_id")
          .range(from, to),
      ),
    ),
  );
  if (pages.some((page) => page == null)) return null;

  const rows: SearchCardParkAmenityInput[] = [];
  for (const row of pages.flatMap((page) => page ?? [])) {
    const code = amenityCode(row.amenities);
    if (!code) continue;
    rows.push({ campgroundId: row.campground_id, code });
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
    const [sites, parkAmenities] = await Promise.all([
      loadSites(ids),
      loadParkAmenities(ids),
    ]);
    if (sites == null || parkAmenities == null) return campgrounds;
    const hookups = await loadSiteHookups(sites.map((site) => site.id));
    if (hookups == null) return campgrounds;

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
