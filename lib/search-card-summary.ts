/**
 * Guest search card extras derived from existing site + park amenity rows.
 * Same-site rule matches search: water, sewer, and amp must sit on one site.
 */

import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";
import { isElectricityAmp } from "@/lib/electricity-amps";

export type CampgroundHookupBadge = "full50" | "full30" | "full" | "electric";

export type SearchCardSiteInput = {
  campgroundId: string;
  maxRigLengthFt: number | null;
  electricityAmps: readonly number[];
  hasWater: boolean;
  hasSewer: boolean;
};

export type SearchCardParkAmenityInput = {
  campgroundId: string;
  code: string;
};

export type SearchCardSummary = {
  hookupBadge: CampgroundHookupBadge | null;
  maxRigLengthFt: number | null;
  specAmenityCodes: string[];
};

const SPEC_AMENITY_PRIORITY = [
  "DUMP_STATION",
  "PLAYGROUND",
  "WIFI",
  "FIRE_PIT",
  "POOL",
  "SOCCER",
  "PET_FRIENDLY",
] as const;

const EXCLUDED_SPEC_CODES = new Set(["WATER", "SEWER", "ELECTRICITY"]);

const SPEC_TAG_LIMIT = 3;

function siteHasAmp(amps: readonly number[], amp: number): boolean {
  return amps.some((value) => value === amp);
}

function hookupBadgeForSites(
  sites: readonly SearchCardSiteInput[],
): CampgroundHookupBadge | null {
  let full50 = false;
  let full30 = false;
  let full = false;
  let electric = false;
  for (const site of sites) {
    const amps = site.electricityAmps.filter(isElectricityAmp);
    if (amps.length > 0) electric = true;
    if (site.hasWater && site.hasSewer) {
      full = true;
      if (siteHasAmp(amps, 50)) full50 = true;
      if (siteHasAmp(amps, 30)) full30 = true;
    }
  }
  if (full50) return "full50";
  if (full30) return "full30";
  if (full) return "full";
  if (electric) return "electric";
  return null;
}

function maxRigLengthFt(sites: readonly SearchCardSiteInput[]): number | null {
  let max: number | null = null;
  for (const site of sites) {
    const feet = site.maxRigLengthFt;
    if (feet == null || !Number.isFinite(feet) || feet <= 0) continue;
    if (max == null || feet > max) max = feet;
  }
  return max;
}

function specAmenityCodes(
  codes: readonly string[],
  hasRigTag: boolean,
): string[] {
  const unique = new Set<string>();
  for (const raw of codes) {
    const key = amenityCodeCanonicalKey(raw);
    if (!key || EXCLUDED_SPEC_CODES.has(key)) continue;
    unique.add(key);
  }
  const ranked = [...unique].sort((a, b) => {
    const ai = SPEC_AMENITY_PRIORITY.indexOf(
      a as (typeof SPEC_AMENITY_PRIORITY)[number],
    );
    const bi = SPEC_AMENITY_PRIORITY.indexOf(
      b as (typeof SPEC_AMENITY_PRIORITY)[number],
    );
    const aRank = ai === -1 ? SPEC_AMENITY_PRIORITY.length : ai;
    const bRank = bi === -1 ? SPEC_AMENITY_PRIORITY.length : bi;
    if (aRank !== bRank) return aRank - bRank;
    return a.localeCompare(b);
  });
  const limit = hasRigTag ? SPEC_TAG_LIMIT - 1 : SPEC_TAG_LIMIT;
  return ranked.slice(0, Math.max(0, limit));
}

export function summarizeSearchCards(
  campgroundIds: readonly string[],
  sites: readonly SearchCardSiteInput[],
  parkAmenities: readonly SearchCardParkAmenityInput[],
): Map<string, SearchCardSummary> {
  const sitesByPark = new Map<string, SearchCardSiteInput[]>();
  for (const site of sites) {
    const list = sitesByPark.get(site.campgroundId);
    if (list) list.push(site);
    else sitesByPark.set(site.campgroundId, [site]);
  }
  const amenitiesByPark = new Map<string, string[]>();
  for (const row of parkAmenities) {
    const list = amenitiesByPark.get(row.campgroundId);
    if (list) list.push(row.code);
    else amenitiesByPark.set(row.campgroundId, [row.code]);
  }

  const summaries = new Map<string, SearchCardSummary>();
  for (const id of campgroundIds) {
    const parkSites = sitesByPark.get(id) ?? [];
    const rig = maxRigLengthFt(parkSites);
    summaries.set(id, {
      hookupBadge: hookupBadgeForSites(parkSites),
      maxRigLengthFt: rig,
      specAmenityCodes: specAmenityCodes(
        amenitiesByPark.get(id) ?? [],
        rig != null,
      ),
    });
  }
  return summaries;
}

export function chunkIds(ids: readonly string[], size: number): string[][] {
  if (size <= 0) return ids.length === 0 ? [] : [[...ids]];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}
