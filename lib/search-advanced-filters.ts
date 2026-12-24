import type { CampgroundSiteFilters } from "@/lib/campground-search";
import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";
import type { DrivewayType } from "@/lib/driveway-type";
import type { ElectricityAmpFilterOption } from "@/lib/electricity-amps";
import type { SearchSiteBucket } from "@/lib/search-site-buckets";
import type { RigLengthUnit } from "@/lib/site-rig-length";
import type { StayKind } from "@/lib/stay-kind";
import type { StayType } from "@/lib/stay-type";

/** Drawer fields used to decide whether Show should keep the applied count. */
export type AdvancedFiltersDraftSnapshot = {
  province: string;
  country: string;
  stayKind?: StayKind;
  stayType?: StayType;
  siteBuckets: readonly SearchSiteBucket[];
  amps: readonly ElectricityAmpFilterOption[];
  water: boolean;
  sewer: boolean;
  fullHookup: boolean;
  dumpStation: boolean;
  drivewayType?: DrivewayType;
  rigDraft: string;
  rigUnit: RigLengthUnit;
  maxPriceDraft: string;
  amenityCodes: readonly string[];
};

function sortedKeys(codes: readonly string[]): string {
  return [...codes]
    .map((code) => amenityCodeCanonicalKey(code))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b))
    .join(",");
}

/** True when the drawer draft still matches the snapshot taken on open. */
export function advancedFiltersDraftEqual(
  a: AdvancedFiltersDraftSnapshot,
  b: AdvancedFiltersDraftSnapshot,
): boolean {
  return (
    a.province === b.province &&
    a.country === b.country &&
    (a.stayKind ?? "") === (b.stayKind ?? "") &&
    (a.stayType ?? "") === (b.stayType ?? "") &&
    a.siteBuckets.join(",") === b.siteBuckets.join(",") &&
    a.amps.join(",") === b.amps.join(",") &&
    a.water === b.water &&
    a.sewer === b.sewer &&
    a.fullHookup === b.fullHookup &&
    a.dumpStation === b.dumpStation &&
    (a.drivewayType ?? "") === (b.drivewayType ?? "") &&
    a.rigDraft === b.rigDraft &&
    a.rigUnit === b.rigUnit &&
    a.maxPriceDraft === b.maxPriceDraft &&
    sortedKeys(a.amenityCodes) === sortedKeys(b.amenityCodes)
  );
}

/** Popular strip amenities. Pet friendly is driven by Guests, not this list. */
export const POPULAR_SEARCH_AMENITY_KEYS = [
  "PLAYGROUND",
  "FIRE_PIT",
  "WIFI",
] as const;

export type PopularSearchAmenityKey =
  (typeof POPULAR_SEARCH_AMENITY_KEYS)[number];

export const PET_FRIENDLY_AMENITY_KEY = "PET_FRIENDLY";

export function isPetFriendlyAmenity(code: string): boolean {
  return amenityCodeCanonicalKey(code) === PET_FRIENDLY_AMENITY_KEY;
}

/** Park amenity options for guest UI: catalog minus Pet friendly. */
export function parkAmenityOptionsForUi<T extends { code: string }>(
  options: readonly T[],
): T[] {
  return options.filter((opt) => !isPetFriendlyAmenity(opt.code));
}

/** Keep pets-driven pet-friendly when rewriting amenity chips. */
export function amenityCodesPreservingPets(
  codes: readonly string[],
  pets: number,
): string[] {
  const next = codes
    .map((code) => amenityCodeCanonicalKey(code))
    .filter((key) => key.length > 0 && key !== PET_FRIENDLY_AMENITY_KEY);
  if (pets > 0) next.push(PET_FRIENDLY_AMENITY_KEY);
  return [...new Set(next)].sort((a, b) => a.localeCompare(b));
}

/**
 * Filters drawer badge. Base-bar Where / Dates / Site type / Guests stay out.
 * Pet friendly from pets is not a drawer amenity.
 */
export function advancedFilterCount(options: {
  province: string;
  country?: string;
  filters: CampgroundSiteFilters;
}): number {
  const { province, country, filters } = options;
  let count = 0;
  if (country) count += 1;
  if (province) count += 1;
  if (filters.stayKind) count += 1;
  if (filters.stayType === "seasonal") count += 1;
  if (
    filters.fullHookup ||
    filters.amps.length > 0 ||
    filters.water ||
    filters.sewer
  ) {
    count += 1;
  }
  if (filters.dumpStation) count += 1;
  if (filters.drivewayType) count += 1;
  if (filters.rigLength != null) count += 1;
  if (filters.maxPrice != null) count += 1;
  const parkAmenities = filters.amenityCodes.filter(
    (code) => !isPetFriendlyAmenity(code),
  );
  count += parkAmenities.length;
  return count;
}
