import {
  type SiteHookupAmenityCode,
} from "@/lib/amenities/hookup-codes";
import {
  BOOK_QUERY_CHECK_IN,
  BOOK_QUERY_LAST_NIGHT,
  parseBookStayQuery,
} from "@/lib/bookings/book-query";
import {
  BOOKING_MAX_NIGHTS,
  bookingEarliestCheckInUtcDate,
} from "@/lib/bookings/create";
import {
  parseGuestMaxPrice,
  parseGuestPriceCurrency,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  type DrivewayType,
  parseDrivewayUrlParam,
} from "@/lib/driveway-type";
import {
  ELECTRICITY_AMP_VALUES,
  ampsWithoutNone,
  type ElectricityAmpFilterOption,
  normalizeElectricityAmpFilters,
} from "@/lib/electricity-amps";
import {
  parseGuestAmenityCodes,
} from "@/lib/guest-amenity-codes";
import { parseGuestCount } from "@/lib/guest-count";
import {
  type GuestSiteTypeCode,
  campingSiteAttrsAllowed,
  parseGuestSiteTypes,
  siteTypesForStayKind,
} from "@/lib/guest-site-types";
import { parseGuestRigLength } from "@/lib/site-rig-length";
import {
  addUtcDays,
  nightsBetween,
} from "@/lib/site-availability-blocks";
import {
  type StayKind,
  parseStayKind,
} from "@/lib/stay-kind";
import { parseStayType, type StayType } from "@/lib/stay-type";

/** Guest search stay URL keys — same as book page (D6/D8). */
export const SEARCH_QUERY_CHECK_IN = BOOK_QUERY_CHECK_IN;
export const SEARCH_QUERY_LAST_NIGHT = BOOK_QUERY_LAST_NIGHT;
/** Party size URL key — shared with book page (`BOOK_QUERY_GUESTS`). */
export { SEARCH_QUERY_GUESTS } from "@/lib/guest-count";

/**
 * Valid guest search stay: inclusive check-in + last night → half-open check_out.
 * Incomplete / inverted / too-long / in-past → undefined so the app omits the
 * filter from the URL (no restriction). SQL normalizer still fail-closes for
 * direct RPC callers. Past rule matches create_booking (UTC today − 1).
 */
export type SearchStayDates = {
  checkIn: string;
  lastNight: string;
  /** Exclusive end night for RPCs. */
  checkOut: string;
  nights: number;
};

export type SearchStayDatesInvalidReason =
  | "incomplete"
  | "range"
  | "too_long"
  | "in_past";

/** Why a draft pair is not RPC-valid (both fields present but unusable). */
export function searchStayDatesInvalidReason(params: {
  checkIn?: string;
  lastNight?: string;
  earliestCheckInUtc?: string;
}): SearchStayDatesInvalidReason | undefined {
  const stay = parseBookStayQuery({
    [SEARCH_QUERY_CHECK_IN]: params.checkIn,
    [SEARCH_QUERY_LAST_NIGHT]: params.lastNight,
  });
  if (!stay.checkIn && !stay.lastNight) return undefined;
  if (!stay.checkIn || !stay.lastNight) return "incomplete";
  const earliest =
    params.earliestCheckInUtc ?? bookingEarliestCheckInUtcDate();
  if (stay.checkIn < earliest) return "in_past";
  if (stay.lastNight < stay.checkIn) return "range";
  const checkOut = addUtcDays(stay.lastNight, 1);
  const nights = nightsBetween(stay.checkIn, checkOut);
  if (nights < 1) return "range";
  if (nights > BOOKING_MAX_NIGHTS) return "too_long";
  return undefined;
}

export function parseSearchStayDates(params: {
  checkIn?: string;
  lastNight?: string;
  earliestCheckInUtc?: string;
}): SearchStayDates | undefined {
  if (searchStayDatesInvalidReason(params) != null) return undefined;
  const stay = parseBookStayQuery({
    [SEARCH_QUERY_CHECK_IN]: params.checkIn,
    [SEARCH_QUERY_LAST_NIGHT]: params.lastNight,
  });
  if (!stay.checkIn || !stay.lastNight) return undefined;
  const checkOut = addUtcDays(stay.lastNight, 1);
  return {
    checkIn: stay.checkIn,
    lastNight: stay.lastNight,
    checkOut,
    nights: nightsBetween(stay.checkIn, checkOut),
  };
}

/** next-intl key under `search.controls` for the stay-dates hint line. */
export type StayDatesHintKey =
  | "stayDatesHint"
  | "stayDatesActiveHint"
  | "stayDatesErrorRange"
  | "stayDatesErrorTooLong"
  | "stayDatesErrorInPast";

