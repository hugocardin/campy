"use client";

import FilterSwitch from "@/components/search/FilterSwitch";
import RigLengthInput from "@/components/rig-length/RigLengthInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CampgroundSiteFilters } from "@/lib/campground-search";
import { GUEST_MAX_PRICE_CAP } from "@/lib/campground-price";
import { useDisplayCurrency } from "@/components/currency/DisplayCurrencyProvider";
import {
  COUNTRY_CODES,
  countryForRegionCode,
  countryName,
  countryNameLocaleFromUi,
  listCountryOptions,
  parseCountryCode,
  regionDisplayName,
} from "@/lib/countries";
import { isListingRegionCode } from "@/lib/listing-regions";
import type { DrivewayType } from "@/lib/driveway-type";
import {
  ELECTRICITY_AMP_NONE,
  type ElectricityAmpFilterOption,
} from "@/lib/electricity-amps";
import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";
import {
  campingSiteAttrsAllowed,
  lodgingCodesFromOptions,
  type GuestSiteTypeOption,
} from "@/lib/guest-site-types";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import { parkAmenityOptionsForUi } from "@/lib/search-advanced-filters";
import {
  FULL_HOOKUP_PRESETS,
  customHookupsVisible,
  fullHookupPresetFromFilters,
  toggleCustomAmpFilter,
  toggleFullHookupPreset,
  type FullHookupPreset,
} from "@/lib/search-hookup-preset";
import {
  SEARCH_SITE_BUCKETS,
  expandSearchSiteBuckets,
  siteBucketsForStayKind,
  type SearchSiteBucket,
} from "@/lib/search-site-buckets";
import {
  convertRigDraftOnUnitChange,
  type RigLengthUnit,
} from "@/lib/site-rig-length";
import type { StayKind } from "@/lib/stay-kind";
import type { StayType } from "@/lib/stay-type";
import { translateCode } from "@/lib/translate-code";
import { X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";

const ALL_PROVINCES = "__all__";
const ALL_COUNTRIES = "__all_countries__";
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

const SITE_LABEL_KEY: Record<
  SearchSiteBucket,
  "siteBucketRv" | "siteBucketTent" | "siteBucketCabin"
> = {
  rv: "siteBucketRv",
  tent: "siteBucketTent",
  cabin: "siteBucketCabin",
};

export type AdvancedFiltersDraft = {
  province: string;
  country: string;
  stayKind?: StayKind;
  stayType?: StayType;
  siteBuckets: SearchSiteBucket[];
  amps: ElectricityAmpFilterOption[];
  water: boolean;
  sewer: boolean;
  fullHookup: boolean;
  dumpStation: boolean;
  drivewayType?: DrivewayType;
  rigDraft: string;
  rigUnit: RigLengthUnit;
  maxPriceDraft: string;
  amenityCodes: string[];
};

type AmenityOption = { code: string };

type Props = {
  open: boolean;
  resultCount: number;
  draftDirty: boolean;
  provinces: string[];
  amenityOptions: AmenityOption[];
  siteTypeOptions: GuestSiteTypeOption[];
  draft: AdvancedFiltersDraft;
  disabled?: boolean;
  restoreFocusRef: { current: HTMLButtonElement | null };
  onDraftChange: (draft: AdvancedFiltersDraft) => void;
  onClose: () => void;
  onClearAll: () => void;
  onShowResults: () => void;
};

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableIn(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (el) => el.tabIndex !== -1 && !el.hasAttribute("disabled"),
  );
}

function nestedOverlayOpen(): boolean {
  return Boolean(
    document.querySelector(
      "[data-radix-popper-content-wrapper] [data-state='open'], [data-radix-select-content][data-state='open']",
    ),
  );
}

