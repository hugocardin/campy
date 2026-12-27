import { Campground } from "@/entities/campground";
import { countryForRegionCode, parseCountryCode } from "@/lib/countries";
import {
  distinctListingRegionRaws,
  listingRegionMatchValues,
  resolveListingRegionCode,
  uniqueListingRegionFilterKeys,
} from "@/lib/listing-regions";
import {
  CampgroundSiteFilters,
  CampgroundSort,
  SEARCH_CAMPGROUNDS_LIMIT,
  SEARCH_CAMPGROUNDS_RPC_MAX,
  SEARCH_QUERY_CHECK_IN,
  SEARCH_QUERY_GUESTS,
  SEARCH_QUERY_LAST_NIGHT,
  appendResolvedHookupSearchParams,
  campgroundRadiusMeters,
  parseCampgroundSiteFilters,
  parseCampgroundSort,
  parseSearchStayDates,
  resolveHookupRpcFilters,
  sanitizeCampgroundSearchTerm,
  validateCampgroundGeo,
} from "@/lib/campground-search";
import {
  formatGuestMaxPriceParam,
  formatGuestPriceCurrencyParam,
  resolveGuestPriceCurrencyFilter,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  applyDisplayCurrencySearchFallback,
  type ExchangeRateTable,
} from "@/lib/currency-exchange";
import { loadDisplayCurrencyState } from "@/lib/display-currency";
import { formatDrivewayUrlParam } from "@/lib/driveway-type";
import { electricityAmpsToRpcArg } from "@/lib/electricity-amps";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { formatGuestAmenityCodesParam } from "@/lib/guest-amenity-codes";
import { formatGuestCountParam } from "@/lib/guest-count";
import {
  SEARCH_QUERY_ADULTS,
  SEARCH_QUERY_CHILD_AGES,
  formatChildAgesParam,
  SEARCH_QUERY_PETS,
  normalizeAdults,
  normalizePets,
  parseChildAges,
} from "@/lib/search-party";
import { formatGuestSiteTypesParam } from "@/lib/guest-site-types";
import { formatGuestRigLengthParam } from "@/lib/site-rig-length";
import { formatStayKindParam } from "@/lib/stay-kind";
import { getSupabaseAnon } from "@/lib/supabase/anon-server";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import {
  CampgroundRow,
  toCampgroundDomain,
} from "./to-campground-domain";

export { toCampgroundDomain } from "./to-campground-domain";

/** Tag for province DISTINCT cache — revalidate on campground writes. */
export const CAMPGROUND_PROVINCES_CACHE_TAG = "campground-provinces";

export type { CampgroundListFilters, CampgroundSort } from "@/lib/campground-search";
export { parseCampgroundSort } from "@/lib/campground-search";

export type CampgroundSearchPayload = {
  campgrounds: Campground[];
  /**
   * True when the RPC/query returned more than SEARCH_CAMPGROUNDS_LIMIT
   * (probed with LIMIT+1; must stay ≤ SEARCH_CAMPGROUNDS_RPC_MAX — asserted in tests).
   */
  truncated: boolean;
};

/** Guest-safe columns — never select commission_* from v_campgrounds. */
export const GUEST_CAMPGROUND_COLUMNS =
  "id, name, description, address, city, province, country, currency, latitude, longitude, website, phone, cover_photo" as const;

/**
 * Cross-request DISTINCT province spellings via RPC + `unstable_cache`.
 * Cookie-free anon client so the cache closure stays request-agnostic.
 */
const fetchCampgroundProvinceRawsCached = unstable_cache(
  async (): Promise<string[]> => {
    const supabase = getSupabaseAnon();
    const result = await handleDbResponse(
      supabase.rpc("list_campground_province_raws"),
    );
    if (!result.success) {
      throw new Error(
        `list_campground_province_raws failed: ${result.errorCode}`,
      );
    }
    // RPC returns SETOF text — rows may be plain strings or { list_... }.
    const values = (result.data as unknown[]).map((row) => {
      if (typeof row === "string") return row;
      if (row && typeof row === "object") {
        const vals = Object.values(row as Record<string, unknown>);
        const first = vals[0];
        return typeof first === "string" ? first : null;
      }
      return null;
    });
    return distinctListingRegionRaws(values);
  },
  ["campground-province-raws"],
  { revalidate: 3600, tags: [CAMPGROUND_PROVINCES_CACHE_TAG] },
);