/**
 * Map draft stay dates → hint message key (empty/incomplete → default hint;
 * valid pair → active; invalid → matching error).
 */
export function stayDatesHintKey(params: {
  checkIn?: string;
  lastNight?: string;
  earliestCheckInUtc?: string;
}): StayDatesHintKey {
  const reason = searchStayDatesInvalidReason(params);
  if (reason === "range") return "stayDatesErrorRange";
  if (reason === "too_long") return "stayDatesErrorTooLong";
  if (reason === "in_past") return "stayDatesErrorInPast";
  if (reason == null && parseSearchStayDates(params) != null) {
    return "stayDatesActiveHint";
  }
  return "stayDatesHint";
}

/**
 * Guest sort keys. Must stay in sync with `search_campgrounds` /
 * `search_campgrounds_near` `sort_key` whitelists (near accepts all;
 * list omits `distance` — the app maps that to `name` when geo is off).
 */
export const CAMPGROUND_SORT_KEYS = [
  "name",
  "name-desc",
  "city",
  "province",
  "distance",
  "price",
  "price-desc",
  "rating",
] as const;

export type CampgroundSort = (typeof CAMPGROUND_SORT_KEYS)[number];

/**
 * Guest list/near page size. SQL RPCs must allow at least this + 1 so the app
 * can detect truncation (`result_limit` capped at SEARCH_CAMPGROUNDS_RPC_MAX).
 */
export const SEARCH_CAMPGROUNDS_LIMIT = 200;
/** Must stay ≥ SEARCH_CAMPGROUNDS_LIMIT + 1 (see search_* RPC LIMIT clamps). */
export const SEARCH_CAMPGROUNDS_RPC_MAX = 500;

/** Allowed Near-me radius presets (km). */
export const CAMPGROUND_RADIUS_KM_PRESETS = [25, 50, 100, 200, 500, 1000] as const;
export type CampgroundRadiusKm = (typeof CAMPGROUND_RADIUS_KM_PRESETS)[number];
export const DEFAULT_CAMPGROUND_RADIUS_KM: CampgroundRadiusKm = 50;

/** ~1 km privacy rounding for URL / logs (2 decimal degrees). */
export const CAMPGROUND_GEO_COORD_DECIMALS = 2;

/** Stable amenity `code` values mapped to guest water/sewer filters. */
export const HOOKUP_AMENITY_CODES = {
  water: "WATER",
  sewer: "SEWER",
} as const satisfies Record<string, SiteHookupAmenityCode>;

export type HookupAmenityFilterKey = keyof typeof HOOKUP_AMENITY_CODES;

export type CampgroundHookupFilters = {
  /** Exact amp multi-select; empty = no electricity restriction. */
  amps: ElectricityAmpFilterOption[];
  water: boolean;
  sewer: boolean;
  /**
   * Convenience: water + sewer + any non-zero electricity on the same site.
   * Does not require a specific amp tier — see {@link resolveHookupRpcFilters}.
   */
  fullHookup: boolean;
};

/** Guest site/park filters beyond geo/province (issue #25/#26/#27/#24). */
export type CampgroundSiteFilters = CampgroundHookupFilters & {
  dumpStation: boolean;
  drivewayType?: DrivewayType;
  /** Guest rig length in canonical feet; ignored when stay is lodging. */
  rigLength?: number;
  stayKind?: StayKind;
  /** Nightly (default) or seasonal stay filter (#193). */
  stayType?: StayType;
  /** Fine site types (TENT/RV/…); AND with stay when both set. */
  siteTypes: GuestSiteTypeCode[];
  /** Max nightly base price on a matching site (same currency). */
  maxPrice?: number;
  /**
   * Listing currency for maxPrice / price-sort scope (CAD / USD / MXN).
   * Omitted when not comparing amounts.
   */
  priceCurrency?: GuestPriceCurrency;
  /**
   * Park amenities (canonical keys, e.g. PET_FRIENDLY). AND on
   * `campground_amenities` — every selected code must be present.
   */
  amenityCodes: string[];
  /**
   * Inclusive first night (YYYY-MM-DD). Only applied with {@link lastNight}
   * via {@link parseSearchStayDates} (D8).
   */
  checkIn?: string;
  /** Inclusive last night (YYYY-MM-DD). */
  lastNight?: string;
  /**
   * Party size (URL `guests`). When set, maxPrice / price sort / cards use
   * per-person `pricing_rules`. Omitted → ignore per-person (A23).
   */
  guests?: number;
  /**
   * Adults in the search party (#162). When set with {@link childAges},
   * search RPCs price and capacity-filter using per-park age bands.
   * Legacy `guests=N` without child ages is N adults.
   */
  adults?: number;
  /** Child ages in whole years at check-in (`0` = Under 1, max 17). */
  childAges?: number[];
  /**
   * Pets in the search party (#165). When > 0, search RPCs filter `max_pets`
   * and add the park pet fee to card prices and price sort. Omitted or 0
   * keeps prior search. Separate from {@link guests}.
   */
  pets?: number;
};