export default function AdvancedFiltersDrawer({
  open,
  resultCount,
  draftDirty,
  provinces,
  amenityOptions,
  siteTypeOptions,
  draft,
  disabled,
  restoreFocusRef,
  onDraftChange,
  onClose,
  onClearAll,
  onShowResults,
}: Props) {
  const t = useTranslations("search.controls");
  const tAmenities = useTranslations("amenities");
  const locale = useLocale();
  const { currency: displayCurrency } = useDisplayCurrency();
  const nameLocale = countryNameLocaleFromUi(locale);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const lodgingCodes = useMemo(
    () => lodgingCodesFromOptions(siteTypeOptions),
    [siteTypeOptions],
  );

  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const restoreTarget = restoreFocusRef.current;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (event.defaultPrevented || nestedOverlayOpen()) return;
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      if (nestedOverlayOpen()) return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const items = focusableIn(dialog);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
        return;
      }
      if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      restoreTarget?.focus();
    };
  }, [open, restoreFocusRef]);

  if (!open) return null;

  const selectedCountry = parseCountryCode(draft.country);
  const provinceKeys =
    draft.province &&
    isListingRegionCode(draft.province) &&
    !provinces.includes(draft.province)
      ? [...provinces, draft.province]
      : provinces;
  const countryOptions = listCountryOptions(nameLocale);
  const regionGroups = COUNTRY_CODES.filter(
    (code) => !selectedCountry || code === selectedCountry,
  )
    .map((code) => ({
      code,
      label: countryName(code, nameLocale) ?? code,
      options: provinceKeys
        .filter((key) => countryForRegionCode(key) === code)
        .map((key) => ({
          key,
          label: regionDisplayName(code, key, nameLocale) ?? key,
        }))
        .sort((a, b) =>
          a.label.localeCompare(b.label, locale, { sensitivity: "base" }),
        ),
    }))
    .filter((group) => group.options.length > 0);
  const ungroupedRegions = provinceKeys
    .filter((key) => !countryForRegionCode(key))
    .map((key) => ({ key, label: key }));
  const showCampingSiteAttrs = campingSiteAttrsAllowed(
    draft.stayKind,
    expandSearchSiteBuckets(draft.siteBuckets),
    lodgingCodes,
  );
  const visibleBuckets = siteBucketsForStayKind(
    SEARCH_SITE_BUCKETS,
    draft.stayKind,
  );
  const selectedBuckets = new Set(draft.siteBuckets);
  const selectedAmps = new Set(draft.amps);
  const selectedAmenityKeys = new Set(
    draft.amenityCodes.map((code) => amenityCodeCanonicalKey(code)),
  );
  const uiAmenities = parkAmenityOptionsForUi(amenityOptions).sort((a, b) => {
    const la = translateCode(tAmenities, "codes", a.code);
    const lb = translateCode(tAmenities, "codes", b.code);
    return la.localeCompare(lb, locale, { sensitivity: "base" });
  });
  const activePreset = fullHookupPresetFromFilters(draft);
  const showCustomHookups = customHookupsVisible(draft);

  function patch(partial: Partial<AdvancedFiltersDraft>) {
    onDraftChange({ ...draft, ...partial });
  }

  function onPresetClick(preset: FullHookupPreset) {
    const next = toggleFullHookupPreset(draft, preset);
    patch({
      amps: next.amps,
      water: next.water,
      sewer: next.sewer,
      fullHookup: next.fullHookup,
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        tabIndex={-1}
        className="absolute inset-0 bg-black/40"
        aria-label={t("filtersDrawerClose")}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative flex h-full w-full max-w-md flex-col bg-card text-card-foreground shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 id={titleId} className="text-base font-semibold">
            {t("filtersDrawerTitle")}
          </h2>
          <Button
            ref={closeRef}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("filtersDrawerClose")}
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-4 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="drawer-country">{t("countryLabel")}</Label>
              <Select
                value={selectedCountry ?? ALL_COUNTRIES}
                disabled={disabled}
                onValueChange={(value) => {
                  const country = value === ALL_COUNTRIES ? "" : value;
                  const regionCountry = countryForRegionCode(draft.province);
                  patch({
                    country,
                    province:
                      country && regionCountry && regionCountry !== country
                        ? ""
                        : draft.province,
                  });
                }}
              >
                <SelectTrigger id="drawer-country" className="mt-1.5">
                  <SelectValue placeholder={t("countryLabel")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_COUNTRIES}>{t("countryAll")}</SelectItem>
                  {countryOptions.map((option) => (
                    <SelectItem key={option.code} value={option.code}>
                      {option.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="drawer-province">{t("provinceLabel")}</Label>
              <Select
                value={draft.province || ALL_PROVINCES}
                disabled={disabled}
                onValueChange={(value) => {
                  if (value === ALL_PROVINCES) {
                    patch({ province: "" });
                    return;
                  }
                  const regionCountry = countryForRegionCode(value);
                  patch({
                    province: value,
                    country: regionCountry ?? draft.country,
                  });
                }}
              >
                <SelectTrigger id="drawer-province" className="mt-1.5">
                  <SelectValue placeholder={t("provinceLabel")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_PROVINCES}>
                    {t("provinceAll")}
                  </SelectItem>
                  {regionGroups.map((group) => (
                    <SelectGroup key={group.code}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.options.map(({ key, label }) => (
                        <SelectItem key={key} value={key}>
                          {selectedCountry
                            ? label
                            : `${label} (${group.label})`}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                  {ungroupedRegions.map(({ key, label }) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="drawer-stay">{t("stayKindLabel")}</Label>
              <Select
                value={draft.stayKind ?? STAY_ANY}
                disabled={disabled}
                onValueChange={(value) => {
                  const stayKind: StayKind | undefined =
                    value === STAY_ANY ? undefined : (value as StayKind);
                  patch({
                    stayKind,
                    siteBuckets: siteBucketsForStayKind(
                      draft.siteBuckets,
                      stayKind,
                    ),
                  });
                }}
              >
                <SelectTrigger id="drawer-stay" className="mt-1.5">
                  <SelectValue placeholder={t("stayKindLabel")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={STAY_ANY}>{t("stayKindAny")}</SelectItem>
                  <SelectItem value="camping">{t("stayKindCamping")}</SelectItem>
                  <SelectItem value="lodging">{t("stayKindLodging")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="drawer-stay-type">{t("stayTypeLabel")}</Label>
              <Select
                value={draft.stayType === "seasonal" ? "seasonal" : "nightly"}
                disabled={disabled}
                onValueChange={(value) => {
                  patch({
                    stayType: value === "seasonal" ? "seasonal" : undefined,
                  });
                }}
              >
                <SelectTrigger id="drawer-stay-type" className="mt-1.5">
                  <SelectValue placeholder={t("stayTypeLabel")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="nightly">{t("stayTypeNightly")}</SelectItem>
                  <SelectItem value="seasonal">{t("stayTypeSeasonal")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <fieldset className="m-0 border-0 p-0 pb-1" disabled={disabled}>
            <legend className="text-sm font-medium">{t("siteTypesLabel")}</legend>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("siteTypeDrawerHint")}
            </p>
            <div className="mt-2 space-y-2">
              {visibleBuckets.map((bucket) => {
                const id = `drawer-site-${bucket}`;
                return (
                  <div key={bucket} className="flex items-center gap-2">
                    <Checkbox
                      id={id}
                      checked={selectedBuckets.has(bucket)}
                      disabled={disabled}
                      onCheckedChange={(checked) => {
                        const next = siteBucketsForStayKind(
                          checked === true
                            ? [...draft.siteBuckets, bucket]
                            : draft.siteBuckets.filter((item) => item !== bucket),
                          draft.stayKind,
                        );
                        patch({ siteBuckets: next });
                      }}
                    />
                    <Label htmlFor={id} className="cursor-pointer font-normal">
                      {t(SITE_LABEL_KEY[bucket])}
                    </Label>
                  </div>
                );
              })}
            </div>
          </fieldset>

          <div className="space-y-3 pt-2">
            <p className="text-sm font-medium">{t("fullHookupGroup")}</p>
            <div className="grid grid-cols-2 gap-2">
              {FULL_HOOKUP_PRESETS.map((preset) => {
                const active = activePreset === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    onClick={() => onPresetClick(preset)}
                    className={`rounded-xl border px-3 py-3 text-left text-sm ${
                      active
                        ? "border-primary bg-primary-soft text-foreground"
                        : "border-border bg-card"
                    }`}
                  >
                    <span className="block font-medium">
                      {preset === 30
                        ? t("fullHookupPreset30")
                        : t("fullHookupPreset50")}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {preset === 30
                        ? t("fullHookupPreset30Hint")
                        : t("fullHookupPreset50Hint")}
                    </span>
                  </button>
                );
              })}
            </div>
            {draft.fullHookup && activePreset == null ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-muted-foreground">
                  {t("fullHookupHint")}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() =>
                    patch({
                      fullHookup: false,
                      amps: [],
                      water: false,
                      sewer: false,
                    })
                  }
                >
                  {t("fullHookupClearLegacy")}
                </Button>
              </div>
            ) : null}
            {showCustomHookups ? (
              <div className="space-y-3 rounded-xl border border-border p-3">
                <fieldset className="m-0 border-0 p-0" disabled={disabled}>
                  <legend className="text-sm font-medium">
                    {t("electricityAmpsLabel")}
                  </legend>
                  <div className="mt-2 flex flex-wrap gap-3">
                    {AMP_FILTERS.map(({ value, labelKey }) => {
                      const id = `drawer-amp-${value}`;
                      return (
                        <div key={String(value)} className="flex items-center gap-2">
                          <Checkbox
                            id={id}
                            checked={selectedAmps.has(value)}
                            disabled={disabled}
                            onCheckedChange={(checked) => {
                              patch({
                                amps: toggleCustomAmpFilter(
                                  draft.amps,
                                  value,
                                  checked === true,
                                ),
                                fullHookup: false,
                              });
                            }}
                          />
                          <Label htmlFor={id} className="cursor-pointer font-normal">
                            {t(labelKey)}
                          </Label>
                        </div>
                      );
                    })}
                  </div>
                </fieldset>
                <FilterSwitch
                  id="drawer-water"
                  label={t("filterWater")}
                  checked={draft.water}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    patch({ water: checked, fullHookup: false })
                  }
                />
                <FilterSwitch
                  id="drawer-sewer"
                  label={t("filterSewer")}
                  checked={draft.sewer}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    patch({ sewer: checked, fullHookup: false })
                  }
                />
              </div>
            ) : null}
          </div>

          {showCampingSiteAttrs ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="drawer-rig">{t("rigLengthLabel")}</Label>
                <RigLengthInput
                  id="drawer-rig"
                  className="mt-1.5"
                  inputClassName="w-28"
                  value={draft.rigDraft}
                  disabled={disabled}
                  autoComplete="off"
                  onChange={(value) => patch({ rigDraft: value })}
                  unit={draft.rigUnit}
                  onUnitChange={(unit) =>
                    patch({
                      rigUnit: unit,
                      rigDraft: convertRigDraftOnUnitChange(
                        draft.rigDraft,
                        draft.rigUnit,
                        unit,
                        locale,
                      ),
                    })
                  }
                  groupLabel={t("rigLengthUnitGroupLabel")}
                  placeholderFt={t("rigLengthPlaceholderFt")}
                  placeholderM={t("rigLengthPlaceholderM")}
                />
              </div>
              <div>
                <Label htmlFor="drawer-driveway">{t("drivewayLabel")}</Label>
                <Select
                  value={draft.drivewayType ?? DRIVEWAY_ANY}
                  disabled={disabled}
                  onValueChange={(value) => {
                    const drivewayType: DrivewayType | undefined =
                      value === DRIVEWAY_ANY
                        ? undefined
                        : (value as DrivewayType);
                    patch({ drivewayType });
                  }}
                >
                  <SelectTrigger id="drawer-driveway" className="mt-1.5">
                    <SelectValue placeholder={t("drivewayLabel")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DRIVEWAY_ANY}>
                      {t("drivewayAny")}
                    </SelectItem>
                    <SelectItem value="PULL_THROUGH">
                      {t("drivewayPullThrough")}
                    </SelectItem>
                    <SelectItem value="BACK_IN">{t("drivewayBackIn")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : null}

          <div>
            <Label htmlFor="drawer-max-price">{t("maxPriceLabel")}</Label>
            <div className="mt-1.5 flex items-center gap-2">
              <Input
                id="drawer-max-price"
                type="number"
                min={1}
                max={GUEST_MAX_PRICE_CAP}
                step="any"
                inputMode="decimal"
                autoComplete="off"
                {...PASSWORD_MANAGER_IGNORE_PROPS}
                className="w-28"
                placeholder={t("maxPricePlaceholder")}
                value={draft.maxPriceDraft}
                disabled={disabled}
                onChange={(event) =>
                  patch({ maxPriceDraft: event.target.value })
                }
              />
              <span className="text-sm font-medium text-muted-foreground">
                {displayCurrency}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("maxPriceCadHint", { currency: displayCurrency })}
            </p>
          </div>

          <div className="space-y-3">
            <FilterSwitch
              id="drawer-dump"
              label={t("filterDumpStation")}
              checked={draft.dumpStation}
              disabled={disabled}
              onCheckedChange={(checked) => patch({ dumpStation: checked })}
            />
            <p className="text-xs text-muted-foreground">{t("dumpStationHint")}</p>
          </div>

          {uiAmenities.length > 0 ? (
            <fieldset className="m-0 border-0 p-0" disabled={disabled}>
              <legend className="text-sm font-medium">
                {t("amenitiesLabel")}
              </legend>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("amenitiesHint")}
              </p>
              <div className="mt-2 space-y-2">
                {uiAmenities.map((opt) => {
                  const key = amenityCodeCanonicalKey(opt.code);
                  const id = `drawer-amenity-${key}`;
                  return (
                    <div key={key} className="flex items-center gap-2">
                      <Checkbox
                        id={id}
                        checked={selectedAmenityKeys.has(key)}
                        disabled={disabled}
                        onCheckedChange={(checked) => {
                          const next = new Set(selectedAmenityKeys);
                          if (checked === true) next.add(key);
                          else next.delete(key);
                          patch({ amenityCodes: [...next] });
                        }}
                      />
                      <Label htmlFor={id} className="cursor-pointer font-normal">
                        {translateCode(tAmenities, "codes", opt.code)}
                      </Label>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={onClearAll}
          >
            {t("filtersClearAll")}
          </Button>
          <Button type="button" disabled={disabled} onClick={onShowResults}>
            {draftDirty
              ? t("filtersShowResultsDirty")
              : t("filtersShowResults", { count: resultCount })}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function draftFromApplied(options: {
  province: string;
  country: string;
  filters: CampgroundSiteFilters;
  siteBuckets: SearchSiteBucket[];
  rigDraft: string;
  rigUnit: RigLengthUnit;
  maxPriceDraft: string;
}): AdvancedFiltersDraft {
  return {
    province: options.province,
    country: options.country,
    stayKind: options.filters.stayKind,
    stayType: options.filters.stayType,
    siteBuckets: [...options.siteBuckets],
    amps: [...options.filters.amps],
    water: options.filters.water,
    sewer: options.filters.sewer,
    fullHookup: options.filters.fullHookup,
    dumpStation: options.filters.dumpStation,
    drivewayType: options.filters.drivewayType,
    rigDraft: options.rigDraft,
    rigUnit: options.rigUnit,
    maxPriceDraft: options.maxPriceDraft,
    amenityCodes: parkAmenityOptionsForUi(
      options.filters.amenityCodes.map((code) => ({ code })),
    ).map((row) => row.code),
  };
}
