"use client";

import { provinceFilterKey } from "@/lib/canadian-provinces";
import {
  CampgroundRadiusKm,
  type CampgroundSiteFilters,
  DEFAULT_CAMPGROUND_RADIUS_KM,
  parseCampgroundGeo,
  parseCampgroundPlaceLabel,
  parseCampgroundSort,
  roundCampgroundCoord,
} from "@/lib/campground-search";
import { isIsoDateString } from "@/lib/site-availability-blocks";
import {
  GUEST_PRICE_CURRENCY,
  formatGuestMaxPriceParam,
  parseGuestMaxPrice,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  formatGuestCountParam,
  parseGuestCount,
} from "@/lib/guest-count";
import {
  CampgroundQueryState,
  buildCampgroundSearchParams,
  campgroundSearchParamsEqual,
  clearedCampgroundQueryState,
  siteFiltersFromQueryState,
  siteFiltersKey,
  withLatestCampgroundFilters,
} from "@/lib/campground-search-query";
import { createDebouncedNavigation } from "@/lib/debounced-navigation";
import type { DrivewayType } from "@/lib/driveway-type";
import { stripLocalePrefix } from "@/lib/locale-path";
import {
  ELECTRICITY_AMP_NONE,
  type ElectricityAmpFilterOption,
  normalizeElectricityAmpFilters,
} from "@/lib/electricity-amps";
import type { SearchSuggestion } from "@/lib/geocoding/types";
import {
  amenityCodeCanonicalKey,
  normalizeGuestAmenityCodes,
} from "@/lib/guest-amenity-codes";
import {
  type GuestSiteTypeCode,
  type GuestSiteTypeOption,
  campingSiteAttrsAllowed,
  lodgingCodesFromOptions,
  normalizeGuestSiteTypes,
} from "@/lib/guest-site-types";
import { routes } from "@/lib/routes";
import {
  convertRigDraftOnUnitChange,
  feetFromRigLengthUrlState,
  formatRigLengthForDisplay,
  guestRigLengthToUrlState,
  parseGuestRigLength,
  resolveGuestRigLengthState,
  resolveGuestRigLengthUnit,
  type RigLengthUnit,
} from "@/lib/site-rig-length";
import type { StayKind } from "@/lib/stay-kind";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type MutableRefObject,
} from "react";
import BaseSearchBar from "@/components/search/BaseSearchBar";
import { addUtcDays } from "@/lib/site-availability-blocks";
import { parseSiteFiltersWithBaseSearch } from "@/lib/search-base-query";
import {
  DEFAULT_SEARCH_PARTY,
  type SearchParty,
} from "@/lib/search-party";
import {
  normalizeSearchSiteBuckets,
  parseSearchSiteBuckets,
  siteBucketsForStayKind,
  siteBucketsFromLegacyTypes,
  type SearchSiteBucket,
} from "@/lib/search-site-buckets";
import { stayDatesHintKey } from "@/lib/campground-search";
import { BOOKING_MAX_NIGHTS } from "@/lib/bookings/create";
import CampgroundSearchFilters, {
  type GuestAmenityOption,
} from "./CampgroundSearchFilters";

export type { GuestAmenityOption };