export type CampgroundListFilters = {
  q?: string;
  sort?: CampgroundSort;
  province?: string;
  lat?: number;
  lng?: number;
  radiusKm?: CampgroundRadiusKm;
  amps?: ElectricityAmpFilterOption[];
  water?: boolean;
  sewer?: boolean;
  fullHookup?: boolean;
  dumpStation?: boolean;
  drivewayType?: DrivewayType;
  rigLength?: number;
  stayKind?: StayKind;
  siteTypes?: GuestSiteTypeCode[];
  maxPrice?: number;
  priceCurrency?: GuestPriceCurrency;
  amenityCodes?: string[];
  checkIn?: string;
  lastNight?: string;
  guests?: number;
};

export type CampgroundGeo = {
  lat: number;
  lng: number;
  radiusKm: CampgroundRadiusKm;
};

const CAMPGROUND_SORT_VALUES = new Set<string>(CAMPGROUND_SORT_KEYS);

export function parseCampgroundSort(
  value: string | undefined,
  options?: { geoActive?: boolean },
): CampgroundSort {
  if (value === "distance") {
    return options?.geoActive ? "distance" : "name";
  }
  if (value && CAMPGROUND_SORT_VALUES.has(value) && value !== "distance") {
    return value as CampgroundSort;
  }
  // Geo default: closest first. Non-geo default: name A–Z.
  return options?.geoActive ? "distance" : "name";
}

/** Default sort for the current mode — omit from the URL when active. */
export function defaultCampgroundSort(geoActive: boolean): CampgroundSort {
  return geoActive ? "distance" : "name";
}

/**
 * Sort value to put in the URL, or `undefined` to omit (mode default).
 * Geo default is distance; non-geo default is name — so geo + name must
 * keep `sort=name` so it round-trips.
 */
export function campgroundSortQueryValue(
  sort: CampgroundSort,
  geoActive: boolean,
): string | undefined {
  return sort !== defaultCampgroundSort(geoActive) ? sort : undefined;
}

/**
 * Sanitize a free-text search term for PostgREST / RPC text filters.
 * Strips filter-grammar breakers and PostgREST/ilike wildcards (`*`, `%`, `_`).
 * Keeps apostrophes and dots so terms like `St. John's` / `L'Anse` still match.
 * Accent-insensitive match is applied in SQL via `immutable_unaccent` (#24).
 */
