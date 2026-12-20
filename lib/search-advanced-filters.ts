import type { CampgroundSiteFilters } from "@/lib/campground-search";
import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";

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
  filters: CampgroundSiteFilters;
}): number {
  const { province, filters } = options;
  let count = 0;
  if (province) count += 1;
  if (filters.stayKind) count += 1;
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
