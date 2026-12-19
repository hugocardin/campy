import type { CampgroundSiteFilters } from "@/lib/campground-search";
import { parseCampgroundSiteFilters } from "@/lib/campground-search";
import {
  partyFromSearchParams,
  partyNeedsPetFriendly,
  partyPeopleCount,
  type SearchParty,
} from "@/lib/search-party";
import {
  expandSearchSiteBuckets,
  parseSearchSiteBuckets,
  siteBucketsFromLegacyTypes,
  type SearchSiteBucket,
} from "@/lib/search-site-buckets";

export type BaseSearchUrl = {
  siteBuckets: SearchSiteBucket[];
  siteBucketsActive: boolean;
  party: SearchParty;
  partyExplicit: boolean;
};

export function readBaseSearchUrl(params: {
  siteTypes?: string | null;
  types?: string | null;
  adults?: string | null;
  childAges?: string | null;
  pets?: string | null;
  guests?: string | null;
}): BaseSearchUrl {
  const siteTypesRaw = params.siteTypes?.trim() ?? "";
  const siteBucketsActive = siteTypesRaw !== "";
  const siteBuckets = siteBucketsActive
    ? parseSearchSiteBuckets(siteTypesRaw)
    : siteBucketsFromLegacyTypes(
        (params.types ?? "")
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      );
  const { party, explicit } = partyFromSearchParams(params);
  return {
    siteBuckets,
    siteBucketsActive,
    party,
    partyExplicit: explicit,
  };
}

/** Apply bucket expansion, party size, and pet-friendly to parsed site filters. */
export function applyBaseSearchToSiteFilters(
  filters: CampgroundSiteFilters,
  base: BaseSearchUrl,
): CampgroundSiteFilters {
  const siteTypes = base.siteBucketsActive
    ? expandSearchSiteBuckets(base.siteBuckets)
    : filters.siteTypes;
  const guests = base.partyExplicit
    ? partyPeopleCount(base.party)
    : filters.guests;
  const amenityCodes =
    base.partyExplicit && partyNeedsPetFriendly(base.party.pets)
      ? [...new Set([...filters.amenityCodes, "PET_FRIENDLY"])]
      : filters.amenityCodes;
  return {
    ...filters,
    siteTypes,
    guests,
    amenityCodes,
  };
}

export function parseSiteFiltersWithBaseSearch(
  params: Parameters<typeof parseCampgroundSiteFilters>[0] & {
    siteTypes?: string;
    adults?: string;
    childAges?: string;
    pets?: string;
  },
  lodgingCodes?: ReadonlySet<string> | null,
): { filters: CampgroundSiteFilters; base: BaseSearchUrl } {
  const parsed = parseCampgroundSiteFilters(params, lodgingCodes);
  const base = readBaseSearchUrl(params);
  return {
    filters: applyBaseSearchToSiteFilters(parsed, base),
    base,
  };
}
