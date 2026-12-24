import {
  CampgroundHookupFilters,
  CampgroundRadiusKm,
  CampgroundSiteFilters,
  CampgroundSort,
  SEARCH_QUERY_CHECK_IN,
  SEARCH_QUERY_LAST_NIGHT,
  appendHookupSearchParams,
  campgroundSortQueryValue,
  normalizeHookupFilters,
  parseSearchStayDates,
  validateCampgroundGeo,
} from "@/lib/campground-search";
import { parseCountryCode } from "@/lib/countries";
import { listingRegionFilterKey } from "@/lib/listing-regions";
import {
  GUEST_PRICE_CURRENCY,
  formatGuestMaxPriceParam,
  formatGuestPriceCurrencyParam,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import type { DrivewayType } from "@/lib/driveway-type";
import { formatDrivewayUrlParam } from "@/lib/driveway-type";
import type { ElectricityAmpFilterOption } from "@/lib/electricity-amps";
import { normalizeElectricityAmpFilters } from "@/lib/electricity-amps";
import {
  formatGuestAmenityCodesParam,
} from "@/lib/guest-amenity-codes";
import {
  formatGuestCountParam,
  normalizeGuestCount,
  SEARCH_QUERY_GUESTS,
} from "@/lib/guest-count";
import {
  type GuestSiteTypeCode,
  campingSiteAttrsAllowed,
  formatGuestSiteTypesParam,
  siteTypesForStayKind,
} from "@/lib/guest-site-types";
import {
  formatGuestRigLengthParam,
  formatRigLengthUnitParam,
  type RigLengthUnit,
} from "@/lib/site-rig-length";
import { isIsoDateString } from "@/lib/site-availability-blocks";
import type { StayKind } from "@/lib/stay-kind";
import { formatStayKindParam } from "@/lib/stay-kind";
import {
  formatStayTypeParam,
  type StayType,
} from "@/lib/stay-type";
import {
  DEFAULT_SEARCH_PARTY,
  SEARCH_QUERY_ADULTS,
  SEARCH_QUERY_CHILD_AGES,
  SEARCH_QUERY_PETS,
  formatChildAgesParam,
  partyPeopleCount,
  type SearchParty,
} from "@/lib/search-party";
import {
  SEARCH_QUERY_SITE_BUCKETS,
  expandSearchSiteBuckets,
  formatSearchSiteBucketsParam,
  siteBucketsForStayKind,
  type SearchSiteBucket,
} from "@/lib/search-site-buckets";
import {
  SEARCH_QUERY_VIEW,
  formatSearchViewModeParam,
  parseSearchViewMode,
  type SearchViewMode,
} from "@/lib/search-view-mode";

export type CampgroundQueryState = {
  q: string;
  sort: CampgroundSort;
  province: string;
  /** Listing country filter (URL `country`). Empty = all countries. */
  country: string;
  lat?: number;
  lng?: number;
  radiusKm?: CampgroundRadiusKm;
  /**
   * Display label for a selected place (URL `place`). Not sent to text RPCs —
   * geo lat/lng/radiusKm drive the search. Cleared when the user edits the box.
   */
  place?: string;
  amps: ElectricityAmpFilterOption[];
  water: boolean;
  sewer: boolean;
  fullHookup: boolean;
  dumpStation: boolean;
  drivewayType?: DrivewayType;
  /**
   * Canonical feet (matches URL `rigLength` / RPC).
   * - `number` — filter by that length
   * - `null` — explicit clear (`?rigLength=`), suppresses profile default
   * - `undefined` — omit from URL (absent → profile default on resolve)
   */
  rigLength?: number | null;
  /**
   * Display/input unit for the guest rig-length field.
   * URL: always `rigUnit=ft|m` when set so a metres preference cannot steal
   * an omitted param. Omit only when unset (Clear / no choice yet).
   */
  rigUnit?: RigLengthUnit;
  stayKind?: StayKind;
  /** Seasonal stay filter (URL `stayType=seasonal`). */
  stayType?: StayType;
  /** Fine site types (URL `types`). */
  siteTypes: GuestSiteTypeCode[];
  /** Max nightly base price (URL `maxPrice`). */
  maxPrice?: number;
  /** Listing currency for maxPrice / price-sort (URL `currency`). */
  priceCurrency?: GuestPriceCurrency;
  /** Park amenities (URL `amenities`); canonical keys. */
  amenityCodes: string[];
  /** Inclusive first night (URL `checkIn`); D8. */
  checkIn?: string;
  /** Inclusive last night (URL `lastNight`); D8. */
  lastNight?: string;
  /** Party size (URL `guests`); A23 — drives per-person pricing. */
  guests?: number;
  /**
   * Base-bar site buckets (URL `siteTypes`). When {@link siteBucketsActive},
   * these replace legacy exact `types` codes.
   */
  siteBuckets?: SearchSiteBucket[];
  /** True once the guest search uses bucket semantics (`siteTypes` URL). */
  siteBucketsActive?: boolean;
  /** Base-bar party. Written when {@link partyExplicit}. */
  party?: SearchParty;
  /** True when adults / child ages / pets / guests should filter. */
  partyExplicit?: boolean;
  /** Split / List / Map layout (URL `view`). Default split is omitted. */
  viewMode?: SearchViewMode;
};

/** Merge a partial update onto the latest query state (hookups / geo / province). */
export function withLatestCampgroundFilters(
  latest: CampgroundQueryState,
  patch: Partial<CampgroundQueryState> & Pick<CampgroundQueryState, "q" | "sort">,
  lodgingCodes?: ReadonlySet<string> | null,
): CampgroundQueryState {
  const stayKind =
    "stayKind" in patch ? patch.stayKind : latest.stayKind;
  const siteBucketsActiveForTypes =
    "siteBucketsActive" in patch
      ? Boolean(patch.siteBucketsActive)
      : Boolean(latest.siteBucketsActive);
  const siteBucketsForTypes = siteBucketsForStayKind(
    "siteBuckets" in patch
      ? (patch.siteBuckets ?? [])
      : (latest.siteBuckets ?? []),
    stayKind,
  );
  const siteTypesRaw = siteBucketsActiveForTypes
    ? expandSearchSiteBuckets(siteBucketsForTypes)
    : "siteTypes" in patch
      ? (patch.siteTypes ?? [])
      : latest.siteTypes;
  const siteTypes = siteTypesForStayKind(
    siteTypesRaw,
    stayKind,
    lodgingCodes,
  );
  const campingOk = campingSiteAttrsAllowed(
    stayKind,
    siteTypes,
    lodgingCodes,
  );
  const rigLengthRaw =
    "rigLength" in patch ? patch.rigLength : latest.rigLength;
  const rigUnitRaw = "rigUnit" in patch ? patch.rigUnit : latest.rigUnit;
  const drivewayRaw =
    "drivewayType" in patch ? patch.drivewayType : latest.drivewayType;
  const maxPriceRaw =
    "maxPrice" in patch ? patch.maxPrice : latest.maxPrice;
  const priceCurrencyRaw =
    "priceCurrency" in patch ? patch.priceCurrency : latest.priceCurrency;
  const amenityCodesRaw =
    "amenityCodes" in patch
      ? (patch.amenityCodes ?? [])
      : latest.amenityCodes;
  const checkInRaw = "checkIn" in patch ? patch.checkIn : latest.checkIn;
  const lastNightRaw =
    "lastNight" in patch ? patch.lastNight : latest.lastNight;
  const guestsRaw = "guests" in patch ? patch.guests : latest.guests;
  const siteBucketsActive =
    "siteBucketsActive" in patch
      ? Boolean(patch.siteBucketsActive)
      : latest.siteBucketsActive;
  const siteBucketsRaw = siteBucketsForTypes;
  const partyExplicit =
    "partyExplicit" in patch
      ? Boolean(patch.partyExplicit)
      : latest.partyExplicit;
  const partyRaw =
    "party" in patch && patch.party
      ? patch.party
      : (latest.party ?? { ...DEFAULT_SEARCH_PARTY, childAges: [] });
  const hookups = normalizeHookupFilters({
    amps: "amps" in patch ? (patch.amps ?? []) : latest.amps,
    water: patch.water ?? latest.water,
    sewer: patch.sewer ?? latest.sewer,
    fullHookup: patch.fullHookup ?? latest.fullHookup,
  });
  return {
    q: patch.q,
    sort: patch.sort,
    province: patch.province ?? latest.province,
    country:
      "country" in patch
        ? (parseCountryCode(patch.country) ?? "")
        : (latest.country ?? ""),
    lat: "lat" in patch ? patch.lat : latest.lat,
    lng: "lng" in patch ? patch.lng : latest.lng,
    radiusKm: "radiusKm" in patch ? patch.radiusKm : latest.radiusKm,
    place: "place" in patch ? patch.place : latest.place,
    ...hookups,
    dumpStation: patch.dumpStation ?? latest.dumpStation,
    stayKind,
    stayType:
      "stayType" in patch ? patch.stayType : latest.stayType,
    // Drop fine types incompatible with coarse stay (#24).
    siteTypes,
    // Drop driveway when lodging; keep rigLength URL state (number or null)
    // through lodging like rigUnit so camping↔lodging restores clear/value.
    drivewayType: campingOk ? drivewayRaw : undefined,
    rigLength: rigLengthRaw,
    // Keep unit through lodging so camping↔lodging restores the toggle
    // (emitted as rigUnit=ft|m — see buildCampgroundSearchParams).
    rigUnit:
      rigUnitRaw === "m" || rigUnitRaw === "ft" ? rigUnitRaw : undefined,
    maxPrice: maxPriceRaw,
    priceCurrency: priceCurrencyRaw,
    amenityCodes: amenityCodesRaw,
    checkIn: checkInRaw && isIsoDateString(checkInRaw) ? checkInRaw : undefined,
    lastNight:
      lastNightRaw && isIsoDateString(lastNightRaw) ? lastNightRaw : undefined,
    guests: partyExplicit
      ? normalizeGuestCount(partyPeopleCount(partyRaw))
      : normalizeGuestCount(guestsRaw),
    siteBuckets: siteBucketsRaw,
    siteBucketsActive,
    party: partyRaw,
    partyExplicit,
    viewMode:
      "viewMode" in patch
        ? parseSearchViewMode(patch.viewMode)
        : parseSearchViewMode(latest.viewMode),
  };
}

export function hookupsFromQueryState(
  state: Pick<
    CampgroundQueryState,
    "amps" | "water" | "sewer" | "fullHookup"
  >,
): CampgroundHookupFilters {
  return normalizeHookupFilters({
    amps: state.amps,
    water: state.water,
    sewer: state.sewer,
    fullHookup: state.fullHookup,
  });
}

export function siteFiltersFromQueryState(
  state: Pick<
    CampgroundQueryState,
    | "amps"
    | "water"
    | "sewer"
    | "fullHookup"
    | "dumpStation"
    | "drivewayType"
    | "rigLength"
    | "stayKind"
    | "stayType"
    | "siteTypes"
    | "maxPrice"
    | "priceCurrency"
    | "amenityCodes"
    | "checkIn"
    | "lastNight"
    | "guests"
    | "party"
    | "partyExplicit"
    | "siteBuckets"
    | "siteBucketsActive"
  >,
  lodgingCodes?: ReadonlySet<string> | null,
): CampgroundSiteFilters {
  const siteTypes = siteTypesForSearchQuery(state, lodgingCodes);
  const campingOk = campingSiteAttrsAllowed(
    state.stayKind,
    siteTypes,
    lodgingCodes,
  );
  return {
    ...hookupsFromQueryState(state),
    dumpStation: state.dumpStation,
    drivewayType: campingOk ? state.drivewayType : undefined,
    // null (explicit clear) → no RPC filter.
    rigLength: campingOk ? (state.rigLength ?? undefined) : undefined,
    stayKind: state.stayKind,
    stayType: state.stayType,
    siteTypes,
    maxPrice: state.maxPrice,
    priceCurrency: state.priceCurrency,
    amenityCodes: state.amenityCodes,
    checkIn: state.checkIn,
    lastNight: state.lastNight,
    guests: state.guests,
    ...(state.partyExplicit && state.party
      ? {
          adults: state.party.adults,
          childAges: [...state.party.childAges],
          ...(state.party.pets > 0 ? { pets: state.party.pets } : {}),
        }
      : {}),
  };
}

export function hookupsKey(hookups: CampgroundHookupFilters): string {
  const amps = normalizeElectricityAmpFilters(hookups.amps).join(",");
  return [
    amps,
    hookups.water ? "1" : "0",
    hookups.sewer ? "1" : "0",
    hookups.fullHookup ? "1" : "0",
  ].join("|");
}

/** Stable key for optimistic site-filter sync (includes dump/driveway/rig/stay/types/price/amenities/dates). */
export function siteFiltersKey(
  filters: CampgroundSiteFilters,
  options?: { earliestCheckInUtc?: string },
): string {
  const stay = parseSearchStayDates({
    checkIn: filters.checkIn,
    lastNight: filters.lastNight,
    earliestCheckInUtc: options?.earliestCheckInUtc,
  });
  return [
    hookupsKey(filters),
    filters.dumpStation ? "1" : "0",
    filters.drivewayType ?? "",
    filters.rigLength == null ? "" : String(filters.rigLength),
    filters.stayKind ?? "",
    filters.stayType ?? "",
    formatGuestSiteTypesParam(filters.siteTypes) ?? "",
    formatGuestMaxPriceParam(filters.maxPrice) ?? "",
    formatGuestPriceCurrencyParam(filters.priceCurrency) ?? "",
    formatGuestAmenityCodesParam(filters.amenityCodes) ?? "",
    // Only a valid pair affects RPC results / list sync.
    stay?.checkIn ?? "",
    stay?.lastNight ?? "",
    formatGuestCountParam(filters.guests) ?? "",
    filters.adults == null ? "" : String(filters.adults),
    filters.childAges == null ? "" : filters.childAges.join(","),
    filters.pets == null || filters.pets <= 0 ? "" : String(filters.pets),
  ].join("|");
}

/**
 * Compare two search-param bags by key/value (order-independent). Guest search
 * uses at most one value per key.
 */
export function campgroundSearchParamsEqual(
  a: URLSearchParams,
  b: URLSearchParams,
): boolean {
  const keys = new Set([...a.keys(), ...b.keys()]);
  for (const key of keys) {
    if (a.get(key) !== b.get(key)) return false;
  }
  return true;
}

/** Build guest search URLSearchParams from query state (omit defaults / falsy). */
export function buildCampgroundSearchParams(
  next: CampgroundQueryState,
  lodgingCodes?: ReadonlySet<string> | null,
  options?: { earliestCheckInUtc?: string },
): URLSearchParams {
  const params = new URLSearchParams();
  const trimmedQ = next.q.trim();
  if (trimmedQ) {
    params.set("q", trimmedQ);
  }
  const geo = validateCampgroundGeo(next.lat, next.lng, next.radiusKm);
  const sortQuery = campgroundSortQueryValue(next.sort, Boolean(geo));
  if (sortQuery) {
    params.set("sort", sortQuery);
  }
  if (next.province) {
    params.set(
      "province",
      listingRegionFilterKey(next.province) ?? next.province,
    );
  }
  const countryParam = parseCountryCode(next.country);
  if (countryParam) {
    params.set("country", countryParam);
  }
  if (geo) {
    params.set("lat", String(geo.lat));
    params.set("lng", String(geo.lng));
    params.set("radiusKm", String(geo.radiusKm));
  }
  const placeLabel = next.place?.trim().slice(0, 120);
  // Only keep place label when geo is active (place without coords is meaningless).
  if (geo && placeLabel) {
    params.set("place", placeLabel);
  }
  appendHookupSearchParams(params, hookupsFromQueryState(next));
  if (next.dumpStation) params.set("dump", "1");
  const stayParam = formatStayKindParam(next.stayKind);
  if (stayParam) params.set("stay", stayParam);
  const stayTypeParam = formatStayTypeParam(next.stayType);
  if (stayTypeParam) params.set("stayType", stayTypeParam);
  if (campingSiteAttrsAllowed(next.stayKind, next.siteTypes, lodgingCodes)) {
    const drivewayParam = formatDrivewayUrlParam(next.drivewayType);
    if (drivewayParam) params.set("driveway", drivewayParam);
  }
  // Persist length URL state whenever set (including lodging), like rigUnit,
  // so camping↔lodging and explicit clear survive. RPC ignores length for
  // lodging via siteFiltersFromQueryState.
  // null → explicit empty key so a profile default is not reapplied.
  if (next.rigLength === null) {
    params.set("rigLength", "");
  } else {
    const rigParam = formatGuestRigLengthParam(
      next.rigLength ?? undefined,
    );
    if (rigParam) params.set("rigLength", rigParam);
  }
  // Persist unit whenever set (ft|m), including empty length / lodging, so
  // shared links and a metres preference cannot disagree. Harmless for
  // lodging — RPC ignores it.
  const unitParam = formatRigLengthUnitParam(next.rigUnit);
  if (unitParam) {
    params.set("rigUnit", unitParam);
  }
  if (next.siteBucketsActive) {
    const bucketsParam = formatSearchSiteBucketsParam(
      siteBucketsForStayKind(next.siteBuckets ?? [], next.stayKind),
    );
    if (bucketsParam) params.set(SEARCH_QUERY_SITE_BUCKETS, bucketsParam);
  } else {
    const typesParam = formatGuestSiteTypesParam(
      siteTypesForStayKind(next.siteTypes, next.stayKind, lodgingCodes),
    );
    if (typesParam) params.set("types", typesParam);
  }
  const maxPriceParam = formatGuestMaxPriceParam(next.maxPrice);
  if (maxPriceParam) params.set("maxPrice", maxPriceParam);
  // Emit currency when maxPrice scopes amounts, when price-sorting (preference
  // for grouping — does not hide other currencies), or when not CAD default.
  const priceSort = next.sort === "price" || next.sort === "price-desc";
  const needsCurrency =
    maxPriceParam != null ||
    priceSort ||
    (next.priceCurrency != null &&
      next.priceCurrency !== GUEST_PRICE_CURRENCY);
  if (needsCurrency) {
    const currencyParam = formatGuestPriceCurrencyParam(
      next.priceCurrency ?? GUEST_PRICE_CURRENCY,
    );
    if (currencyParam) params.set("currency", currencyParam);
  }
  const amenitiesParam = formatGuestAmenityCodesParam(next.amenityCodes);
  if (amenitiesParam) params.set("amenities", amenitiesParam);
  // Emit stay nights only when the pair is RPC-valid (D8). Draft-only /
  // incomplete dates stay out of the URL so Clear / share links stay honest.
  const stay = parseSearchStayDates({
    checkIn: next.checkIn,
    lastNight: next.lastNight,
    earliestCheckInUtc: options?.earliestCheckInUtc,
  });
  if (stay) {
    params.set(SEARCH_QUERY_CHECK_IN, stay.checkIn);
    params.set(SEARCH_QUERY_LAST_NIGHT, stay.lastNight);
  }
  if (next.partyExplicit && next.party) {
    params.set(SEARCH_QUERY_ADULTS, String(next.party.adults));
    const agesParam = formatChildAgesParam(next.party.childAges);
    if (agesParam) params.set(SEARCH_QUERY_CHILD_AGES, agesParam);
    if (next.party.pets > 0) {
      params.set(SEARCH_QUERY_PETS, String(next.party.pets));
    }
    const guestsParam = formatGuestCountParam(partyPeopleCount(next.party));
    if (guestsParam) params.set(SEARCH_QUERY_GUESTS, guestsParam);
  } else {
    const guestsParam = formatGuestCountParam(next.guests);
    if (guestsParam) params.set(SEARCH_QUERY_GUESTS, guestsParam);
  }
  const viewParam = formatSearchViewModeParam(next.viewMode);
  if (viewParam) params.set(SEARCH_QUERY_VIEW, viewParam);
  return params;
}

/** RPC site-type codes for the current query (buckets expand; legacy stays exact). */
export function siteTypesForSearchQuery(
  state: Pick<
    CampgroundQueryState,
    "siteTypes" | "siteBuckets" | "siteBucketsActive" | "stayKind"
  >,
  lodgingCodes?: ReadonlySet<string> | null,
): GuestSiteTypeCode[] {
  const codes = state.siteBucketsActive
    ? expandSearchSiteBuckets(
        siteBucketsForStayKind(state.siteBuckets ?? [], state.stayKind),
      )
    : state.siteTypes;
  return siteTypesForStayKind(codes, state.stayKind, lodgingCodes);
}

/** Empty filters after Clear (non-geo name sort). */
export function clearedCampgroundQueryState(): CampgroundQueryState {
  return {
    q: "",
    sort: "name",
    province: "",
    country: "",
    place: undefined,
    amps: [],
    water: false,
    sewer: false,
    fullHookup: false,
    dumpStation: false,
    siteTypes: [],
    amenityCodes: [],
    siteBuckets: [],
    siteBucketsActive: false,
    party: { ...DEFAULT_SEARCH_PARTY, childAges: [] },
    partyExplicit: false,
    viewMode: "split",
  };
}

/**
 * Stable identity for empty-map live-region re-announcement.
 * Built from the same filter axes passed to `getCampgrounds` (not display-only
 * `place`). `sort` is excluded: reordering without changing the result set
 * should not re-announce “no results”.
 */
export function campgroundSearchKey(filters: {
  q?: string;
  province?: string;
  country?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
  siteFiltersKey?: string;
}): string {
  const geo =
    filters.lat != null && filters.lng != null && filters.radiusKm != null
      ? `${filters.lat},${filters.lng},${filters.radiusKm}`
      : "";
  return [
    filters.q ?? "",
    filters.province ?? "",
    filters.country ?? "",
    geo,
    filters.siteFiltersKey ?? "",
  ].join("|");
}