/**
 * Exact distinct province strings (padding preserved).
 * Used to expand alias lists for RPCs that match with lower(btrim).
 */
const getCampgroundProvinceRaws = cache(
  async (): Promise<ActionResult<string[]>> => {
    try {
      const raws = await fetchCampgroundProvinceRawsCached();
      return resultSuccess(raws);
    } catch (err) {
      console.warn(
        "[getCampgroundProvinceRaws] DISTINCT RPC/cache failed; static aliases only",
        err,
      );
      return handleUnexpectedError(err);
    }
  },
);

/**
 * Distinct region filter keys (canonical codes when known). Labels are
 * locale-aware in the UI; matching expands aliases — see listing-regions.
 */
export const getCampgroundProvinces = cache(
  async (): Promise<ActionResult<string[]>> => {
    const raws = await getCampgroundProvinceRaws();
    if (!raws.success) {
      console.warn(
        "[getCampgroundProvinces] falling back to empty keys after raws failure",
      );
      return raws;
    }
    return resultSuccess(uniqueListingRegionFilterKeys(raws.data));
  },
);

/**
 * Country is filtered in SQL before ORDER BY and LIMIT. Keep the same check
 * on returned rows so a mismatched country cannot appear if an older RPC
 * ignored the argument.
 */
function maybeApplyDisplayCurrencyFallback<
  T extends {
    priceCurrency: string;
    minPricePerNight?: number | null;
    seasonalRate?: number | null;
  },
>(
  rows: T[],
  displayCurrency: GuestPriceCurrency,
  rates: ExchangeRateTable,
  fxSearchReady: boolean,
  maxPrice: number | undefined,
  sort: string,
): T[] {
  if (fxSearchReady) return rows;
  return applyDisplayCurrencySearchFallback(rows, displayCurrency, rates, {
    maxPrice,
    sort,
  });
}

function filterCampgroundsByCountry(
  rows: Campground[],
  countryCode: ReturnType<typeof parseCountryCode>,
): Campground[] {
  if (!countryCode) return rows;
  return rows.filter((row) => parseCountryCode(row.country) === countryCode);
}

function siteFilterRpcArgs(
  filters: CampgroundSiteFilters,
  sort?: string,
  displayCurrency?: GuestPriceCurrency,
  fxSearchReady = true,
) {
  const priceCurrency = resolveGuestPriceCurrencyFilter({
    currency: displayCurrency ?? filters.priceCurrency,
    maxPrice: filters.maxPrice,
    sort,
  });
  const hookups = resolveHookupRpcFilters(filters);
  const stay = parseSearchStayDates({
    checkIn: filters.checkIn,
    lastNight: filters.lastNight,
  });
  return {
    require_amps: electricityAmpsToRpcArg(hookups.amps),
    require_water: hookups.water,
    require_sewer: hookups.sewer,
    require_dump_station: filters.dumpStation,
    require_driveway_type: filters.drivewayType ?? null,
    min_rig_length: filters.rigLength ?? null,
    stay_kind: filters.stayKind ?? null,
    require_site_types:
      filters.siteTypes.length > 0 ? filters.siteTypes : null,
    max_price: fxSearchReady ? (filters.maxPrice ?? null) : null,
    require_amenity_codes:
      filters.amenityCodes.length > 0 ? filters.amenityCodes : null,
    filter_currency: fxSearchReady ? priceCurrency : null,
    // Half-open [check_in, check_out). App omits invalid/partial pairs
    // (fail-open = no restriction); SQL normalizer still fail-closes for
    // direct RPC callers (#94 review).
    check_in: stay?.checkIn ?? null,
    check_out: stay?.checkOut ?? null,
    // A23: optional party size for per-person pricing_rules.
    guest_count: filters.guests ?? null,
    // #162: adults + child ages so card prices and price sort use park bands.
    // Omitted when the party is unset; legacy guests=N stays guest_count only
    // and SQL treats every guest as an adult.
    p_adults: filters.adults ?? null,
    p_child_ages:
      filters.adults != null ? (filters.childAges ?? []) : null,
    // #165: pets stay separate from guest_count. Omitted when unset so SQL
    // keeps prior card prices; > 0 filters max_pets and adds pet fees.
    p_pets: filters.pets != null && filters.pets > 0 ? filters.pets : null,
  };
}

