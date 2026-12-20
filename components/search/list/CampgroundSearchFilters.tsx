"use client";

import SearchSuggestInput from "@/components/search/SearchSuggestInput";
import RigLengthInput from "@/components/rig-length/RigLengthInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { BOOKING_MAX_NIGHTS } from "@/lib/bookings/create";
import {
  CAMPGROUND_RADIUS_KM_PRESETS,
  type CampgroundRadiusKm,
  type CampgroundSiteFilters,
  type CampgroundSort,
  DEFAULT_CAMPGROUND_RADIUS_KM,
  anySiteFilterActive,
  parseCampgroundSort,
  stayDatesHintKey,
} from "@/lib/campground-search";
import {
  GUEST_MAX_PRICE_CAP,
  GUEST_PRICE_CURRENCIES,
  GUEST_PRICE_CURRENCY,
  parseGuestPriceCurrency,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import { isCanadianProvinceCode } from "@/lib/canadian-provinces";
import type { DrivewayType } from "@/lib/driveway-type";
import {
  ELECTRICITY_AMP_NONE,
  type ElectricityAmpFilterOption,
} from "@/lib/electricity-amps";
import type { SearchSuggestion } from "@/lib/geocoding/types";
import {
  amenityCodeCanonicalKey,
  normalizeGuestAmenityCodes,
} from "@/lib/guest-amenity-codes";
import { GUEST_COUNT_MAX, GUEST_COUNT_MIN } from "@/lib/guest-count";
import {
  type GuestSiteTypeCode,
  type GuestSiteTypeOption,
  campingSiteAttrsAllowed,
  lodgingCodesFromOptions,
} from "@/lib/guest-site-types";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import { addUtcDays, isIsoDateString } from "@/lib/site-availability-blocks";
import { siteTypeLabel } from "@/lib/site-types/attributes";
import type { RigLengthUnit } from "@/lib/site-rig-length";
import type { StayKind } from "@/lib/stay-kind";
import { translateCode } from "@/lib/translate-code";
import { LocateFixed } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import type { RefObject } from "react";

export type GuestAmenityOption = {
  code: string;
};

const ALL_PROVINCES = "__all__";
const STAY_ANY = "__any__";
const DRIVEWAY_ANY = "__any__";

const AMP_FILTERS: {
  value: ElectricityAmpFilterOption;
  labelKey: "filterAmpNone" | "filterAmp15" | "filterAmp30" | "filterAmp50";
}[] = [
  { value: ELECTRICITY_AMP_NONE, labelKey: "filterAmpNone" },
  { value: 15, labelKey: "filterAmp15" },
  { value: 30, labelKey: "filterAmp30" },
  { value: 50, labelKey: "filterAmp50" },
];

const HOOKUP_AMENITY_FILTERS: {
  key: "water" | "sewer";
  labelKey: "filterWater" | "filterSewer";
}[] = [
  { key: "water", labelKey: "filterWater" },
  { key: "sewer", labelKey: "filterSewer" },
];

export type CampgroundSearchFiltersProps = {
  resultCount: number;
  resultsTruncated: boolean;
  provinces: string[];
  amenityOptions: GuestAmenityOption[];
  siteTypeOptions: GuestSiteTypeOption[];
  earliestCheckInUtc: string;
  search: string;
  sortParam: CampgroundSort;
  provinceParam: string;
  geo: { lat: number; lng: number; radiusKm: CampgroundRadiusKm } | undefined;
  placeLabel: string | undefined;
  localFilters: CampgroundSiteFilters;
  /** URL-resolved filters for price-currency display (scope note). */
  urlMaxPrice: number | undefined;
  urlPriceCurrency: string | undefined;
  checkInDraft: string;
  lastNightDraft: string;
  guestsDraft: string;
  maxPriceDraft: string;
  rigDraft: string;
  rigUnit: RigLengthUnit;
  geoBusy: boolean;
  isListPending: boolean;
  filterNavPending: boolean;
  showFilterUpdateStatus: boolean;
  showFilterApplyNow: boolean;
  geoError: string | null;
  filterStatusRef: RefObject<HTMLParagraphElement | null>;
  filterApplyNowRef: RefObject<HTMLButtonElement | null>;
  onSearchInputChange: (value: string) => void;
  onSelectPlace: (place: Extract<SearchSuggestion, { kind: "place" }>) => void;
  onSelectCampground: (
    campground: Extract<SearchSuggestion, { kind: "campground" }>,
  ) => void;
  onSortChange: (sort: CampgroundSort) => void;
  onProvinceChange: (province: string) => void;
  onStayKindChange: (stayKind: StayKind | undefined) => void;
  onRadiusChange: (radiusKm: CampgroundRadiusKm) => void;
  onNearMe: () => void;
  onClearFilters: () => void;
  onApplyPendingFilters: () => void;
  onCheckInChange: (checkIn: string) => void;
  onLastNightChange: (lastNight: string) => void;
  onGuestsChange: (value: string) => void;
  onGuestsBlur: () => void;
  onSiteTypeToggle: (code: GuestSiteTypeCode, checked: boolean) => void;
  onAmpToggle: (value: ElectricityAmpFilterOption, checked: boolean) => void;
  onFullHookupToggle: (checked: boolean) => void;
  onHookupToggle: (key: "water" | "sewer", checked: boolean) => void;
  onDrivewayChange: (drivewayType: DrivewayType | undefined) => void;
  onRigDraftChange: (value: string) => void;
  onRigUnitChange: (unit: RigLengthUnit) => void;
  onMaxPriceDraftChange: (value: string) => void;
  onPriceCurrencyChange: (currency: GuestPriceCurrency) => void;
  onDumpStationToggle: (checked: boolean) => void;
  onAmenityToggle: (code: string, checked: boolean) => void;
  /** Base search bar owns Where, dates, site type, guests, and Near me. */
  hideBaseSearch?: boolean;
};

/**
 * Guest search filter chrome. URL writes, debounce, and geolocation stay in
 * `CampgroundListControls`; this file is the restylable markup.
 */
export default function CampgroundSearchFilters({
  resultCount,
  resultsTruncated,
  provinces,
  amenityOptions,
  siteTypeOptions,
  earliestCheckInUtc,
  search,
  sortParam,
  provinceParam,
  geo,
  placeLabel,
  localFilters,
  urlMaxPrice,
  urlPriceCurrency,
  checkInDraft,
  lastNightDraft,
  guestsDraft,
  maxPriceDraft,
  rigDraft,
  rigUnit,
  geoBusy,
  isListPending,
  filterNavPending,
  showFilterUpdateStatus,
  showFilterApplyNow,
  geoError,
  filterStatusRef,
  filterApplyNowRef,
  onSearchInputChange,
  onSelectPlace,
  onSelectCampground,
  onSortChange,
  onProvinceChange,
  onStayKindChange,
  onRadiusChange,
  onNearMe,
  onClearFilters,
  onApplyPendingFilters,
  onCheckInChange,
  onLastNightChange,
  onGuestsChange,
  onGuestsBlur,
  onSiteTypeToggle,
  onAmpToggle,
  onFullHookupToggle,
  onHookupToggle,
  onDrivewayChange,
  onRigDraftChange,
  onRigUnitChange,
  onMaxPriceDraftChange,
  onPriceCurrencyChange,
  onDumpStationToggle,
  onAmenityToggle,
  hideBaseSearch = false,
}: CampgroundSearchFiltersProps) {
  const t = useTranslations("search.controls");
  const tAmenities = useTranslations("amenities");
  const tProvinces = useTranslations("search.provinces");
  const locale = useLocale();

  const discreteControlsDisabled = geoBusy || isListPending;
  const stayDatesHint = stayDatesHintKey({
    checkIn: checkInDraft,
    lastNight: lastNightDraft,
    earliestCheckInUtc,
  });
  const provinceKeys =
    provinceParam &&
    isCanadianProvinceCode(provinceParam) &&
    !provinces.includes(provinceParam)
      ? [...provinces, provinceParam]
      : provinces;
  const provinceOptions = provinceKeys
    .map((key) => ({
      key,
      label: isCanadianProvinceCode(key) ? tProvinces(key) : key,
    }))
    .sort((a, b) =>
      a.label.localeCompare(b.label, locale, { sensitivity: "base" }),
    );
  const hasFilters = Boolean(
    search ||
      placeLabel ||
      provinceParam ||
      geo ||
      anySiteFilterActive(localFilters, { earliestCheckInUtc }),
  );
  const selectedAmps = new Set(localFilters.amps);
  const selectedSiteTypes = new Set(localFilters.siteTypes);
  const selectedAmenityKeys = new Set(
    normalizeGuestAmenityCodes(localFilters.amenityCodes),
  );
  const sortedAmenityOptions = [...amenityOptions].sort((a, b) => {
    const la = translateCode(tAmenities, "codes", a.code);
    const lb = translateCode(tAmenities, "codes", b.code);
    return la.localeCompare(lb, locale, { sensitivity: "base" });
  });
  const showCampingSiteAttrs = campingSiteAttrsAllowed(
    localFilters.stayKind,
    localFilters.siteTypes,
    lodgingCodesFromOptions(siteTypeOptions),
  );
  const visibleSiteTypes = siteTypeOptions.filter((opt) => {
    if (localFilters.stayKind === "lodging") return opt.is_lodging;
    if (localFilters.stayKind === "camping") return !opt.is_lodging;
    return true;
  });

  return (
    // Password managers (e.g. Proton Pass) inject attrs like `data-protonpass-form`
    // onto this shell before hydration. suppressHydrationWarning only silences THIS
    // node's attributes. Keep its className/attrs derived from SSR-safe state only
    // (URL + server props), or remove the flag and re-check the console.
    <div
      className={`space-y-4 ${
        isListPending || geoBusy || filterNavPending ? "opacity-80" : ""
      }`}
      suppressHydrationWarning
    >
      {/* Always mounted: reserves height (no checkbox jump) and keeps the live
          region in the DOM so AT announces text changes. */}
      <div className="flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <p
          ref={filterStatusRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          className="outline-none"
        >
          {showFilterUpdateStatus ? t("filtersUpdating") : ""}
        </p>
        <Button
          ref={filterApplyNowRef}
          type="button"
          variant="ghost"
          size="sm"
          tabIndex={showFilterApplyNow ? 0 : -1}
          aria-hidden={!showFilterApplyNow}
          className={`h-auto px-0 text-foreground underline-offset-4 hover:bg-transparent hover:underline ${
            showFilterApplyNow ? "" : "invisible pointer-events-none"
          }`}
          onClick={onApplyPendingFilters}
        >
          {t("filtersApplyNow")}
        </Button>
      </div>
      <div className="md:flex md:flex-wrap md:items-end md:gap-4 lg:gap-6 space-y-4 md:space-y-0">
        {hideBaseSearch ? null : (
        <SearchSuggestInput
          value={search}
          onChange={onSearchInputChange}
          onSelectPlace={onSelectPlace}
          onSelectCampground={onSelectCampground}
          disabled={geoBusy}
        />
        )}

        <Select
          value={sortParam}
          disabled={discreteControlsDisabled}
          onValueChange={(value) => {
            onSortChange(parseCampgroundSort(value, { geoActive: Boolean(geo) }));
          }}
        >
          <SelectTrigger className="w-45">
            <SelectValue placeholder={t("sortLabel")} />
          </SelectTrigger>
          <SelectContent>
            {geo ? (
              <SelectItem value="distance">{t("sortDistance")}</SelectItem>
            ) : null}
            <SelectItem value="name">{t("sortNameAsc")}</SelectItem>
            <SelectItem value="name-desc">{t("sortNameDesc")}</SelectItem>
            <SelectItem value="price">{t("sortPriceAsc")}</SelectItem>
            <SelectItem value="price-desc">{t("sortPriceDesc")}</SelectItem>
            <SelectItem value="rating">{t("sortRating")}</SelectItem>
            <SelectItem value="city">{t("sortCity")}</SelectItem>
            <SelectItem value="province">{t("sortProvince")}</SelectItem>
          </SelectContent>
        </Select>

        <Select
          value={provinceParam || ALL_PROVINCES}
          disabled={discreteControlsDisabled}
          onValueChange={(value) => {
            onProvinceChange(value === ALL_PROVINCES ? "" : value);
          }}
        >
          <SelectTrigger className="w-56">
            <SelectValue placeholder={t("provinceLabel")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROVINCES}>{t("provinceAll")}</SelectItem>
            {provinceOptions.map(({ key, label }) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {hideBaseSearch ? null : (
        <Select
          value={localFilters.stayKind ?? STAY_ANY}
          disabled={discreteControlsDisabled}
          onValueChange={(value) => {
            const stayKind: StayKind | undefined =
              value === STAY_ANY ? undefined : (value as StayKind);
            onStayKindChange(stayKind);
          }}
        >
          <SelectTrigger className="w-44" aria-label={t("stayKindLabel")}>
            <SelectValue placeholder={t("stayKindLabel")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={STAY_ANY}>{t("stayKindAny")}</SelectItem>
            <SelectItem value="camping">{t("stayKindCamping")}</SelectItem>
            <SelectItem value="lodging">{t("stayKindLodging")}</SelectItem>
          </SelectContent>
        </Select>
        )}

        {geo ? (
          <Select
            value={String(geo.radiusKm)}
            disabled={discreteControlsDisabled}
            onValueChange={(value) => {
              const nextRadius = (
                CAMPGROUND_RADIUS_KM_PRESETS as readonly number[]
              ).includes(Number(value))
                ? (Number(value) as CampgroundRadiusKm)
                : DEFAULT_CAMPGROUND_RADIUS_KM;
              onRadiusChange(nextRadius);
            }}
          >
            <SelectTrigger className="w-44" aria-label={t("radiusLabel")}>
              <SelectValue placeholder={t("radiusLabel")} />
            </SelectTrigger>
            <SelectContent>
              {CAMPGROUND_RADIUS_KM_PRESETS.map((km) => (
                <SelectItem key={km} value={String(km)}>
                  {t("radiusKm", { km })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {hideBaseSearch ? null : (
        <Button
          type="button"
          variant={geo ? "default" : "outline"}
          onClick={onNearMe}
          disabled={discreteControlsDisabled}
          aria-label={t("nearMe")}
        >
          <LocateFixed className="h-4 w-4" />
          {geoBusy ? t("nearMeLocating") : t("nearMe")}
        </Button>
        )}

        {hasFilters || geoBusy ? (
          <Button
            type="button"
            variant="outline"
            disabled={discreteControlsDisabled}
            onClick={onClearFilters}
          >
            {t("clearFilters")}
          </Button>
        ) : null}

        <div className="text-sm text-muted-foreground md:ml-auto space-y-0.5">
          <p>{t("resultCount", { count: resultCount })}</p>
          {resultsTruncated ? (
            <p className="text-xs">{t("resultsTruncated")}</p>
          ) : null}
        </div>
      </div>

      <div
        className="space-y-3"
        role="group"
        aria-labelledby="site-filters-label"
        aria-describedby="site-filters-hint"
      >
        <p
          id="site-filters-label"
          className="text-sm font-medium text-foreground"
        >
          {t("siteFiltersLabel")}
        </p>
        {hideBaseSearch ? null : (
        <div
          className="flex flex-wrap items-end gap-x-5 gap-y-3"
          role="group"
          aria-labelledby="stay-dates-label"
          aria-describedby="stay-dates-hint"
        >
          <p id="stay-dates-label" className="sr-only">
            {t("stayDatesLabel")}
          </p>
          <div>
            <Label
              htmlFor="search-check-in"
              className="text-sm font-medium text-muted-foreground"
            >
              {t("checkInLabel")}
            </Label>
            <Input
              id="search-check-in"
              type="date"
              className="mt-1.5 w-44"
              value={checkInDraft}
              min={earliestCheckInUtc}
              disabled={discreteControlsDisabled}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE_PROPS}
              onChange={(e) => onCheckInChange(e.target.value)}
            />
          </div>
          <div>
            <Label
              htmlFor="search-last-night"
              className="text-sm font-medium text-muted-foreground"
            >
              {t("lastNightLabel")}
            </Label>
            <Input
              id="search-last-night"
              type="date"
              className="mt-1.5 w-44"
              value={lastNightDraft}
              min={checkInDraft || earliestCheckInUtc}
              max={
                isIsoDateString(checkInDraft)
                  ? addUtcDays(checkInDraft, BOOKING_MAX_NIGHTS - 1)
                  : undefined
              }
              disabled={discreteControlsDisabled}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE_PROPS}
              onChange={(e) => onLastNightChange(e.target.value)}
            />
          </div>
          <div>
            <Label
              htmlFor="search-guests"
              className="text-sm font-medium text-muted-foreground"
            >
              {t("guestsLabel")}
            </Label>
            <Input
              id="search-guests"
              type="number"
              inputMode="numeric"
              min={GUEST_COUNT_MIN}
              max={GUEST_COUNT_MAX}
              step={1}
              className="mt-1.5 w-28"
              placeholder={t("guestsPlaceholder")}
              value={guestsDraft}
              disabled={discreteControlsDisabled}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE_PROPS}
              onChange={(e) => onGuestsChange(e.target.value)}
              onBlur={onGuestsBlur}
            />
          </div>
          <p
            id="stay-dates-hint"
            className="text-xs text-muted-foreground basis-full"
          >
            {stayDatesHint === "stayDatesErrorTooLong"
              ? t(stayDatesHint, { max: BOOKING_MAX_NIGHTS })
              : t(stayDatesHint)}
          </p>
          <p className="text-xs text-muted-foreground basis-full">
            {t("guestsHint", { min: GUEST_COUNT_MIN, max: GUEST_COUNT_MAX })}
          </p>
        </div>
        )}
        {hideBaseSearch ? null : (
        <fieldset
          className="flex flex-wrap items-center gap-x-5 gap-y-2 border-0 p-0 m-0"
          disabled={discreteControlsDisabled}
        >
          <legend className="text-sm font-medium text-muted-foreground mr-1 float-left">
            {t("siteTypesLabel")}
          </legend>
          {visibleSiteTypes.map((opt) => {
            const code = opt.code;
            const id = `site-type-${code}`;
            return (
              <div key={code} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  checked={selectedSiteTypes.has(code)}
                  disabled={discreteControlsDisabled}
                  onCheckedChange={(checked) => {
                    onSiteTypeToggle(code, checked === true);
                  }}
                />
                <Label htmlFor={id} className="font-normal cursor-pointer">
                  {siteTypeLabel(opt, locale)}
                </Label>
              </div>
            );
          })}
        </fieldset>
        )}

        <fieldset
          className="flex flex-wrap items-center gap-x-5 gap-y-2 border-0 p-0 m-0"
          disabled={discreteControlsDisabled}
        >
          <legend className="text-sm font-medium text-muted-foreground mr-1 float-left">
            {t("electricityAmpsLabel")}
          </legend>
          {AMP_FILTERS.map(({ value, labelKey }) => {
            const id = `amp-${value}`;
            return (
              <div key={String(value)} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  checked={selectedAmps.has(value)}
                  disabled={discreteControlsDisabled}
                  onCheckedChange={(checked) => {
                    onAmpToggle(value, checked === true);
                  }}
                />
                <Label htmlFor={id} className="font-normal cursor-pointer">
                  {t(labelKey)}
                </Label>
              </div>
            );
          })}
        </fieldset>

        <fieldset
          className="flex flex-wrap items-center gap-x-5 gap-y-2 border-0 p-0 m-0"
          disabled={discreteControlsDisabled}
        >
          <legend className="text-sm font-medium text-muted-foreground mr-1 float-left">
            {t("waterSewerLabel")}
          </legend>
          <div className="flex items-center gap-2">
            <Checkbox
              id="hookup-fullHookup"
              checked={localFilters.fullHookup}
              disabled={discreteControlsDisabled}
              aria-describedby="full-hookup-hint"
              onCheckedChange={(checked) => {
                onFullHookupToggle(checked === true);
              }}
            />
            <Label
              htmlFor="hookup-fullHookup"
              className="font-normal cursor-pointer"
            >
              {t("filterFullHookup")}
            </Label>
          </div>
          {HOOKUP_AMENITY_FILTERS.map(({ key, labelKey }) => {
            const id = `hookup-${key}`;
            const impliedByFullHookup = localFilters.fullHookup;
            return (
              <div key={key} className="flex items-center gap-2">
                <Checkbox
                  id={id}
                  checked={localFilters[key] || impliedByFullHookup}
                  disabled={discreteControlsDisabled || impliedByFullHookup}
                  onCheckedChange={(checked) => {
                    onHookupToggle(key, checked === true);
                  }}
                />
                <Label htmlFor={id} className="font-normal cursor-pointer">
                  {t(labelKey)}
                </Label>
              </div>
            );
          })}
        </fieldset>
        <p id="full-hookup-hint" className="text-xs text-muted-foreground">
          {t("fullHookupHint")}
        </p>

        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          {showCampingSiteAttrs ? (
            <div>
              <Label
                htmlFor="driveway-filter"
                className="text-sm font-medium text-muted-foreground"
              >
                {t("drivewayLabel")}
              </Label>
              <Select
                value={localFilters.drivewayType ?? DRIVEWAY_ANY}
                disabled={discreteControlsDisabled}
                onValueChange={(value) => {
                  const drivewayType: DrivewayType | undefined =
                    value === DRIVEWAY_ANY
                      ? undefined
                      : (value as DrivewayType);
                  onDrivewayChange(drivewayType);
                }}
              >
                <SelectTrigger
                  id="driveway-filter"
                  className="w-48 mt-1.5"
                  aria-label={t("drivewayLabel")}
                >
                  <SelectValue placeholder={t("drivewayLabel")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DRIVEWAY_ANY}>{t("drivewayAny")}</SelectItem>
                  <SelectItem value="PULL_THROUGH">
                    {t("drivewayPullThrough")}
                  </SelectItem>
                  <SelectItem value="BACK_IN">{t("drivewayBackIn")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}

          {showCampingSiteAttrs ? (
            <div>
              <Label
                htmlFor="rig-length-filter"
                className="text-sm font-medium text-muted-foreground"
              >
                {t("rigLengthLabel")}
              </Label>
              <RigLengthInput
                id="rig-length-filter"
                className="mt-1.5"
                inputClassName="w-28"
                value={rigDraft}
                disabled={geoBusy}
                autoComplete="off"
                onChange={onRigDraftChange}
                unit={rigUnit}
                onUnitChange={onRigUnitChange}
                groupLabel={t("rigLengthUnitGroupLabel")}
                placeholderFt={t("rigLengthPlaceholderFt")}
                placeholderM={t("rigLengthPlaceholderM")}
              />
            </div>
          ) : null}

          <div>
            <Label
              htmlFor="max-price-filter"
              className="text-sm font-medium text-muted-foreground"
            >
              {t("maxPriceLabel")}
            </Label>
            <div className="mt-1.5 flex items-center gap-2">
              <Input
                id="max-price-filter"
                type="number"
                min={1}
                max={GUEST_MAX_PRICE_CAP}
                step="any"
                inputMode="decimal"
                autoComplete="off"
                {...PASSWORD_MANAGER_IGNORE_PROPS}
                className="w-28"
                placeholder={t("maxPricePlaceholder")}
                value={maxPriceDraft}
                disabled={geoBusy}
                aria-describedby="max-price-hint"
                onChange={(e) => onMaxPriceDraftChange(e.target.value)}
              />
              <Select
                value={urlPriceCurrency ?? GUEST_PRICE_CURRENCY}
                disabled={geoBusy || discreteControlsDisabled}
                onValueChange={(value) => {
                  const priceCurrency =
                    parseGuestPriceCurrency(value) ?? GUEST_PRICE_CURRENCY;
                  onPriceCurrencyChange(priceCurrency);
                }}
              >
                <SelectTrigger
                  className="w-24"
                  aria-label={t("priceCurrencyLabel")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GUEST_PRICE_CURRENCIES.map((code) => (
                    <SelectItem key={code} value={code}>
                      {code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p
              id="max-price-hint"
              className={
                urlMaxPrice != null
                  ? "mt-1 text-xs text-muted-foreground"
                  : "sr-only"
              }
            >
              {urlMaxPrice != null
                ? t("priceCurrencyScopeNote", {
                    currency: urlPriceCurrency ?? GUEST_PRICE_CURRENCY,
                  })
                : t("maxPriceHint")}
            </p>
          </div>
        </div>
        <p id="site-filters-hint" className="text-xs text-muted-foreground">
          {t("siteFiltersHint")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="flex items-center gap-2">
          <Checkbox
            id="dump-station"
            checked={localFilters.dumpStation}
            disabled={discreteControlsDisabled}
            onCheckedChange={(checked) => {
              onDumpStationToggle(checked === true);
            }}
          />
          <Label htmlFor="dump-station" className="font-normal cursor-pointer">
            {t("filterDumpStation")}
          </Label>
        </div>
        <p className="text-xs text-muted-foreground w-full sm:w-auto">
          {t("dumpStationHint")}
        </p>
      </div>

      {amenityOptions.length > 0 ? (
        <div
          className="space-y-2"
          role="group"
          aria-labelledby="park-amenities-label"
          aria-describedby="park-amenities-hint"
        >
          <fieldset
            className="flex flex-wrap items-center gap-x-5 gap-y-2 border-0 p-0 m-0"
            disabled={discreteControlsDisabled}
          >
            <legend
              id="park-amenities-label"
              className="text-sm font-medium text-muted-foreground mr-1 float-left"
            >
              {t("amenitiesLabel")}
            </legend>
            {sortedAmenityOptions.map((opt) => {
              const key = amenityCodeCanonicalKey(opt.code);
              const id = `amenity-${key}`;
              return (
                <div key={key} className="flex items-center gap-2">
                  <Checkbox
                    id={id}
                    checked={selectedAmenityKeys.has(key)}
                    disabled={discreteControlsDisabled}
                    onCheckedChange={(checked) => {
                      onAmenityToggle(opt.code, checked === true);
                    }}
                  />
                  <Label htmlFor={id} className="font-normal cursor-pointer">
                    {translateCode(tAmenities, "codes", opt.code)}
                  </Label>
                </div>
              );
            })}
          </fieldset>
          <p id="park-amenities-hint" className="text-xs text-muted-foreground">
            {t("amenitiesHint")}
          </p>
        </div>
      ) : null}

      {geoError ? (
        <p className="text-sm text-destructive" role="status">
          {geoError}
        </p>
      ) : null}
    </div>
  );
}