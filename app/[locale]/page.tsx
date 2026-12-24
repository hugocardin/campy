import CampgroundListControls from "@/components/search/list/CampgroundListControls";
import SearchResultsPanel from "@/components/search/SearchResultsPanel";
import { SearchViewProvider } from "@/components/search/SearchViewContext";
import { getAllAmenities } from "@/data/amenities/get-amenities";
import { getBookmarkedCampgroundIds } from "@/data/bookmarks/get-bookmarked-campground-ids";
import {
  buildCampgroundSiteFiltersCacheKey,
  getCampgroundProvinces,
  getCampgrounds,
} from "@/data/campgrounds/get-campgrounds";
import { withSearchCardExtras } from "@/data/campgrounds/get-search-card-extras";
import { getCurrentRigSearchPrefs } from "@/data/profile/get-rig-search-prefs";
import { getAllSiteTypes } from "@/data/site-types/get-site-types";
import { bookingEarliestCheckInUtcDate } from "@/lib/bookings/create";
import { resolveGuestPriceCurrencyFilter } from "@/lib/campground-price";
import {
  parseCampgroundGeo,
  parseCampgroundSort,
} from "@/lib/campground-search";
import { campgroundSearchKey } from "@/lib/campground-search-query";
import { countryForRegionCode, parseCountryCode } from "@/lib/countries";
import { resolveListingRegionCode } from "@/lib/listing-regions";
import { parseSiteFiltersWithBaseSearch } from "@/lib/search-base-query";
import { parseSearchViewMode } from "@/lib/search-view-mode";
import { getActionErrorId, translateErrorCode } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import { guestAmenityOptionsFromCatalogAndSelection } from "@/lib/guest-amenity-codes";
import {
  campingSiteAttrsAllowed,
  guestSiteTypeOptionsFromCatalogAndSelection,
  lodgingCodesFromOptions,
  parseGuestSiteTypes,
} from "@/lib/guest-site-types";
import { routes, type CampgroundDetailQuery } from "@/lib/routes";
import {
  resolveGuestRigLengthState,
  resolveGuestRigLengthUnit,
} from "@/lib/site-rig-length";
import { generatePageMetadata } from "@/lib/page-metadata";
import { AlertCircle } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

