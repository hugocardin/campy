import type { CampgroundSiteFilters } from "@/lib/campground-search";
import { parseCampgroundSiteFilters } from "@/lib/campground-search";
import {
  campingSiteAttrsAllowed,
  siteTypesForStayKind,
} from "@/lib/guest-site-types";
import {
  partyFromSearchParams,
  partyNeedsPetFriendly,
  partyPeopleCount,
  type SearchParty,
} from "@/lib/search-party";
import {
  expandSearchSiteBuckets,
  parseSearchSiteBuckets,
  siteBucketsForStayKind,
  siteBucketsFromLegacyTypes,
  type SearchSiteBucket,
} from "@/lib/search-site-buckets";
import type { StayKind } from "@/lib/stay-kind";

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
  stayKind?: StayKind | null;
}): BaseSearchUrl {
  const siteTypesRaw = params.siteTypes?.trim() ?? "";
  const siteBucketsActive = siteTypesRaw !== "";
  const siteBuckets = siteBucketsForStayKind(
    siteBucketsActive
      ? parseSearchSiteBuckets(siteTypesRaw)
      : siteBucketsFromLegacyTypes(
          (params.types ?? "")
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        ),
    params.stayKind,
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
  lodgingCodes?: ReadonlySet<string> | null,
): CampgroundSiteFilters {
  const expanded = base.siteBucketsActive
    ? expandSearchSiteBuckets(base.siteBuckets)
    : filters.siteTypes;
  const siteTypes = siteTypesForStayKind(
    expanded,
    filters.stayKind,
    lodgingCodes,
  );
  const campingOk = campingSiteAttrsAllowed(
    filters.stayKind,
    siteTypes,
    lodgingCodes,
  );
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
    ...(base.partyExplicit
      ? {
          adults: base.party.adults,
          childAges: [...base.party.childAges],
          ...(base.party.pets > 0 ? { pets: base.party.pets } : {}),
        }
      : {}),
    amenityCodes,
    drivewayType: campingOk ? filters.drivewayType : undefined,
    rigLength: campingOk ? filters.rigLength : undefined,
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
  const base = readBaseSearchUrl({
    ...params,
    stayKind: parsed.stayKind,
  });
  return {
    filters: applyBaseSearchToSiteFilters(parsed, base, lodgingCodes),
    base,
  };
}