export function sanitizeCampgroundSearchTerm(raw: string): string {
  return raw
    .trim()
    .slice(0, 100)
    .replace(/[%_*(),\"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseFiniteNumber(value: string | undefined): number | undefined {
  if (value == null || value.trim() === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Round lat/lng for privacy (~1 km at mid-latitudes with 2 decimals). */
export function roundCampgroundCoord(
  value: number,
  decimals: number = CAMPGROUND_GEO_COORD_DECIMALS,
): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function parseCampgroundRadiusKm(
  value: string | undefined,
): CampgroundRadiusKm | undefined {
  const n = parseFiniteNumber(value);
  if (n == null) return undefined;
  return (CAMPGROUND_RADIUS_KM_PRESETS as readonly number[]).includes(n)
    ? (n as CampgroundRadiusKm)
    : undefined;
}

/**
 * Single source of truth for geo validation (page + data layer).
 * Rounds lat/lng to {@link CAMPGROUND_GEO_COORD_DECIMALS}.
 * Rejects Null Island (0,0) the same way the map does.
 */
export function validateCampgroundGeo(
  lat: number | undefined,
  lng: number | undefined,
  radiusKm: number | undefined,
): CampgroundGeo | undefined {
  if (lat == null || lng == null || radiusKm == null) return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(radiusKm)) {
    return undefined;
  }
  if (!(CAMPGROUND_RADIUS_KM_PRESETS as readonly number[]).includes(radiusKm)) {
    return undefined;
  }
  const roundedLat = roundCampgroundCoord(lat);
  const roundedLng = roundCampgroundCoord(lng);
  if (Math.abs(roundedLat) > 90 || Math.abs(roundedLng) > 180) return undefined;
  if (roundedLat === 0 && roundedLng === 0) return undefined;
  return {
    lat: roundedLat,
    lng: roundedLng,
    radiusKm: radiusKm as CampgroundRadiusKm,
  };
}

/**
 * Parse lat/lng/radiusKm URL params. All three must be valid or geo is inactive.
 */
export function parseCampgroundGeo(params: {
  lat?: string;
  lng?: string;
  radiusKm?: string;
}): CampgroundGeo | undefined {
  return validateCampgroundGeo(
    parseFiniteNumber(params.lat),
    parseFiniteNumber(params.lng),
    parseCampgroundRadiusKm(params.radiusKm),
  );
}

export function campgroundRadiusMeters(radiusKm: number): number {
  return radiusKm * 1000;
}

/** Format distance_m for cards (whole km, min 1 when > 0). */
export function formatDistanceKm(distanceM: number | null | undefined): string | null {
  if (distanceM == null || !Number.isFinite(distanceM) || distanceM < 0) {
    return null;
  }
  const km = distanceM / 1000;
  if (km < 1) return "<1";
  return String(Math.round(km));
}

/** Sanitize URL `place` display label (not used for RPC text match). */
export function parseCampgroundPlaceLabel(
  value: string | undefined,
): string | undefined {
  if (value == null) return undefined;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 120);
  return cleaned || undefined;
}

/**
 * URL hookup flags: only `1` is true (reject `true` / `yes` / other truthy junk).
 */
export function parseHookupFlag(value: string | undefined): boolean {
  return value === "1";
}

/**
 * Parse `amps` URL param: comma-separated `none` / `15` / `30` / `50`.
 * Unknown tokens (including raw `20`) are dropped; if every token is junk the
 * electricity filter disappears entirely (`[]`), and the legacy `electricity=1`
 * fallback does not run when `amps` is present (even if all tokens are invalid).
 * Legacy `electricity=1` (when `amps` absent) → all amp values ("any amp").
 */
export function parseCampgroundAmps(params: {
  amps?: string;
  electricity?: string;
}): ElectricityAmpFilterOption[] {
  if (params.amps != null && params.amps.trim() !== "") {
    return normalizeElectricityAmpFilters(
      params.amps.split(",").map((part) => part.trim().toLowerCase()),
    );
  }
  // Legacy yes/no electricity URL → any amp (overlap with 15|30|50).
  if (parseHookupFlag(params.electricity)) {
    return [...ELECTRICITY_AMP_VALUES];
  }
  return [];
}

export function parseCampgroundHookups(params: {
  amps?: string;
  electricity?: string;
  water?: string;
  sewer?: string;
  fullHookup?: string;
}): CampgroundHookupFilters {
  return normalizeHookupFilters({
    amps: parseCampgroundAmps(params),
    water: parseHookupFlag(params.water),
    sewer: parseHookupFlag(params.sewer),
    fullHookup: parseHookupFlag(params.fullHookup),
  });
}

/**
 * Single place for the Full hookup invariant on stored/URL state:
 * when `fullHookup` is on, strip amp `none` (electricity must be > 0).
 * Does not force water/sewer into state — {@link resolveHookupRpcFilters}
 * ORs those for the RPC; the UI shows them checked+disabled.
 */
export function normalizeHookupFilters(
  hookups: CampgroundHookupFilters,
): CampgroundHookupFilters {
  const amps = normalizeElectricityAmpFilters(hookups.amps);
  return {
    amps: hookups.fullHookup ? ampsWithoutNone(amps) : amps,
    water: hookups.water,
    sewer: hookups.sewer,
    fullHookup: hookups.fullHookup,
  };
}

/**
 * Parse dump / driveway / rig / stay / types / maxPrice / currency / amenities
 * URL params (issues #27 / #24). Rig length and driveway are ignored when
 * stay=lodging. Fine site types incompatible with stay are dropped.
 */
export function parseCampgroundSiteFilters(
  params: {
    amps?: string;
    electricity?: string;
    water?: string;
    sewer?: string;
    fullHookup?: string;
    dump?: string;
    driveway?: string;
    rigLength?: string;
    stay?: string;
    stayType?: string;
    types?: string;
    maxPrice?: string;
    currency?: string;
    amenities?: string;
    checkIn?: string;
    lastNight?: string;
    guests?: string;
  },
  lodgingCodes?: ReadonlySet<string> | null,
): CampgroundSiteFilters {
  const stayKind = parseStayKind(params.stay);
  const siteTypes = siteTypesForStayKind(
    parseGuestSiteTypes(params.types),
    stayKind,
    lodgingCodes,
  );
  const campingFilters = campingSiteAttrsAllowed(
    stayKind,
    siteTypes,
    lodgingCodes,
  );
  // Keep individual ISO nights for form draft; RPC uses parseSearchStayDates.
  const draftStay = parseBookStayQuery({
    [SEARCH_QUERY_CHECK_IN]: params.checkIn,
    [SEARCH_QUERY_LAST_NIGHT]: params.lastNight,
  });
  return {
    ...parseCampgroundHookups(params),
    dumpStation: parseHookupFlag(params.dump),
    drivewayType: campingFilters
      ? parseDrivewayUrlParam(params.driveway)
      : undefined,
    rigLength: campingFilters
      ? parseGuestRigLength(params.rigLength)
      : undefined,
    stayKind,
    stayType: parseStayType(params.stayType),
    siteTypes,
    maxPrice: parseGuestMaxPrice(params.maxPrice),
    priceCurrency: parseGuestPriceCurrency(params.currency),
    amenityCodes: parseGuestAmenityCodes(params.amenities),
    checkIn: draftStay.checkIn,
    lastNight: draftStay.lastNight,
    guests: parseGuestCount(params.guests),
  };
}

export function anyHookupFilterActive(
  hookups: CampgroundHookupFilters,
): boolean {
  return (
    hookups.amps.length > 0 ||
    hookups.water ||
    hookups.sewer ||
    hookups.fullHookup
  );
}

/**
 * Expand guest hookup UI/URL state into RPC-ready water / sewer / amp filters.
 *
 * Full hookup = water + sewer + any non-zero electricity. Empty amps under
 * full hookup expands to all {@link ELECTRICITY_AMP_VALUES} — this relies on
 * SQL `require_amps` being overlap (any-of), not contains-all.
 * Specific amp tiers still apply when set (stricter).
 */
export function resolveHookupRpcFilters(
  hookups: CampgroundHookupFilters,
): Pick<CampgroundHookupFilters, "amps" | "water" | "sewer"> {
  const n = normalizeHookupFilters(hookups);
  const water = n.water || n.fullHookup;
  const sewer = n.sewer || n.fullHookup;
  if (!n.fullHookup) {
    return { amps: n.amps, water, sewer };
  }
  return {
    water,
    sewer,
    // Overlap semantics in campground_matching_site_min_price — not AND of all tiers.
    amps: n.amps.length > 0 ? n.amps : [...ELECTRICITY_AMP_VALUES],
  };
}

/** Append water / sewer / fullHookup / amps URL keys from stored hookup state. */
export function appendHookupSearchParams(
  params: URLSearchParams,
  hookups: CampgroundHookupFilters,
): void {
  const n = normalizeHookupFilters(hookups);
  const ampsParam = formatCampgroundAmpsParam(n.amps);
  if (ampsParam) params.set("amps", ampsParam);
  if (n.fullHookup) params.set("fullHookup", "1");
  if (n.water) params.set("water", "1");
  if (n.sewer) params.set("sewer", "1");
}

/**
 * Append hookup keys as resolved for the RPC (cache / dedupe).
 * `fullHookup=1` and `water=1&sewer=1&amps=15,30,50` share one key.
 */
export function appendResolvedHookupSearchParams(
  params: URLSearchParams,
  hookups: CampgroundHookupFilters,
): void {
  const resolved = resolveHookupRpcFilters(hookups);
  const ampsParam = formatCampgroundAmpsParam(resolved.amps);
  if (ampsParam) params.set("amps", ampsParam);
  if (resolved.water) params.set("water", "1");
  if (resolved.sewer) params.set("sewer", "1");
}

export function anySiteFilterActive(
  filters: CampgroundSiteFilters,
  options?: { earliestCheckInUtc?: string },
): boolean {
  return (
    anyHookupFilterActive(filters) ||
    filters.dumpStation ||
    filters.drivewayType != null ||
    filters.rigLength != null ||
    filters.stayKind != null ||
    filters.siteTypes.length > 0 ||
    filters.maxPrice != null ||
    filters.amenityCodes.length > 0 ||
    // guests filters capacity (A25) and drives per-person pricing (A23).
    filters.guests != null ||
    parseSearchStayDates({
      checkIn: filters.checkIn,
      lastNight: filters.lastNight,
      earliestCheckInUtc: options?.earliestCheckInUtc,
    }) != null
  );
}

/** Serialize amp filters for URL (`none,15,30`). Empty → omit. */
export function formatCampgroundAmpsParam(
  amps: readonly ElectricityAmpFilterOption[],
): string | undefined {
  const normalized = normalizeElectricityAmpFilters(amps);
  if (normalized.length === 0) return undefined;
  return normalized.join(",");
}