const PAGE_NAMESPACE = "search.SearchPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.home());

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function firstParam(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

export default async function Home({ searchParams }: PageProps) {
  const params = await searchParams;
  const q = firstParam(params.q);
  const country = parseCountryCode(firstParam(params.country)) ?? "";
  const provinceRaw = firstParam(params.province);
  const provinceCode = resolveListingRegionCode(provinceRaw);
  const province =
    country &&
    provinceCode &&
    countryForRegionCode(provinceCode) !== country
      ? undefined
      : provinceRaw;
  const viewMode = parseSearchViewMode(firstParam(params.view));
  const geo = parseCampgroundGeo({
    lat: firstParam(params.lat),
    lng: firstParam(params.lng),
    radiusKm: firstParam(params.radiusKm),
  });
  const sort = parseCampgroundSort(firstParam(params.sort), {
    geoActive: Boolean(geo),
  });
  const rigUnitParam = firstParam(params.rigUnit);
  const rigUnitParamPresent = "rigUnit" in params;
  const rigLengthParamPresent = "rigLength" in params;
  const typesParamRaw = firstParam(params.types);

  // Prefs + provinces + amenity/site-type catalogs in parallel; campgrounds need length first.
  const [prefs, provincesResult, amenitiesResult, siteTypesResult] =
    await Promise.all([
      getCurrentRigSearchPrefs(),
      getCampgroundProvinces(),
      getAllAmenities(),
      getAllSiteTypes(),
    ]);
  const { preferredRigUnit, defaultRigLength } = prefs;
  if (!amenitiesResult.success) {
    console.warn(
      "[Home] getAllAmenities failed; amenity checkboxes fall back to URL codes",
      amenitiesResult.errorCode,
    );
  }
  if (!siteTypesResult.success) {
    console.warn(
      "[Home] getAllSiteTypes failed; site-type checkboxes fall back to URL codes",
      siteTypesResult.errorCode,
    );
  }
  const siteTypeCatalog = siteTypesResult.success ? siteTypesResult.data : [];
  const lodgingCodes = lodgingCodesFromOptions(siteTypeCatalog);
  const { filters: siteFiltersParsed } = parseSiteFiltersWithBaseSearch(
    {
      amps: firstParam(params.amps),
      electricity: firstParam(params.electricity),
      water: firstParam(params.water),
      sewer: firstParam(params.sewer),
      fullHookup: firstParam(params.fullHookup),
      dump: firstParam(params.dump),
      driveway: firstParam(params.driveway),
      rigLength: firstParam(params.rigLength),
      stay: firstParam(params.stay),
      stayType: firstParam(params.stayType),
      types: typesParamRaw,
      siteTypes: firstParam(params.siteTypes),
      maxPrice: firstParam(params.maxPrice),
      currency: firstParam(params.currency),
      amenities: firstParam(params.amenities),
      checkIn: firstParam(params.checkIn),
      lastNight: firstParam(params.lastNight),
      guests: firstParam(params.guests),
      adults: firstParam(params.adults),
      childAges: firstParam(params.childAges),
      pets: firstParam(params.pets),
    },
    lodgingCodes,
  );
  // Catalog checkboxes + URL-only (stale) codes so the guest can uncheck.
  // RPC fail-closes unknown codes so results stay honest.
  const guestAmenityOptions = guestAmenityOptionsFromCatalogAndSelection(
    amenitiesResult.success ? amenitiesResult.data : [],
    siteFiltersParsed.amenityCodes,
  );
  const guestSiteTypeOptions = guestSiteTypeOptionsFromCatalogAndSelection(
    siteTypeCatalog,
    siteFiltersParsed.siteTypes.length > 0
      ? siteFiltersParsed.siteTypes
      : parseGuestSiteTypes(typesParamRaw),
  );

  const campingOk = campingSiteAttrsAllowed(
    siteFiltersParsed.stayKind,
    siteFiltersParsed.siteTypes,
    lodgingCodes,
  );
  const resolvedRig = resolveGuestRigLengthState({
    raw: firstParam(params.rigLength),
    present: rigLengthParamPresent,
    defaultFeet: defaultRigLength,
    campingOk,
  });
  const siteFilters = {
    ...siteFiltersParsed,
    rigLength: resolvedRig.feet,
  };
  const siteFiltersKey = buildCampgroundSiteFiltersCacheKey(siteFilters);

  const campgroundsResult = await getCampgrounds(
    q,
    sort,
    province,
    geo?.lat,
    geo?.lng,
    geo?.radiusKm,
    siteFiltersKey,
    country,
  );

  // URL wins; else signed-in preference / default; else feet / no length.
  const resolvedRigUnit = resolveGuestRigLengthUnit(
    rigUnitParam,
    preferredRigUnit,
    rigUnitParamPresent,
  );
  const detailQuery: CampgroundDetailQuery = {
    rigUnit: resolvedRigUnit,
    checkIn: siteFilters.checkIn,
    lastNight: siteFilters.lastNight,
    guests: siteFilters.guests,
    adults: siteFilters.adults,
    childAges: siteFilters.childAges,
    pets: siteFilters.pets,
    ...(siteFilters.stayType === "seasonal" ? { stayType: "seasonal" as const } : {}),
  };

  if (!campgroundsResult.success) {
    const tc = await getTranslations("common");
    const tErrors = await getTranslations("errors");
    const errorId = getActionErrorId(campgroundsResult.details);
    const message = translateErrorCode(
      campgroundsResult.errorCode,
      tErrors,
      tc("error"),
      campgroundsResult.details,
    );
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center px-4 text-center">
        <AlertCircle className="h-16 w-16 text-destructive mb-6" />
        <h1 className="text-3xl font-bold tracking-tight mb-4">
          {tc("somethingWentWrong")}
        </h1>
        <p className="text-lg text-muted-foreground max-w-md mb-2">{message}</p>
        {errorId ? (
          <p className="text-sm text-muted-foreground max-w-md mb-8">
            {tc("errorReference", { errorId })}
          </p>
        ) : (
          <div className="mb-8" />
        )}
      </div>
    );
  }

  const { truncated } = campgroundsResult.data;
  const baseCampgrounds = campgroundsResult.data.campgrounds;
  const campgroundIds = baseCampgrounds.map((campground) => campground.id);
  const [campgroundsWithExtras, bookmarkState] = await Promise.all([
    withSearchCardExtras(baseCampgrounds),
    (async () => {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const bookmarkIds = user
        ? await getBookmarkedCampgroundIds(user.id, campgroundIds)
        : null;
      return { user, bookmarkIds };
    })(),
  ]);
  const { user, bookmarkIds } = bookmarkState;
  const campgrounds = campgroundsWithExtras.map((campground) => ({
    ...campground,
    bookmarked: user
      ? bookmarkIds == null
        ? undefined
        : bookmarkIds.has(campground.id)
      : null,
  }));
  const bookmarkStateUnknown = user != null && bookmarkIds == null;
  const provinces = provincesResult.success ? provincesResult.data : [];
  const tControls = await getTranslations("search.controls");
  // Same axes as getCampgrounds; sort omitted — see campgroundSearchKey.
  const mapSearchKey = campgroundSearchKey({
    q,
    province,
    country,
    lat: geo?.lat,
    lng: geo?.lng,
    radiusKm: geo?.radiusKm,
    siteFiltersKey,
  });

  return (
    <Suspense>
    <SearchViewProvider initialViewMode={viewMode}>
    <div className="flex flex-col lg:h-full">
      <div className="flex flex-col flex-1 px-4 sm:px-6 lg:px-8 py-4 lg:min-h-0 lg:overflow-hidden">
        <div className="shrink-0 mb-4">
          <Suspense
            fallback={
              <div className="h-10 rounded-md bg-muted/40 animate-pulse" />
            }
          >
            <CampgroundListControls
              resultCount={campgrounds.length}
              resultsTruncated={truncated}
              provinces={provinces}
              amenityOptions={guestAmenityOptions}
              siteTypeOptions={guestSiteTypeOptions}
              initialRigUnit={resolvedRigUnit}
              preferredRigUnit={preferredRigUnit}
              defaultRigLength={defaultRigLength}
              initialRigLength={resolvedRig.feet}
              earliestCheckInUtc={bookingEarliestCheckInUtcDate()}
            />
          </Suspense>
        </div>

        <div className="flex-1 flex flex-col lg:min-h-0">
          <SearchResultsPanel
            campgrounds={campgrounds}
            searchCenter={
              geo ? { lat: geo.lat, lng: geo.lng } : undefined
            }
            radiusKm={geo?.radiusKm}
            searchKey={mapSearchKey}
            searchQuery={q}
            mapCountry={country}
            detailQuery={detailQuery}
            bookmarkStateUnknown={bookmarkStateUnknown}
            emptyMessage={(() => {
              const trimmedQ = q?.trim();
              const scopedCurrency = resolveGuestPriceCurrencyFilter({
                currency: siteFiltersParsed.priceCurrency,
                maxPrice: siteFiltersParsed.maxPrice,
              });
              if (scopedCurrency != null && trimmedQ) {
                return tControls("noResultsForCurrencyScope", {
                  query: trimmedQ,
                  currency: scopedCurrency,
                });
              }
              if (scopedCurrency != null) {
                return tControls("noResultsCurrencyScope", {
                  currency: scopedCurrency,
                });
              }
              if (trimmedQ) {
                return tControls("noResultsFor", { query: trimmedQ });
              }
              return tControls("noResults");
            })()}
          />
        </div>
      </div>
    </div>
    </SearchViewProvider>
    </Suspense>
  );
}