function clearTimeoutRef(ref: MutableRefObject<number | null>) {
  if (ref.current != null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
}

type Props = {
  resultCount: number;
  /** Non-geo RPC hit the SQL LIMIT — hint to refine filters. */
  resultsTruncated?: boolean;
  provinces: string[];
  /** Admin amenity catalog minus water/sewer/dump/electricity (+ any URL-only codes). */
  amenityOptions?: GuestAmenityOption[];
  /** Guest-filterable site types (+ URL-only stale codes). */
  siteTypeOptions?: GuestSiteTypeOption[];
  /**
   * Server-resolved unit for first paint / URL-absent case (issue #42 step 2).
   * Same rule as `detailQuery.rigUnit` on the home page — do not re-derive.
   */
  initialRigUnit: RigLengthUnit;
  /**
   * Signed-in preference used only to re-resolve when the URL omits `rigUnit`
   * (Clear / back to a preference-default URL).
   */
  preferredRigUnit?: RigLengthUnit | null;
  /**
   * Signed-in `profiles.default_rig_length` (feet), or null. Used when the URL
   * omits `rigLength` (issue #42 step 3).
   */
  defaultRigLength?: number | null;
  /**
   * Server-resolved feet for first paint (URL or profile default). Same rule
   * as the home page search RPC — do not re-derive on mount.
   */
  initialRigLength?: number;
  /**
   * Server-computed earliest bookable check-in (UTC YYYY-MM-DD). Used for
   * date `min`, validation hints, and URL emit so SSR/hydration agree.
   */
  earliestCheckInUtc: string;
};

/** Debounce for free-text search / leave-place URL push. */
const SEARCH_INPUT_DEBOUNCE_MS = 300;
/**
 * Quiet period before starting a search navigation for discrete filter
 * checkboxes (site types, amps, hookups, dump-station, amenities). Chosen at
 * 2.5s so a typical multi-select pass can finish without a reload per click;
 * single-choice selects stay immediate (see replaceQuery). While pending,
 * controls show an aria-live status plus Apply now (`flushPending`).
 */
const FILTER_NAV_DEBOUNCE_MS = 2500;

function toggleAmpFilter(
  current: ElectricityAmpFilterOption[],
  value: ElectricityAmpFilterOption,
  checked: boolean,
): ElectricityAmpFilterOption[] {
  const set = new Set(normalizeElectricityAmpFilters(current));
  if (checked) set.add(value);
  else set.delete(value);
  return normalizeElectricityAmpFilters([...set]);
}

function queryStateFromFilters(
  base: Omit<
    CampgroundQueryState,
    | "amps"
    | "water"
    | "sewer"
    | "fullHookup"
    | "dumpStation"
    | "drivewayType"
    | "rigLength"
    | "rigUnit"
    | "stayKind"
    | "siteTypes"
    | "maxPrice"
    | "priceCurrency"
    | "amenityCodes"
    | "checkIn"
    | "lastNight"
    | "guests"
  >,
  filters: CampgroundSiteFilters,
  rigUnit: RigLengthUnit | undefined,
  /** URL tri-state from {@link resolveGuestRigLengthState} / local pushes. */
  rigLengthUrlState: number | null | undefined,
  baseSearch: {
    siteBuckets: SearchSiteBucket[];
    siteBucketsActive: boolean;
    party: SearchParty;
    partyExplicit: boolean;
  },
): CampgroundQueryState {
  return {
    ...base,
    amps: filters.amps,
    water: filters.water,
    sewer: filters.sewer,
    fullHookup: filters.fullHookup,
    dumpStation: filters.dumpStation,
    drivewayType: filters.drivewayType,
    rigLength: rigLengthUrlState,
    rigUnit,
    stayKind: filters.stayKind,
    siteTypes: filters.siteTypes,
    maxPrice: filters.maxPrice,
    priceCurrency: filters.priceCurrency,
    amenityCodes: filters.amenityCodes,
    checkIn: filters.checkIn,
    lastNight: filters.lastNight,
    guests: filters.guests,
    siteBuckets: baseSearch.siteBuckets,
    siteBucketsActive: baseSearch.siteBucketsActive,
    party: baseSearch.party,
    partyExplicit: baseSearch.partyExplicit,
  };
}

function toggleSiteTypeFilter(
  current: GuestSiteTypeCode[],
  value: GuestSiteTypeCode,
  checked: boolean,
): GuestSiteTypeCode[] {
  const set = new Set(normalizeGuestSiteTypes(current));
  if (checked) set.add(value);
  else set.delete(value);
  return normalizeGuestSiteTypes([...set]);
}

function toggleAmenityFilter(
  current: string[],
  code: string,
  checked: boolean,
): string[] {
  const key = amenityCodeCanonicalKey(code);
  const set = new Set(normalizeGuestAmenityCodes(current));
  if (checked) set.add(key);
  else set.delete(key);
  return normalizeGuestAmenityCodes([...set]);
}

/** Pets imply pet-friendly. Drop that amenity when the party no longer has pets. */
function amenityCodesForPets(
  codes: string[],
  pets: number,
  previousPets: number,
): string[] {
  const next = normalizeGuestAmenityCodes(codes);
  if (pets > 0) return normalizeGuestAmenityCodes([...next, "PET_FRIENDLY"]);
  if (previousPets > 0) {
    return next.filter((code) => code !== "PET_FRIENDLY");
  }
  return next;
}

const EMPTY_AMENITY_OPTIONS: never[] = [];
const EMPTY_SITE_TYPE_OPTIONS: GuestSiteTypeOption[] = [];

export default function CampgroundListControls({
  resultCount,
  resultsTruncated = false,
  provinces,
  amenityOptions = EMPTY_AMENITY_OPTIONS,
  siteTypeOptions = EMPTY_SITE_TYPE_OPTIONS,
  initialRigUnit,
  preferredRigUnit = null,
  defaultRigLength = null,
  initialRigLength,
  earliestCheckInUtc,
}: Props) {
  const t = useTranslations("search.controls");
  const locale = useLocale();
  const lodgingCodes = useMemo(
    () => lodgingCodesFromOptions(siteTypeOptions),
    [siteTypeOptions],
  );
  function buildListSearchParams(next: CampgroundQueryState) {
    return buildCampgroundSearchParams(next, lodgingCodes, {
      earliestCheckInUtc,
    });
  }
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  /** List URL/search reloads only — not campground-detail navigation. */
  const [isListPending, startListTransition] = useTransition();
  const [, startDetailTransition] = useTransition();
  const filterStatusRef = useRef<HTMLParagraphElement>(null);
  const filterApplyNowRef = useRef<HTMLButtonElement>(null);
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  const qParam = searchParams.get("q") ?? "";
  const provinceParamRaw = searchParams.get("province") ?? "";
  // Unknown / malicious ?province= → treat as All (do not surface as an option).
  const provinceParam = provinceFilterKey(provinceParamRaw) ?? "";
  const geo = parseCampgroundGeo({
    lat: searchParams.get("lat") ?? undefined,
    lng: searchParams.get("lng") ?? undefined,
    radiusKm: searchParams.get("radiusKm") ?? undefined,
  });
  const placeParam = parseCampgroundPlaceLabel(
    searchParams.get("place") ?? undefined,
  );
  // Place label only meaningful with active geo.
  const placeLabel = geo ? placeParam : undefined;
  const { filters: urlFiltersParsed, base: urlBaseSearch } =
    parseSiteFiltersWithBaseSearch(
      {
        amps: searchParams.get("amps") ?? undefined,
        electricity: searchParams.get("electricity") ?? undefined,
        water: searchParams.get("water") ?? undefined,
        sewer: searchParams.get("sewer") ?? undefined,
        fullHookup: searchParams.get("fullHookup") ?? undefined,
        dump: searchParams.get("dump") ?? undefined,
        driveway: searchParams.get("driveway") ?? undefined,
        rigLength: searchParams.get("rigLength") ?? undefined,
        stay: searchParams.get("stay") ?? undefined,
        types: searchParams.get("types") ?? undefined,
        siteTypes: searchParams.get("siteTypes") ?? undefined,
        maxPrice: searchParams.get("maxPrice") ?? undefined,
        currency: searchParams.get("currency") ?? undefined,
        amenities: searchParams.get("amenities") ?? undefined,
        checkIn: searchParams.get("checkIn") ?? undefined,
        lastNight: searchParams.get("lastNight") ?? undefined,
        guests: searchParams.get("guests") ?? undefined,
        adults: searchParams.get("adults") ?? undefined,
        childAges: searchParams.get("childAges") ?? undefined,
        pets: searchParams.get("pets") ?? undefined,
      },
      lodgingCodes,
    );
  // Same precedence as the server (`resolveGuestRigLengthUnit` / State).
  const urlRigUnit = resolveGuestRigLengthUnit(
    searchParams.get("rigUnit"),
    preferredRigUnit,
    searchParams.has("rigUnit"),
  );
  const campingOk = campingSiteAttrsAllowed(
    urlFiltersParsed.stayKind,
    urlFiltersParsed.siteTypes,
    lodgingCodes,
  );
  const rigLengthParamPresent = searchParams.has("rigLength");
  const urlRigResolved = resolveGuestRigLengthState({
    raw: searchParams.get("rigLength"),
    present: rigLengthParamPresent,
    defaultFeet: defaultRigLength,
    campingOk,
  });
  const urlRigLength = urlRigResolved.feet;
  const urlRigLengthState = urlRigResolved.urlState;
  const urlFilters = {
    ...urlFiltersParsed,
    rigLength: urlRigLength,
  };
  const urlFiltersKey = `${siteFiltersKey(urlFilters, { earliestCheckInUtc })}|${
    urlBaseSearch.siteBucketsActive ? urlBaseSearch.siteBuckets.join(",") : ""
  }|${urlBaseSearch.partyExplicit ? "1" : "0"}|${urlBaseSearch.party.adults}|${
    urlBaseSearch.party.childAges.join(",")
  }|${urlBaseSearch.party.pets}`;
  // Include unit + explicit-clear presence so back/forward restores toggle/length.
  const urlRigSyncKey = `${urlFiltersKey}|${urlRigUnit}|${
    rigLengthParamPresent ? "1" : "0"
  }`;
  const sortParam = parseCampgroundSort(
    searchParams.get("sort") ?? undefined,
    { geoActive: Boolean(geo) },
  );

  const [preferredRadius, setPreferredRadius] = useState<CampgroundRadiusKm>(
    geo?.radiusKm ?? DEFAULT_CAMPGROUND_RADIUS_KM,
  );
  const [prevGeoRadius, setPrevGeoRadius] = useState(geo?.radiusKm);
  const geoKey = geo ? `${geo.lat}|${geo.lng}|${geo.radiusKm}` : "";
  const [prevGeoKey, setPrevGeoKey] = useState(geoKey);
  const [lastPushedGeoKey, setLastPushedGeoKey] = useState(geoKey);
  // Input shows place label when a place centers the map; otherwise free-text q.
  const displayFromUrl = placeLabel ?? qParam;
  const [search, setSearch] = useState(displayFromUrl);
  const [prevDisplayFromUrl, setPrevDisplayFromUrl] = useState(displayFromUrl);
  const [lastPushedQ, setLastPushedQ] = useState(qParam);
  const [activePlace, setActivePlace] = useState<string | undefined>(placeLabel);
  const [prevPlaceLabel, setPrevPlaceLabel] = useState(placeLabel);
  const [localFilters, setLocalFilters] =
    useState<CampgroundSiteFilters>(urlFilters);
  const [rigUnit, setRigUnit] = useState<RigLengthUnit>(initialRigUnit);
  // Local URL tri-state — owned by replaceQuery / URL sync (not the effect).
  const [rigLengthUrlState, setRigLengthUrlState] = useState<
    number | null | undefined
  >(urlRigLengthState);
  const [prevUrlRigSyncKey, setPrevUrlRigSyncKey] = useState(urlRigSyncKey);
  const [lastPushedFiltersKey, setLastPushedFiltersKey] =
    useState(urlFiltersKey);
  const [lastPushedRigUnit, setLastPushedRigUnit] =
    useState<RigLengthUnit>(initialRigUnit);
  const [rigDraft, setRigDraft] = useState(
    formatRigLengthForDisplay(
      initialRigLength ?? urlRigLength,
      initialRigUnit,
    ),
  );
  const [maxPriceDraft, setMaxPriceDraft] = useState(
    formatGuestMaxPriceParam(urlFilters.maxPrice) ?? "",
  );
  const [checkInDraft, setCheckInDraft] = useState(urlFilters.checkIn ?? "");
  const [lastNightDraft, setLastNightDraft] = useState(
    urlFilters.lastNight ?? "",
  );
  const [guestsDraft, setGuestsDraft] = useState(
    formatGuestCountParam(urlFilters.guests) ?? "",
  );
  const [checkOutDraft, setCheckOutDraft] = useState(
    urlFilters.lastNight ? addUtcDays(urlFilters.lastNight, 1) : "",
  );
  const [siteBucketsDraft, setSiteBucketsDraft] = useState<SearchSiteBucket[]>(
    urlBaseSearch.siteBuckets,
  );
  const [siteBucketsActive, setSiteBucketsActive] = useState(
    urlBaseSearch.siteBucketsActive,
  );
  const [partyDraft, setPartyDraft] = useState<SearchParty>(urlBaseSearch.party);
  const [partyExplicit, setPartyExplicit] = useState(urlBaseSearch.partyExplicit);
  // Last searched base-bar values. Drafts above stay local until Search / Enter.
  const [appliedSiteBuckets, setAppliedSiteBuckets] = useState<SearchSiteBucket[]>(
    urlBaseSearch.siteBuckets,
  );
  const [appliedSiteBucketsActive, setAppliedSiteBucketsActive] = useState(
    urlBaseSearch.siteBucketsActive,
  );
  const [appliedParty, setAppliedParty] = useState<SearchParty>(urlBaseSearch.party);
  const [appliedPartyExplicit, setAppliedPartyExplicit] = useState(
    urlBaseSearch.partyExplicit,
  );
  const [nearMePending, setNearMePending] = useState(false);
  const [pendingPlace, setPendingPlace] = useState<{
    label: string;
    lat: number;
    lng: number;
  } | null>(null);
  const [nearMeCoords, setNearMeCoords] = useState<{
    lat: number;
    lng: number;
  } | null>(null);
  // Ref so search debounce flush never reads a stale rigDraft closure.
  const rigDraftRef = useRef(rigDraft);
  const rigUnitRef = useRef(rigUnit);
  const maxPriceDraftRef = useRef(maxPriceDraft);
  const checkInDraftRef = useRef(checkInDraft);
  const lastNightDraftRef = useRef(lastNightDraft);
  const guestsDraftRef = useRef(guestsDraft);
  const guestsDebounceRef = useRef<number | null>(null);

  const debounceTimeoutRef = useRef<number | null>(null);
  const rigDebounceRef = useRef<number | null>(null);
  const maxPriceDebounceRef = useRef<number | null>(null);
  /** True after editing away from a place label until the leave navigation lands. */
  const [leavePlacePending, setLeavePlacePending] = useState(false);
  /** Quiet-period hint while multi-select filter nav is debounced (results still stale). */
  const [filterNavPending, setFilterNavPending] = useState(false);
  /**
   * True while a filter-debounce list replace is in flight. Set from navigate
   * `reason` (`debounce` / `flushPending`); cleared when `isListPending` ends
   * (render sync below) so a later unrelated list transition cannot inherit it.
   */
  const [filterListFlush, setFilterListFlush] = useState(false);
  const [prevIsListPending, setPrevIsListPending] = useState(isListPending);
  const geoRequestIdRef = useRef(0);
  const cancelledRef = useRef(false);
  const latestParamsRef = useRef<CampgroundQueryState>(
    queryStateFromFilters(
      {
        q: placeLabel ? "" : search,
        sort: sortParam,
        province: provinceParam,
        lat: geo?.lat,
        lng: geo?.lng,
        radiusKm: geo?.radiusKm ?? preferredRadius,
        place: placeLabel,
      },
      urlFilters,
      rigUnit,
      urlRigLengthState,
      urlBaseSearch,
    ),
  );
  // Stable controller (lazy useState — navigate wired in layout effect below).
  const [filterNav] = useState(() =>
    createDebouncedNavigation<CampgroundQueryState>({
      debounceMs: FILTER_NAV_DEBOUNCE_MS,
      onPendingChange: setFilterNavPending,
    }),
  );
  /**
   * External URL adoption signal. Epoch-only: do not put `searchParams` in the
   * cancel effect deps (that re-cancelled on every own push after the first Back).
   */
  const [externalUrlSignal, setExternalUrlSignal] = useState<{
    epoch: number;
    query: string;
  }>({ epoch: 0, query: "" });
  /** Last query we actually pushed (or adopted from external URL) — for no-op skips. */
  const lastReplacedParamsRef = useRef(
    new URLSearchParams(searchParams.toString()),
  );
  // Live search text for navigate-time merge (avoid freezing q while holding).
  const searchRef = useRef(search);
  const pathnameRef = useRef(pathname);
  /** Place-centered search: keep q empty so RPC does not also ILIKE the label. */
  /**
   * Commit a pending filter debounce before leaving the page.
   *
   * Writes the held target with `history.replaceState` (sync) so a concurrent
   * Link/`router.push` is not raced by `startTransition(router.replace)`.
   * Uses `window.location.pathname` (locale prefix intact). Skips replaceState
   * once Next has already committed another route (unmount after leave).
   * While mounted, `flushPending` clears the timer (navigate no-ops when params
   * already match). On unload/unmount, `cancel` after the URL is committed.
   */
  function flushPendingFiltersForLeave(options?: { syncOnly?: boolean }) {
    const pending = filterNav.peekPending();
    if (pending == null) return;
    // Next may already have committed the destination URL before passive cleanup.
    if (stripLocalePrefix(window.location.pathname) !== pathnameRef.current) {
      filterNav.cancel();
      return;
    }
    const next: CampgroundQueryState = {
      ...pending,
      // Unsent Where text stays local until Search / Enter, including when a
      // debounced filter flush writes history on the way out of the page.
      q: pending.place ? "" : pending.q,
    };
    latestParamsRef.current = next;
    const params = buildListSearchParams(next);
    if (!campgroundSearchParamsEqual(params, lastReplacedParamsRef.current)) {
      const query = params.toString();
      const path = window.location.pathname;
      const url = query ? `${path}?${query}` : path;
      window.history.replaceState(window.history.state ?? null, "", url);
      lastReplacedParamsRef.current = new URLSearchParams(params.toString());
    }
    if (options?.syncOnly) {
      filterNav.cancel();
      return;
    }
    filterNav.flushPending();
  }

  /** True when this click is a same-tab in-app navigation away from this page. */
  function shouldFlushFiltersBeforeAnchorClick(
    event: MouseEvent,
    anchor: Element,
  ): boolean {
    if (!(anchor instanceof HTMLAnchorElement)) return false;
    if (event.button !== 0) return false;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return false;
    }
    if (anchor.hasAttribute("download")) return false;
    const target = anchor.getAttribute("target");
    if (target != null && target !== "" && target !== "_self") return false;
    const href = anchor.getAttribute("href");
    if (href == null || href === "" || href.startsWith("#")) return false;
    let url: URL;
    try {
      url = new URL(href, window.location.href);
    } catch {
      return false;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (url.origin !== window.location.origin) return false;
    // Stay on this page (hash/query-only): let the normal debounce/`router.replace` run.
    if (stripLocalePrefix(url.pathname) === pathnameRef.current) return false;
    return true;
  }

  // Wire navigate outside render (react-hooks/refs).
  useLayoutEffect(() => {
    filterNav.setNavigate((state, { reason }) => {
      const fromFilterDebounce =
        reason === "debounce" || reason === "flushPending";
      // Hold the searched query from `state`. Unsent Where text stays local
      // until Search / Enter, including while a quick filter is in flight.
      const next: CampgroundQueryState = {
        ...state,
        // Place-centered: empty q so the RPC does not also match the label.
        q: state.place ? "" : state.q,
      };
      latestParamsRef.current = next;
      // Match lastPushedQ to what we actually push (not the pre-merge scheduled q).
      setLastPushedQ(next.q.trim());
      const params = buildListSearchParams(next);
      // Skip when equal to the last push (or external URL we adopted) — not the
      // possibly-stale in-flight `searchParams` during isListPending.
      if (campgroundSearchParamsEqual(params, lastReplacedParamsRef.current)) {
        if (fromFilterDebounce) setFilterListFlush(false);
        return;
      }
      lastReplacedParamsRef.current = new URLSearchParams(params.toString());
      const query = params.toString();
      // Keep Apply now through this list reload only for filter debounce flushes
      // (timer / Apply now), not search-text or Clear flushNow.
      setFilterListFlush(fromFilterDebounce);
      // Timer path: move focus off Apply now before paint hides it later.
      if (
        fromFilterDebounce &&
        document.activeElement === filterApplyNowRef.current
      ) {
        filterStatusRef.current?.focus({ preventScroll: true });
      }
      startListTransition(() => {
        router.replace(query ? `${pathname}?${query}` : pathname);
      });
    });
  }, [filterNav, lodgingCodes, pathname, router, startListTransition]);

  // Clear filter-flush flag when the list transition ends (not an effect —
  // avoids react-hooks/set-state-in-effect while keeping the flag honest).
  if (isListPending !== prevIsListPending) {
    setPrevIsListPending(isListPending);
    if (!isListPending && filterListFlush) {
      setFilterListFlush(false);
    }
  }

  // Sync search input from URL only for external changes (back/forward / Clear).
  if (displayFromUrl !== prevDisplayFromUrl) {
    setPrevDisplayFromUrl(displayFromUrl);
    const externalQ = qParam !== lastPushedQ;
    const externalPlace = placeLabel !== prevPlaceLabel;
    if (externalQ || externalPlace) {
      setExternalUrlSignal((prev) => ({
        epoch: prev.epoch + 1,
        query: searchParams.toString(),
      }));
      setLastPushedQ(qParam);
      setPrevPlaceLabel(placeLabel);
      setActivePlace(placeLabel);
      // URL owns navigation — drop a stale leave-place push (setState-during-render).
      setLeavePlacePending(false);
      setNearMePending(false);
      setPendingPlace(null);
      setNearMeCoords(null);
      if (search !== displayFromUrl) {
        setSearch(displayFromUrl);
      }
    } else {
      setPrevPlaceLabel(placeLabel);
    }
  }

  // Sync filter *state* from URL only for external changes (not our pending push).
  // Always adopt URL filter values; only rewrite rigDraft on external navigations
  // so a mid-type draft ("40") is not clobbered by our own echo for "4".
  if (urlRigSyncKey !== prevUrlRigSyncKey) {
    setPrevUrlRigSyncKey(urlRigSyncKey);
    const isExternal =
      urlFiltersKey !== lastPushedFiltersKey || urlRigUnit !== lastPushedRigUnit;
    if (isExternal) {
      setExternalUrlSignal((prev) => ({
        epoch: prev.epoch + 1,
        query: searchParams.toString(),
      }));
      setLastPushedFiltersKey(urlFiltersKey);
      setLastPushedRigUnit(urlRigUnit);
      // setState only during render (react-hooks/refs); effects sync refs below.
      setRigUnit(urlRigUnit);
      setRigLengthUrlState(urlRigLengthState);
      setRigDraft(formatRigLengthForDisplay(urlRigLength, urlRigUnit));
      setMaxPriceDraft(formatGuestMaxPriceParam(urlFilters.maxPrice) ?? "");
      setCheckInDraft(urlFilters.checkIn ?? "");
      setLastNightDraft(urlFilters.lastNight ?? "");
      setGuestsDraft(formatGuestCountParam(urlFilters.guests) ?? "");
      setCheckOutDraft(
        urlFilters.lastNight ? addUtcDays(urlFilters.lastNight, 1) : "",
      );
      setSiteBucketsDraft(urlBaseSearch.siteBuckets);
      setSiteBucketsActive(urlBaseSearch.siteBucketsActive);
      setPartyDraft(urlBaseSearch.party);
      setPartyExplicit(urlBaseSearch.partyExplicit);
      setAppliedSiteBuckets(urlBaseSearch.siteBuckets);
      setAppliedSiteBucketsActive(urlBaseSearch.siteBucketsActive);
      setAppliedParty(urlBaseSearch.party);
      setAppliedPartyExplicit(urlBaseSearch.partyExplicit);
      setNearMePending(false);
      setPendingPlace(null);
      setNearMeCoords(null);
      // Filter-only Back/Forward leaves q/place unchanged, so the display sync
      // above does not run. Drop a local Near-me toggle so the URL geo wins.
      setLeavePlacePending(false);
      setLastPushedGeoKey(geoKey);
    }
    setLocalFilters(urlFilters);
  }

  // Radius-only (or other geo-only) Back/Forward keeps q, place, and filters.
  // Adopt that URL and clear a local leave-place toggle the same way.
  if (geoKey !== prevGeoKey) {
    setPrevGeoKey(geoKey);
    if (geoKey !== lastPushedGeoKey) {
      setLastPushedGeoKey(geoKey);
      setExternalUrlSignal((prev) => ({
        epoch: prev.epoch + 1,
        query: searchParams.toString(),
      }));
      setLeavePlacePending(false);
      setNearMePending(false);
      setPendingPlace(null);
      setNearMeCoords(null);
    }
  }

  // Keep preferred radius in sync when geo URL changes (e.g. back/forward).
  if (geo?.radiusKm != null && geo.radiusKm !== prevGeoRadius) {
    setPrevGeoRadius(geo.radiusKm);
    setPreferredRadius(geo.radiusKm);
  } else if (geo?.radiusKm == null && prevGeoRadius != null) {
    setPrevGeoRadius(undefined);
  }

  useEffect(() => {
    // Base-bar drafts stay out of this ref. Quick filters and sort reuse the
    // last searched q / place / buckets / party until Search or Enter.
    const committedQ = placeLabel ? "" : lastPushedQ;
    if (filterNavPending || isListPending) {
      latestParamsRef.current = { ...latestParamsRef.current, q: committedQ };
      return;
    }
    // Build from applied state only — do not re-seed from URL here (avoids a race
    // where a pending clear is overwritten before router.replace lands).
    latestParamsRef.current = queryStateFromFilters(
      {
        // Place-centered search: keep q empty so RPC does not also ILIKE the label.
        q: committedQ,
        sort: sortParam,
        province: provinceParam,
        lat: geo?.lat,
        lng: geo?.lng,
        radiusKm: geo?.radiusKm ?? preferredRadius,
        place: placeLabel,
      },
      localFilters,
      rigUnit,
      rigLengthUrlState,
      {
        siteBuckets: appliedSiteBuckets,
        siteBucketsActive: appliedSiteBucketsActive,
        party: appliedParty,
        partyExplicit: appliedPartyExplicit,
      },
    );
  }, [
    lastPushedQ,
    placeLabel,
    sortParam,
    provinceParam,
    geo?.lat,
    geo?.lng,
    geo?.radiusKm,
    preferredRadius,
    localFilters,
    rigUnit,
    rigLengthUrlState,
    appliedSiteBuckets,
    appliedSiteBucketsActive,
    appliedParty,
    appliedPartyExplicit,
    filterNavPending,
    isListPending,
  ]);

  // Stay filtering already drops incompatible buckets from parsed state and
  // results, but a shared URL can still carry them (e.g. stay=camping&siteTypes=cabin).
  // Rewrite that query to the same canonical params the next filter write would emit.
  useEffect(() => {
    const rawSiteTypes = searchParams.get("siteTypes")?.trim() ?? "";
    if (rawSiteTypes === "") return;
    const requested = parseSearchSiteBuckets(rawSiteTypes);
    const allowed = siteBucketsForStayKind(requested, urlFilters.stayKind);
    if (requested.join(",") === allowed.join(",")) return;
    if (filterNavPending || isListPending) return;

    const canonical = buildListSearchParams({
      ...latestParamsRef.current,
      q: latestParamsRef.current.place ? "" : latestParamsRef.current.q,
      siteBuckets: allowed,
      siteBucketsActive: allowed.length > 0,
    });
    if (
      campgroundSearchParamsEqual(
        canonical,
        new URLSearchParams(searchParams.toString()),
      )
    ) {
      return;
    }
    lastReplacedParamsRef.current = new URLSearchParams(canonical.toString());
    const query = canonical.toString();
    startListTransition(() => {
      router.replace(query ? `${pathname}?${query}` : pathname);
    });
    // Compare the live URL to stay-filtered buckets; replaceQuery is not involved.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rewrite only when the URL buckets disagree with stay
  }, [searchParams, urlFilters.stayKind, filterNavPending, isListPending]);

  // Cancel pending debounced pushes after external URL sync (back/forward).
  // Layout effect keyed only on the epoch signal — not live searchParams — so our
  // own pushes landing do not cancel a filter/search debounce armed mid-flight.
  useLayoutEffect(() => {
    if (externalUrlSignal.epoch === 0) return;
    clearTimeoutRef(debounceTimeoutRef);
    filterNav.cancel();
    lastReplacedParamsRef.current = new URLSearchParams(externalUrlSignal.query);
  }, [externalUrlSignal, filterNav]);

  // Sync refs after render-time setState (external URL sync). Event handlers
  // use updateRigDraft / updateRigUnit so the ref is current before the next paint.
  useEffect(() => {
    searchRef.current = search;
  }, [search]);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    rigDraftRef.current = rigDraft;
  }, [rigDraft]);

  useEffect(() => {
    rigUnitRef.current = rigUnit;
  }, [rigUnit]);

  useEffect(() => {
    maxPriceDraftRef.current = maxPriceDraft;
  }, [maxPriceDraft]);

  useEffect(() => {
    checkInDraftRef.current = checkInDraft;
  }, [checkInDraft]);

  useEffect(() => {
    lastNightDraftRef.current = lastNightDraft;
  }, [lastNightDraft]);

  useEffect(() => {
    guestsDraftRef.current = guestsDraft;
  }, [guestsDraft]);

  useEffect(() => {
    cancelledRef.current = false;

    /** In-app leave via links: flush before Next.js commits the new route. */
    function onDocumentClickCapture(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!anchor) return;
      if (!shouldFlushFiltersBeforeAnchorClick(event, anchor)) return;
      flushPendingFiltersForLeave();
    }

    /** Refresh / tab close / mobile pagehide: keep pending filters in the URL. */
    function onPageHide() {
      flushPendingFiltersForLeave({ syncOnly: true });
    }

    document.addEventListener("click", onDocumentClickCapture, true);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("click", onDocumentClickCapture, true);
      window.removeEventListener("pagehide", onPageHide);
      cancelledRef.current = true;
      geoRequestIdRef.current += 1;
      // Typing drafts still drop; pending discrete filters commit to history so
      // Back/refresh keep the selection the user already made.
      clearTimeoutRef(debounceTimeoutRef);
      clearTimeoutRef(rigDebounceRef);
      clearTimeoutRef(maxPriceDebounceRef);
      clearTimeoutRef(guestsDebounceRef);
      flushPendingFiltersForLeave({ syncOnly: true });
    };
    // flushPendingFiltersForLeave reads refs + stable filterNav.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount/leave only
  }, [filterNav]);

  function clearSearchDebounce() {
    clearTimeoutRef(debounceTimeoutRef);
  }

  /** Pending debounced target if any, else the live params ref. */
  function currentQueryBase(): CampgroundQueryState {
    return filterNav.peekPending() ?? latestParamsRef.current;
  }

  /** Clear geo + remap distance sort when finishing a leave-place navigation. */
  function leavePlaceUrlPatch(
    latest: CampgroundQueryState,
  ): Partial<CampgroundQueryState> & Pick<CampgroundQueryState, "sort"> {
    return {
      place: undefined,
      lat: undefined,
      lng: undefined,
      radiusKm: undefined,
      sort: latest.sort === "distance" ? "name" : latest.sort,
    };
  }

  function updateRigDraft(value: string) {
    rigDraftRef.current = value;
    setRigDraft(value);
  }

  function updateRigUnit(unit: RigLengthUnit) {
    rigUnitRef.current = unit;
    setRigUnit(unit);
  }

  /**
   * Parse the live draft → URL tri-state via {@link guestRigLengthToUrlState}
   * (empty → clear when a default exists; equals default → omit).
   */
  function resolveRigDraft(): number | null | undefined {
    const draft = rigDraftRef.current;
    if (draft.trim() === "") {
      return guestRigLengthToUrlState(null, defaultRigLength);
    }
    const parsed = parseGuestRigLength(draft, rigUnitRef.current);
    if (parsed == null) {
      updateRigDraft("");
      return guestRigLengthToUrlState(null, defaultRigLength);
    }
    return guestRigLengthToUrlState(parsed, defaultRigLength);
  }

  /**
   * Cancel a pending rig debounce and return the draft value (flush into next patch).
   * Always reads `rigDraftRef` so timers started on an older search render still see
   * the latest typed length.
   */
  function takePendingRigLength(): number | null | undefined {
    if (rigDebounceRef.current != null) {
      clearTimeoutRef(rigDebounceRef);
      return resolveRigDraft();
    }
    return latestParamsRef.current.rigLength;
  }

  function updateMaxPriceDraft(value: string) {
    maxPriceDraftRef.current = value;
    setMaxPriceDraft(value);
  }

  function resolveMaxPriceDraft(): number | undefined {
    const draft = maxPriceDraftRef.current.trim();
    if (draft === "") return undefined;
    // Keep invalid mid-typing drafts in the field; only apply when parseable.
    return parseGuestMaxPrice(draft);
  }

  function takePendingMaxPrice(): number | undefined {
    if (maxPriceDebounceRef.current != null) {
      clearTimeoutRef(maxPriceDebounceRef);
      return resolveMaxPriceDraft();
    }
    return latestParamsRef.current.maxPrice;
  }

  function updateStayDrafts(next: { checkIn?: string; lastNight?: string }) {
    if ("checkIn" in next) {
      const value = next.checkIn ?? "";
      checkInDraftRef.current = value;
      setCheckInDraft(value);
    }
    if ("lastNight" in next) {
      const value = next.lastNight ?? "";
      lastNightDraftRef.current = value;
      setLastNightDraft(value);
    }
  }

  function updateGuestsDraft(value: string) {
    guestsDraftRef.current = value;
    setGuestsDraft(value);
  }

  function resolveGuestsDraft(): number | undefined {
    const draft = guestsDraftRef.current.trim();
    if (draft === "") return undefined;
    return parseGuestCount(draft);
  }

  /** Cancel pending guests debounce and return the live draft. */
  function takePendingGuests(): number | undefined {
    clearTimeoutRef(guestsDebounceRef);
    return resolveGuestsDraft();
  }

  /**
   * Flush current stay drafts into the next navigation (same role as
   * takePendingRigLength / takePendingMaxPrice). Date inputs are not
   * debounced, so this always reads the live refs.
   */
  function takePendingStayDates(): {
    checkIn?: string;
    lastNight?: string;
  } {
    // Base-bar dates stay local until Search. Quick filters keep the last search.
    return {
      checkIn: latestParamsRef.current.checkIn,
      lastNight: latestParamsRef.current.lastNight,
    };
  }

  function cancelGeolocation() {
    geoRequestIdRef.current += 1;
    setGeoBusy(false);
  }

  /**
   * Apply filter/search state locally and push the URL (search). Pass
   * `{ debounce: true }` for filter checkboxes so rapid toggles coalesce; the
   * scheduled target is held by `filterNav` so URL-sync effects cannot clobber
   * sort/province/geo before the quiet period ends.
   */
  function replaceQuery(
    next: CampgroundQueryState,
    options?: { debounce?: boolean; syncBaseDrafts?: boolean },
  ) {
    // Normalize place-mode q before tracking / scheduling (matches navigate).
    const normalized: CampgroundQueryState = {
      ...next,
      q: next.place ? "" : next.q,
    };
    const trimmedQ = normalized.q.trim();
    setLastPushedQ(trimmedQ);
    setActivePlace(normalized.place);
    setPrevPlaceLabel(normalized.place);
    const nextUnit: RigLengthUnit = normalized.rigUnit === "m" ? "m" : "ft";
    const campingAttrsOk = campingSiteAttrsAllowed(
      normalized.stayKind,
      normalized.siteTypes,
      lodgingCodes,
    );
    // URL state (omit / null / number) vs resolved feet for localFilters /
    // lastPushed key — must match what URL sync will resolve after replace,
    // or our own echo is treated as external and clobbers mid-type drafts.
    const resolvedFeet = feetFromRigLengthUrlState(
      normalized.rigLength,
      defaultRigLength,
      campingAttrsOk,
    );
    const filtersForKey = {
      ...siteFiltersFromQueryState(normalized, lodgingCodes),
      rigLength: resolvedFeet,
    };
    const nextKey = `${siteFiltersKey(filtersForKey, { earliestCheckInUtc })}|${
      normalized.siteBucketsActive
        ? (normalized.siteBuckets ?? []).join(",")
        : ""
    }|${normalized.partyExplicit ? "1" : "0"}|${normalized.party?.adults ?? ""}|${
      normalized.party?.childAges.join(",") ?? ""
    }|${normalized.party?.pets ?? ""}`;
    setLastPushedFiltersKey(nextKey);
    setLastPushedRigUnit(nextUnit);
    setLastPushedGeoKey(
      normalized.lat != null && normalized.lng != null
        ? `${normalized.lat}|${normalized.lng}|${normalized.radiusKm ?? ""}`
        : "",
    );
    setLocalFilters(filtersForKey);
    setRigLengthUrlState(normalized.rigLength);
    updateRigUnit(nextUnit);
    const appliedBuckets = normalized.siteBucketsActive
      ? (normalized.siteBuckets ?? [])
      : siteBucketsFromLegacyTypes(normalized.siteTypes);
    setAppliedSiteBuckets(appliedBuckets);
    setAppliedSiteBucketsActive(Boolean(normalized.siteBucketsActive));
    setAppliedParty(normalized.party ?? { ...DEFAULT_SEARCH_PARTY, childAges: [] });
    setAppliedPartyExplicit(Boolean(normalized.partyExplicit));
    // Quick filters must not clobber unsent base-bar drafts. Search, Clear,
    // and stay filtering of a just-written query adopt the normalized buckets.
    if (options?.syncBaseDrafts) {
      setSiteBucketsDraft(appliedBuckets);
      setSiteBucketsActive(Boolean(normalized.siteBucketsActive));
      if (normalized.party) setPartyDraft(normalized.party);
      setPartyExplicit(Boolean(normalized.partyExplicit));
    }
    // Do not overwrite mid-typing drafts here — external URL sync does that.
    if (!campingAttrsOk) {
      updateRigDraft("");
    }
    latestParamsRef.current = normalized;

    if (options?.debounce) {
      filterNav.schedule(normalized);
      return;
    }
    filterNav.flushNow(normalized);
  }

  function onSearchInputChange(nextValue: string) {
    searchRef.current = nextValue;
    setSearch(nextValue);
    setNearMePending(false);
    setNearMeCoords(null);
    setPendingPlace(null);
    // Leaving place or near-me stays local until Search clears geo with the text.
    if ((activePlace && nextValue !== activePlace) || (geo && !placeLabel)) {
      setActivePlace(undefined);
      setLeavePlacePending(true);
    }
  }

  function onSelectPlace(
    place: Extract<SearchSuggestion, { kind: "place" }>,
  ) {
    clearSearchDebounce();
    filterNav.cancel();
    setLeavePlacePending(false);
    const label = place.subtitle
      ? `${place.label}, ${place.subtitle}`
      : place.label;
    searchRef.current = label;
    setSearch(label);
    setGeoError(null);
    setActivePlace(label);
    setLeavePlacePending(false);
    setNearMePending(false);
    setNearMeCoords(null);
    setPendingPlace({
      label,
      lat: roundCampgroundCoord(place.lat),
      lng: roundCampgroundCoord(place.lng),
    });
  }

  function onSelectCampground(
    campground: Extract<SearchSuggestion, { kind: "campground" }>,
  ) {
    clearSearchDebounce();
    flushPendingFiltersForLeave();
    setLeavePlacePending(false);
    startDetailTransition(() => {
      const latest = currentQueryBase();
      router.push(
        routes.campgroundDetail(campground.id, {
          rigUnit: rigUnitRef.current,
          checkIn: latest.checkIn,
          lastNight: latest.lastNight,
          guests: latest.guests,
        }),
      );
    });
  }

  function onRigUnitChange(nextUnit: RigLengthUnit) {
    const fromUnit = rigUnitRef.current;
    if (nextUnit === fromUnit) return;
    clearSearchDebounce();
    // Cancel pending rig debounce and flush the draft in the *current* unit
    // before flipping (avoids a stale timer re-parsing metres as a new feet value).
    const feet = takePendingRigLength();
    const converted = convertRigDraftOnUnitChange(
      rigDraftRef.current,
      fromUnit,
      nextUnit,
      locale,
    );
    updateRigUnit(nextUnit);
    updateRigDraft(converted);
    const latest = currentQueryBase();
    // Leaving place or near-me stays local until Search / Enter.
    const placeAfter = latest.place;
    replaceQuery(
      withLatestCampgroundFilters(latest, {
        q: placeAfter ? "" : latest.q,
        sort: latest.sort,
        rigLength: feet,
        rigUnit: nextUnit,
      }, lodgingCodes),
    );
  }

  /**
   * Apply a filter patch; flush pending rig / max-price drafts so they are not
   * dropped. Pass `{ debounce: true }` for filter checkboxes only —
   * single-choice selects stay immediate (URL-controlled displays must not
   * snap back during a quiet period).
   */
  function replaceWithFilters(
    patch: Parameters<typeof withLatestCampgroundFilters>[1],
    options?: { debounce?: boolean },
  ) {
    clearSearchDebounce();
    // Prefer a pending debounced target so a second checkbox click during the
    // quiet period builds on leave-place / prior toggles, not URL-rebuilt state.
    const latest = currentQueryBase();
    // Unsent Where / Near me edits must not drop geo when a quick filter,
    // sort, province, or radius change runs. Search / Enter commits that.
    const rigLength = takePendingRigLength();
    const maxPrice = takePendingMaxPrice();
    const stayDates = takePendingStayDates();
    const guests = takePendingGuests();
    const placeAfter = "place" in patch ? patch.place : latest.place;
    replaceQuery(
      withLatestCampgroundFilters(latest, {
        ...patch,
        // Base-bar text is applied only by Search / Enter. Quick filters keep
        // the last searched query even if the Where field has unsent edits.
        q: placeAfter ? "" : latest.q,
        sort: patch.sort ?? latest.sort,
        // Flush only when camping stays allowed; lodging clears via withLatest.
        ...("rigLength" in patch ? {} : { rigLength }),
        ...("maxPrice" in patch ? {} : { maxPrice }),
        ...("checkIn" in patch || "lastNight" in patch ? {} : stayDates),
        ...("guests" in patch ? {} : { guests }),
      }, lodgingCodes),
      options?.debounce ? { debounce: true } : undefined,
    );
  }

  const nearMeActive =
    nearMePending || (Boolean(geo && !placeLabel) && !leavePlacePending);

  function onNearMe() {
    setGeoError(null);
    if (nearMeActive) {
      cancelGeolocation();
      setNearMePending(false);
      setNearMeCoords(null);
      setLeavePlacePending(true);
      return;
    }
    if (!navigator.geolocation) {
      setGeoError(t("geoUnavailable"));
      return;
    }
    const requestId = ++geoRequestIdRef.current;
    setGeoBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (cancelledRef.current || requestId !== geoRequestIdRef.current) {
          return;
        }
        setGeoBusy(false);
        searchRef.current = "";
        setSearch("");
        setActivePlace(undefined);
        setLeavePlacePending(false);
        setPendingPlace(null);
        setNearMeCoords({
          lat: roundCampgroundCoord(pos.coords.latitude),
          lng: roundCampgroundCoord(pos.coords.longitude),
        });
        setNearMePending(true);
      },
      (err) => {
        if (cancelledRef.current || requestId !== geoRequestIdRef.current) {
          return;
        }
        setGeoBusy(false);
        setGeoError(
          err.code === err.PERMISSION_DENIED
            ? t("geoDenied")
            : t("geoUnavailable"),
        );
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60_000 },
    );
  }

  // Status through quiet period + any list reload (search typing included).
  const showFilterUpdateStatus = filterNavPending || isListPending;
  // Apply now only for filter-debounce quiet/flush — not search-text reloads.
  const showFilterApplyNow =
    filterNavPending || (filterListFlush && isListPending);

  // Timer/transition end can hide Apply now while focused — move before paint
  // (passive useEffect runs too late; Chromium already dropped focus to body).
  useLayoutEffect(() => {
    if (showFilterApplyNow) return;
    if (document.activeElement === filterApplyNowRef.current) {
      filterStatusRef.current?.focus({ preventScroll: true });
    }
  }, [showFilterApplyNow]);

  function onApplyPendingFilters() {
    // Move focus off the button before it becomes inert after flush.
    filterStatusRef.current?.focus({ preventScroll: true });
    filterNav.flushPending();
  }

  function onSortChange(sort: ReturnType<typeof parseCampgroundSort>) {
    replaceWithFilters({
      q: search,
      sort,
    });
  }

  function onProvinceChange(province: string) {
    replaceWithFilters({
      q: search,
      sort: latestParamsRef.current.sort,
      province,
    });
  }

  function onStayKindChange(stayKind: StayKind | undefined) {
    setSiteBucketsDraft((current) => siteBucketsForStayKind(current, stayKind));
    replaceWithFilters({
      q: latestParamsRef.current.place ? "" : latestParamsRef.current.q,
      sort: latestParamsRef.current.sort,
      stayKind,
    });
  }

  function onRadiusChange(radiusKm: CampgroundRadiusKm) {
    setPreferredRadius(radiusKm);
    replaceWithFilters({
      q: search,
      sort: latestParamsRef.current.sort,
      radiusKm,
    });
  }

  function onClearFilters() {
    clearSearchDebounce();
    filterNav.cancel();
    setLeavePlacePending(false);
    clearTimeoutRef(rigDebounceRef);
    clearTimeoutRef(maxPriceDebounceRef);
    clearTimeoutRef(guestsDebounceRef);
    cancelGeolocation();
    searchRef.current = "";
    setSearch("");
    setActivePlace(undefined);
    // Explicit clear when a profile default would otherwise reapply.
    updateRigDraft("");
    updateMaxPriceDraft("");
    updateStayDrafts({ checkIn: "", lastNight: "" });
    setCheckOutDraft("");
    updateGuestsDraft("");
    setSiteBucketsDraft([]);
    setSiteBucketsActive(false);
    setPartyDraft({ ...DEFAULT_SEARCH_PARTY, childAges: [] });
    setPartyExplicit(false);
    setAppliedSiteBuckets([]);
    setAppliedSiteBucketsActive(false);
    setAppliedParty({ ...DEFAULT_SEARCH_PARTY, childAges: [] });
    setAppliedPartyExplicit(false);
    setNearMePending(false);
    setPendingPlace(null);
    setNearMeCoords(null);
    setGeoError(null);
    replaceQuery({
      ...clearedCampgroundQueryState(),
      rigLength: guestRigLengthToUrlState(null, defaultRigLength),
    });
  }

  function onBaseCheckInChange(checkIn: string) {
    setCheckInDraft(checkIn);
    checkInDraftRef.current = checkIn;
    if (
      isIsoDateString(checkIn) &&
      isIsoDateString(checkOutDraft) &&
      checkOutDraft <= checkIn
    ) {
      setCheckOutDraft("");
    }
  }

  function onBaseCheckOutChange(checkOut: string) {
    setCheckOutDraft(checkOut);
  }

  function onSiteBucketToggle(bucket: SearchSiteBucket, checked: boolean) {
    const stayKind = currentQueryBase().stayKind;
    const next = siteBucketsForStayKind(
      normalizeSearchSiteBuckets(
        checked
          ? [...siteBucketsDraft, bucket]
          : siteBucketsDraft.filter((item) => item !== bucket),
      ),
      stayKind,
    );
    setSiteBucketsDraft(next);
    setSiteBucketsActive(true);
  }

  function onPartyChange(party: SearchParty) {
    setPartyDraft(party);
    setPartyExplicit(true);
  }

  function onPartyClear() {
    setPartyDraft({ ...DEFAULT_SEARCH_PARTY, childAges: [] });
    setPartyExplicit(false);
  }

  function onBaseSearch() {
    clearSearchDebounce();
    const checkIn = checkInDraftRef.current.trim();
    const lastNight =
      isIsoDateString(checkOutDraft) && addUtcDays(checkOutDraft, -1)
        ? addUtcDays(checkOutDraft, -1)
        : "";
    const datesValid =
      isIsoDateString(checkIn) &&
      isIsoDateString(lastNight) &&
      checkOutDraft > checkIn;
    const nearCoords = nearMeCoords;
    const radiusKm = latestParamsRef.current.radiusKm ?? preferredRadius;
    const petAmenityCodes = amenityCodesForPets(
      currentQueryBase().amenityCodes,
      partyExplicit ? partyDraft.pets : 0,
      appliedParty.pets,
    );
    const basePatch = {
      checkIn: datesValid ? checkIn : undefined,
      lastNight: datesValid ? lastNight : undefined,
      siteBuckets: siteBucketsDraft,
      siteBucketsActive,
      siteTypes: siteBucketsActive ? [] : currentQueryBase().siteTypes,
      party: partyDraft,
      partyExplicit,
      // Clear must drop a leftover legacy guests=N. An explicit party still
      // derives guests from the party inside withLatestCampgroundFilters.
      guests: undefined,
      amenityCodes: petAmenityCodes,
    };
    setLeavePlacePending(false);
    setNearMePending(false);
    setPendingPlace(null);
    setNearMeCoords(null);
    if (pendingPlace && search === pendingPlace.label) {
      replaceQuery(
        withLatestCampgroundFilters(currentQueryBase(), {
          ...basePatch,
          q: "",
          sort: "distance",
          place: pendingPlace.label,
          lat: pendingPlace.lat,
          lng: pendingPlace.lng,
          radiusKm,
        }, lodgingCodes),
        { syncBaseDrafts: true },
      );
      return;
    }
    if (nearMePending && nearCoords) {
      replaceQuery(
        withLatestCampgroundFilters(currentQueryBase(), {
          ...basePatch,
          q: "",
          sort: "distance",
          place: undefined,
          lat: nearCoords.lat,
          lng: nearCoords.lng,
          radiusKm,
        }, lodgingCodes),
        { syncBaseDrafts: true },
      );
      return;
    }
    const text = search.trim();
    const keepPlace = Boolean(placeLabel) && text === placeLabel && !leavePlacePending;
    const keepNear =
      Boolean(geo && !placeLabel) && !leavePlacePending && text === "";
    const clearGeo = Boolean(geo) && !keepPlace && !keepNear;
    replaceQuery(
      withLatestCampgroundFilters(currentQueryBase(), {
        ...basePatch,
        q: keepPlace || keepNear ? "" : text,
        sort: clearGeo
          ? leavePlaceUrlPatch(currentQueryBase()).sort
          : currentQueryBase().sort,
        ...(clearGeo ? leavePlaceUrlPatch(currentQueryBase()) : {}),
      }, lodgingCodes),
      { syncBaseDrafts: true },
    );
  }

  function onCheckInChange(checkIn: string) {
    let lastNight = lastNightDraftRef.current;
    // Clear last night when a new check-in moves past it.
    if (
      isIsoDateString(checkIn) &&
      isIsoDateString(lastNight) &&
      lastNight < checkIn
    ) {
      lastNight = "";
    }
    updateStayDrafts({ checkIn, lastNight });
    replaceWithFilters({
      q: search,
      sort: currentQueryBase().sort,
      checkIn: isIsoDateString(checkIn) ? checkIn : undefined,
      lastNight: isIsoDateString(lastNight) ? lastNight : undefined,
    });
  }

  function onLastNightChange(lastNight: string) {
    updateStayDrafts({ lastNight });
    const checkIn = checkInDraftRef.current;
    replaceWithFilters({
      q: search,
      sort: currentQueryBase().sort,
      checkIn: isIsoDateString(checkIn) ? checkIn : undefined,
      lastNight: isIsoDateString(lastNight) ? lastNight : undefined,
    });
  }

  function onGuestsChange(value: string) {
    updateGuestsDraft(value);
    clearTimeoutRef(guestsDebounceRef);
    guestsDebounceRef.current = window.setTimeout(() => {
      guestsDebounceRef.current = null;
      const latest = currentQueryBase();
      replaceWithFilters({
        q: latest.place ? "" : latest.q,
        sort: latest.sort,
        guests: parseGuestCount(guestsDraftRef.current),
      });
    }, SEARCH_INPUT_DEBOUNCE_MS);
  }

  function onGuestsBlur() {
    clearTimeoutRef(guestsDebounceRef);
    replaceWithFilters({
      q: search,
      sort: currentQueryBase().sort,
      guests: resolveGuestsDraft(),
    });
  }

  function onSiteTypeToggle(code: GuestSiteTypeCode, checked: boolean) {
    const latest = currentQueryBase();
    replaceWithFilters(
      {
        q: search,
        sort: latest.sort,
        siteTypes: toggleSiteTypeFilter(latest.siteTypes, code, checked),
      },
      { debounce: true },
    );
  }

  function onAmpToggle(value: ElectricityAmpFilterOption, checked: boolean) {
    const latest = currentQueryBase();
    // Checking None clears Full hookup; withLatest normalizes.
    replaceWithFilters(
      {
        q: search,
        sort: latest.sort,
        amps: toggleAmpFilter(latest.amps, value, checked),
        ...(checked && value === ELECTRICITY_AMP_NONE
          ? { fullHookup: false }
          : {}),
      },
      { debounce: true },
    );
  }

  function onFullHookupToggle(checked: boolean) {
    // Own flag only — water/sewer stay as stored; normalize strips
    // amp None. RPC ORs water/sewer; UI shows them checked+disabled.
    replaceWithFilters(
      {
        q: search,
        sort: currentQueryBase().sort,
        fullHookup: checked,
      },
      { debounce: true },
    );
  }

  function onHookupToggle(key: "water" | "sewer", checked: boolean) {
    replaceWithFilters(
      {
        q: search,
        sort: currentQueryBase().sort,
        [key]: checked,
      },
      { debounce: true },
    );
  }

  function onDrivewayChange(drivewayType: DrivewayType | undefined) {
    replaceWithFilters({
      q: search,
      sort: latestParamsRef.current.sort,
      drivewayType,
    });
  }

  function onRigDraftChange(value: string) {
    updateRigDraft(value);
    clearTimeoutRef(rigDebounceRef);
    rigDebounceRef.current = window.setTimeout(() => {
      rigDebounceRef.current = null;
      const latest = currentQueryBase();
      replaceQuery(
        withLatestCampgroundFilters(latest, {
          q: latest.place ? "" : latest.q,
          sort: latest.sort,
          rigLength: resolveRigDraft(),
          rigUnit: rigUnitRef.current,
        }, lodgingCodes),
      );
    }, SEARCH_INPUT_DEBOUNCE_MS);
  }

  function onMaxPriceDraftChange(value: string) {
    updateMaxPriceDraft(value);
    clearTimeoutRef(maxPriceDebounceRef);
    maxPriceDebounceRef.current = window.setTimeout(() => {
      maxPriceDebounceRef.current = null;
      const latest = currentQueryBase();
      replaceQuery(
        withLatestCampgroundFilters(latest, {
          q: latest.place ? "" : latest.q,
          sort: latest.sort,
          maxPrice: resolveMaxPriceDraft(),
          priceCurrency: latest.priceCurrency ?? GUEST_PRICE_CURRENCY,
        }, lodgingCodes),
      );
    }, SEARCH_INPUT_DEBOUNCE_MS);
  }

  function onPriceCurrencyChange(priceCurrency: GuestPriceCurrency) {
    replaceWithFilters({
      q: search,
      sort: latestParamsRef.current.sort,
      maxPrice: resolveMaxPriceDraft(),
      priceCurrency,
    });
  }

  function onDumpStationToggle(checked: boolean) {
    replaceWithFilters(
      {
        q: search,
        sort: currentQueryBase().sort,
        dumpStation: checked,
      },
      { debounce: true },
    );
  }

  function onAmenityToggle(code: string, checked: boolean) {
    const latest = currentQueryBase();
    replaceWithFilters(
      {
        q: search,
        sort: latest.sort,
        amenityCodes: toggleAmenityFilter(latest.amenityCodes, code, checked),
      },
      { debounce: true },
    );
  }

  const baseLastNight = isIsoDateString(checkOutDraft)
    ? addUtcDays(checkOutDraft, -1)
    : "";
  const dateHintKey = stayDatesHintKey({
    checkIn: checkInDraft,
    lastNight: baseLastNight,
    earliestCheckInUtc,
  });
  const dateHint =
    checkInDraft && checkOutDraft && checkOutDraft <= checkInDraft
      ? t("checkOutErrorRange")
      : dateHintKey === "stayDatesHint"
        ? ""
        : dateHintKey === "stayDatesErrorTooLong"
          ? t(dateHintKey, { max: BOOKING_MAX_NIGHTS })
          : t(
              dateHintKey === "stayDatesErrorRange"
                ? "checkOutErrorRange"
                : dateHintKey,
            );

  return (
    <div className="space-y-4">
      <BaseSearchBar
        search={search}
        nearMeActive={nearMeActive}
        geoBusy={geoBusy}
        checkIn={checkInDraft}
        checkOut={checkOutDraft}
        earliestCheckInUtc={earliestCheckInUtc}
        siteBuckets={siteBucketsDraft}
        party={partyDraft}
        disabled={geoBusy || isListPending}
        dateHint={dateHint}
        onSearchInputChange={onSearchInputChange}
        onSelectPlace={onSelectPlace}
        onSelectCampground={onSelectCampground}
        onNearMe={onNearMe}
        onCheckInChange={onBaseCheckInChange}
        onCheckOutChange={onBaseCheckOutChange}
        onSiteBucketToggle={onSiteBucketToggle}
        onPartyChange={onPartyChange}
        onPartyClear={onPartyClear}
        onSearch={onBaseSearch}
      />
    <CampgroundSearchFilters
      hideBaseSearch
      resultCount={resultCount}
      resultsTruncated={resultsTruncated}
      provinces={provinces}
      amenityOptions={amenityOptions}
      siteTypeOptions={siteTypeOptions}
      earliestCheckInUtc={earliestCheckInUtc}
      search={search}
      sortParam={sortParam}
      provinceParam={provinceParam}
      geo={geo}
      placeLabel={placeLabel}
      localFilters={localFilters}
      urlMaxPrice={urlFilters.maxPrice}
      urlPriceCurrency={urlFilters.priceCurrency}
      checkInDraft={checkInDraft}
      lastNightDraft={lastNightDraft}
      guestsDraft={guestsDraft}
      maxPriceDraft={maxPriceDraft}
      rigDraft={rigDraft}
      rigUnit={rigUnit}
      geoBusy={geoBusy}
      isListPending={isListPending}
      filterNavPending={filterNavPending}
      showFilterUpdateStatus={showFilterUpdateStatus}
      showFilterApplyNow={showFilterApplyNow}
      geoError={geoError}
      filterStatusRef={filterStatusRef}
      filterApplyNowRef={filterApplyNowRef}
      onSearchInputChange={onSearchInputChange}
      onSelectPlace={onSelectPlace}
      onSelectCampground={onSelectCampground}
      onSortChange={onSortChange}
      onProvinceChange={onProvinceChange}
      onStayKindChange={onStayKindChange}
      onRadiusChange={onRadiusChange}
      onNearMe={onNearMe}
      onClearFilters={onClearFilters}
      onApplyPendingFilters={onApplyPendingFilters}
      onCheckInChange={onCheckInChange}
      onLastNightChange={onLastNightChange}
      onGuestsChange={onGuestsChange}
      onGuestsBlur={onGuestsBlur}
      onSiteTypeToggle={onSiteTypeToggle}
      onAmpToggle={onAmpToggle}
      onFullHookupToggle={onFullHookupToggle}
      onHookupToggle={onHookupToggle}
      onDrivewayChange={onDrivewayChange}
      onRigDraftChange={onRigDraftChange}
      onRigUnitChange={onRigUnitChange}
      onMaxPriceDraftChange={onMaxPriceDraftChange}
      onPriceCurrencyChange={onPriceCurrencyChange}
      onDumpStationToggle={onDumpStationToggle}
      onAmenityToggle={onAmenityToggle}
    />
    </div>
  );
}