/**
 * Canonical primitive for React `cache` — URL-shaped site/park filter string.
 * Built by {@link buildCampgroundSiteFiltersCacheKey}.
 */
export function buildCampgroundSiteFiltersCacheKey(
  filters: CampgroundSiteFilters,
): string {
  const params = new URLSearchParams();
  // Resolved hookups so fullHookup=1 and water+sewer+all-amps share one entry.
  appendResolvedHookupSearchParams(params, filters);
  if (filters.dumpStation) params.set("dump", "1");
  const driveway = formatDrivewayUrlParam(filters.drivewayType);
  if (driveway) params.set("driveway", driveway);
  const stay = formatStayKindParam(filters.stayKind);
  if (stay) params.set("stay", stay);
  if (filters.stayType === "seasonal") params.set("stayType", "seasonal");
  const rig = formatGuestRigLengthParam(filters.rigLength);
  if (rig) params.set("rigLength", rig);
  const types = formatGuestSiteTypesParam(filters.siteTypes);
  if (types) params.set("types", types);
  const maxPrice = formatGuestMaxPriceParam(filters.maxPrice);
  if (maxPrice) params.set("maxPrice", maxPrice);
  const currency = formatGuestPriceCurrencyParam(filters.priceCurrency);
  if (currency) params.set("currency", currency);
  const amenities = formatGuestAmenityCodesParam(filters.amenityCodes);
  if (amenities) params.set("amenities", amenities);
  const searchStay = parseSearchStayDates({
    checkIn: filters.checkIn,
    lastNight: filters.lastNight,
  });
  if (searchStay) {
    params.set(SEARCH_QUERY_CHECK_IN, searchStay.checkIn);
    params.set(SEARCH_QUERY_LAST_NIGHT, searchStay.lastNight);
  }
  const guests = formatGuestCountParam(filters.guests);
  if (guests) params.set(SEARCH_QUERY_GUESTS, guests);
  if (filters.adults != null) {
    params.set(SEARCH_QUERY_ADULTS, String(filters.adults));
    const ages = formatChildAgesParam(filters.childAges);
    if (ages) params.set(SEARCH_QUERY_CHILD_AGES, ages);
  }
  if (filters.pets != null && filters.pets > 0) {
    params.set(SEARCH_QUERY_PETS, String(filters.pets));
  }
  return params.toString();
}

function parseSiteFiltersCacheKey(key: string): CampgroundSiteFilters {
  const params = new URLSearchParams(key);
  const filters = parseCampgroundSiteFilters({
    amps: params.get("amps") ?? undefined,
    water: params.get("water") ?? undefined,
    sewer: params.get("sewer") ?? undefined,
    fullHookup: params.get("fullHookup") ?? undefined,
    dump: params.get("dump") ?? undefined,
    driveway: params.get("driveway") ?? undefined,
    rigLength: params.get("rigLength") ?? undefined,
    stay: params.get("stay") ?? undefined,
    stayType: params.get("stayType") ?? undefined,
    types: params.get("types") ?? undefined,
    maxPrice: params.get("maxPrice") ?? undefined,
    currency: params.get("currency") ?? undefined,
    amenities: params.get("amenities") ?? undefined,
    checkIn: params.get(SEARCH_QUERY_CHECK_IN) ?? undefined,
    lastNight: params.get(SEARCH_QUERY_LAST_NIGHT) ?? undefined,
    guests: params.get(SEARCH_QUERY_GUESTS) ?? undefined,
  });
  const pets = normalizePets(params.get(SEARCH_QUERY_PETS));
  const withPets =
    pets != null && pets > 0 ? { ...filters, pets } : filters;
  const adults = normalizeAdults(params.get(SEARCH_QUERY_ADULTS));
  if (adults == null) return withPets;
  const childAges = params.has(SEARCH_QUERY_CHILD_AGES)
    ? (parseChildAges(params.get(SEARCH_QUERY_CHILD_AGES)) ?? [])
    : [];
  return { ...withPets, adults, childAges };
}

/**
 * Primitives (not an object) so React `cache` can dedupe by argument identity.
 * `siteFiltersKey` is one canonical URL-shaped filter string (avoids a growing
 * list of adjacent booleans/strings that can be swapped at call sites).
 */
export const getCampgrounds = cache(
  async (
    q?: string,
    sort: CampgroundSort = "name",
    province?: string,
    lat?: number,
    lng?: number,
    radiusKm?: number,
    siteFiltersKey = "",
    country?: string,
  ): Promise<ActionResult<CampgroundSearchPayload>> => {
    try {
      const supabase = await createClient();
      const geo = validateCampgroundGeo(lat, lng, radiusKm);
      const resolvedSort = parseCampgroundSort(sort, {
        geoActive: Boolean(geo),
      });
      const term = q ? sanitizeCampgroundSearchTerm(q) : "";
      // Unknown / malicious ?country= is ignored (All countries).
      const countryCode = parseCountryCode(country);
      // Unknown / malicious ?province= is ignored (All provinces).
      // A region from another country is ignored when a country filter is set.
      const resolvedProvince = resolveListingRegionCode(province);
      const provinceCode =
        resolvedProvince &&
        countryCode &&
        countryForRegionCode(resolvedProvince) !== countryCode
          ? null
          : resolvedProvince;
      const siteFilters = parseSiteFiltersCacheKey(siteFiltersKey);
      const displayState = await loadDisplayCurrencyState();
      const fxSearchReady = displayState.ratesFromCache;
      // Pre-migration fallback converts in JS after the RPC returns. Fetch the
      // RPC cap so listing-currency ORDER BY + LIMIT cannot drop a cheaper
      // converted park before that filter/sort. SQL conversion replaces this
      // once the rates table exists.
      const searchResultLimit = fxSearchReady
        ? SEARCH_CAMPGROUNDS_LIMIT + 1
        : SEARCH_CAMPGROUNDS_RPC_MAX;

      let provinceAliases: string[] = [];
      if (provinceCode) {
        // Exact DB spellings + static aliases → RPC text[] (lower(btrim) match).
        // Never send raws through PostgREST `.in()` URL serialization.
        const raws = await getCampgroundProvinceRaws();
        if (!raws.success) {
          console.warn(
            "[getCampgrounds] province raws failed; using static aliases only",
            provinceCode,
            raws.errorCode,
          );
        }
        const rawDb = raws.success ? raws.data : [];
        provinceAliases = listingRegionMatchValues(provinceCode, rawDb);
      }

      const seasonal = siteFilters.stayType === "seasonal";
      const rpcArgs = siteFilterRpcArgs(
        siteFilters,
        geo ? resolvedSort : resolvedSort === "distance" ? "name" : resolvedSort,
        displayState.currency,
        fxSearchReady,
      );
      const seasonalArgs = {
        require_amps: rpcArgs.require_amps,
        require_water: rpcArgs.require_water,
        require_sewer: rpcArgs.require_sewer,
        require_dump_station: rpcArgs.require_dump_station,
        require_driveway_type: rpcArgs.require_driveway_type,
        min_rig_length: rpcArgs.min_rig_length,
        stay_kind: rpcArgs.stay_kind,
        require_site_types: rpcArgs.require_site_types,
        max_price: rpcArgs.max_price,
        require_amenity_codes: rpcArgs.require_amenity_codes,
        filter_currency: rpcArgs.filter_currency,
        guest_count: rpcArgs.guest_count,
        p_adults: rpcArgs.p_adults,
        p_child_ages: rpcArgs.p_child_ages,
        p_pets: rpcArgs.p_pets,
      };

      if (geo) {
        // Near RPC ORDER BY + LIMIT via sort_key (#24 §4). Truncation means
        // more matches within the radius under the active sort (not only
        // "more nearest"). Trust SQL order — no JS re-sort. `resolvedSort`
        // must stay inside CAMPGROUND_SORT_KEYS (SQL whitelist; unknown →
        // distance).
        const result = await handleDbResponse(
          supabase.rpc(
            seasonal
              ? "search_seasonal_campgrounds_near"
              : "search_campgrounds_near",
            {
              lat: geo.lat,
              lng: geo.lng,
              radius_m: campgroundRadiusMeters(geo.radiusKm),
              q: term || null,
              province_aliases:
                provinceAliases.length > 0 ? provinceAliases : null,
              ...(seasonal ? seasonalArgs : rpcArgs),
              sort_key: resolvedSort,
              result_limit: searchResultLimit,
              filter_country: countryCode,
            },
          ),
        );

        if (!result.success) {
          return result;
        }

        let rows = filterCampgroundsByCountry(
          (result.data as CampgroundRow[]).map(toCampgroundDomain),
          countryCode,
        );
        rows = maybeApplyDisplayCurrencyFallback(
          rows,
          displayState.currency,
          displayState.rates,
          fxSearchReady,
          siteFilters.maxPrice,
          resolvedSort,
        );
        const hitFallbackCap =
          !fxSearchReady &&
          (result.data as CampgroundRow[]).length >= SEARCH_CAMPGROUNDS_RPC_MAX;
        const truncated =
          rows.length > SEARCH_CAMPGROUNDS_LIMIT || hitFallbackCap;
        if (rows.length > SEARCH_CAMPGROUNDS_LIMIT) {
          rows = rows.slice(0, SEARCH_CAMPGROUNDS_LIMIT);
        }
        return resultSuccess({ campgrounds: rows, truncated });
      }

      const nonGeoSort =
        resolvedSort === "distance" ? ("name" as const) : resolvedSort;

      // Always use search_campgrounds for non-geo (#24/#40): unaccent/trigram,
      // site filters, min_price_per_night, ORDER BY + LIMIT in SQL.
      // RPC defers min_price to post-LIMIT when not site-filtering / price-sorting
      // (sites already indexed on campground_id). Trust SQL order (no JS re-sort).
      // Fetch limit+1 to detect truncation.
      const result = await handleDbResponse(
        supabase.rpc(
          seasonal ? "search_seasonal_campgrounds" : "search_campgrounds",
          {
            q: term || null,
            province_aliases:
              provinceAliases.length > 0 ? provinceAliases : null,
            ...(seasonal
              ? seasonalArgs
              : siteFilterRpcArgs(
                  siteFilters,
                  nonGeoSort,
                  displayState.currency,
                  fxSearchReady,
                )),
            sort_key: nonGeoSort,
            result_limit: searchResultLimit,
            filter_country: countryCode,
          },
        ),
      );

      if (!result.success) {
        return result;
      }

      const mapped = maybeApplyDisplayCurrencyFallback(
        filterCampgroundsByCountry(
          (result.data as CampgroundRow[]).map(toCampgroundDomain),
          countryCode,
        ),
        displayState.currency,
        displayState.rates,
        fxSearchReady,
        siteFilters.maxPrice,
        nonGeoSort,
      );
      const hitFallbackCap =
        !fxSearchReady &&
        (result.data as CampgroundRow[]).length >= SEARCH_CAMPGROUNDS_RPC_MAX;
      const truncated =
        mapped.length > SEARCH_CAMPGROUNDS_LIMIT || hitFallbackCap;
      const campgrounds =
        mapped.length > SEARCH_CAMPGROUNDS_LIMIT
          ? mapped.slice(0, SEARCH_CAMPGROUNDS_LIMIT)
          : mapped;
      return resultSuccess({ campgrounds, truncated });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);
