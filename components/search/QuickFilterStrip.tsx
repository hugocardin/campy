"use client";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CAMPGROUND_RADIUS_KM_PRESETS,
  DEFAULT_CAMPGROUND_RADIUS_KM,
  parseCampgroundSort,
  type CampgroundRadiusKm,
  type CampgroundSort,
} from "@/lib/campground-search";
import { amenityCodeCanonicalKey } from "@/lib/guest-amenity-codes";
import {
  POPULAR_SEARCH_AMENITY_KEYS,
  type PopularSearchAmenityKey,
} from "@/lib/search-advanced-filters";
import type { ElectricityAmpFilterOption } from "@/lib/electricity-amps";
import {
  FULL_HOOKUP_PRESETS,
  fullHookupPresetFromFilters,
  type FullHookupPreset,
} from "@/lib/search-hookup-preset";
import { SEARCH_VIEW_MODES, type SearchViewMode } from "@/lib/search-view-mode";
import { cn } from "@/lib/utils";
import { SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Ref } from "react";

const POPULAR_LABEL_KEY: Record<
  PopularSearchAmenityKey,
  "popularPlayground" | "popularFirePit" | "popularWifi"
> = {
  PLAYGROUND: "popularPlayground",
  FIRE_PIT: "popularFirePit",
  WIFI: "popularWifi",
};

type Props = {
  resultCount: number;
  resultsTruncated: boolean;
  sortParam: CampgroundSort;
  geo: { radiusKm: CampgroundRadiusKm } | undefined;
  fullHookup: boolean;
  amps: readonly ElectricityAmpFilterOption[];
  amenityCodes: readonly string[];
  advancedCount: number;
  disabled?: boolean;
  geoError: string | null;
  filtersButtonRef?: Ref<HTMLButtonElement>;
  onFullHookupPreset: (preset: FullHookupPreset) => void;
  onPopularAmenityToggle: (code: PopularSearchAmenityKey, checked: boolean) => void;
  onOpenFilters: () => void;
  onSortChange: (sort: CampgroundSort) => void;
  onRadiusChange: (radiusKm: CampgroundRadiusKm) => void;
  viewMode: SearchViewMode;
  onViewModeChange: (mode: SearchViewMode) => void;
};

export default function QuickFilterStrip({
  resultCount,
  resultsTruncated,
  sortParam,
  geo,
  fullHookup,
  amps,
  amenityCodes,
  advancedCount,
  disabled,
  geoError,
  filtersButtonRef,
  onFullHookupPreset,
  onPopularAmenityToggle,
  onOpenFilters,
  onSortChange,
  onRadiusChange,
  viewMode,
  onViewModeChange,
}: Props) {
  const t = useTranslations("search.controls");
  const activePreset = fullHookupPresetFromFilters({
    amps: [...amps],
    fullHookup,
  });
  const selectedAmenities = new Set(
    amenityCodes.map((code) => amenityCodeCanonicalKey(code)),
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <fieldset
            className="m-0 min-w-0 border-0 p-0"
            disabled={disabled}
          >
            <legend className="mb-1.5 text-[11px] font-medium text-muted-foreground">
              {t("fullHookupGroup")}
            </legend>
            <div className="flex flex-wrap gap-2">
              {FULL_HOOKUP_PRESETS.map((preset) => {
                const active = activePreset === preset;
                return (
                  <Button
                    key={preset}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    className={
                      active
                        ? "rounded-full border border-primary"
                        : "rounded-full"
                    }
                    onClick={() => onFullHookupPreset(preset)}
                  >
                    {preset === 30 ? t("filterAmp30") : t("filterAmp50")}
                  </Button>
                );
              })}
            </div>
          </fieldset>

          <fieldset
            className="m-0 min-w-0 border-0 p-0"
            disabled={disabled}
          >
            <legend className="mb-1.5 text-[11px] font-medium text-muted-foreground">
              {t("popularGroup")}
            </legend>
            <div className="flex flex-wrap gap-2">
              {POPULAR_SEARCH_AMENITY_KEYS.map((code) => {
                const active = selectedAmenities.has(code);
                return (
                  <Button
                    key={code}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    className={
                      active
                        ? "rounded-full border border-primary"
                        : "rounded-full"
                    }
                    onClick={() => onPopularAmenityToggle(code, !active)}
                  >
                    {t(POPULAR_LABEL_KEY[code])}
                  </Button>
                );
              })}
            </div>
          </fieldset>
        </div>

        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          {geo ? (
            <Select
              value={String(geo.radiusKm)}
              disabled={disabled}
              onValueChange={(value) => {
                const nextRadius = (
                  CAMPGROUND_RADIUS_KM_PRESETS as readonly number[]
                ).includes(Number(value))
                  ? (Number(value) as CampgroundRadiusKm)
                  : DEFAULT_CAMPGROUND_RADIUS_KM;
                onRadiusChange(nextRadius);
              }}
            >
              <SelectTrigger className="w-36" aria-label={t("radiusLabel")}>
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

          <Button
            ref={filtersButtonRef}
            type="button"
            variant="outline"
            className={
              advancedCount > 0
                ? "rounded-full border-primary bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary"
                : "rounded-full"
            }
            disabled={disabled}
            onClick={onOpenFilters}
          >
            <SlidersHorizontal className="h-4 w-4" />
            {t("filtersDrawerTrigger")}
            {advancedCount > 0 ? (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground">
                {advancedCount}
              </span>
            ) : null}
          </Button>

          <Select
            value={sortParam}
            disabled={disabled}
            onValueChange={(value) => {
              onSortChange(
                parseCampgroundSort(value, { geoActive: Boolean(geo) }),
              );
            }}
          >
            <SelectTrigger className="w-44" aria-label={t("sortLabel")}>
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

          <div
            className="inline-flex rounded-full border border-border p-0.5"
            role="group"
            aria-label={t("viewModeLabel")}
          >
            {SEARCH_VIEW_MODES.map((mode) => {
              const active = viewMode === mode;
              const label =
                mode === "split"
                  ? t("viewModeSplit")
                  : mode === "list"
                    ? t("viewModeList")
                    : t("viewModeMap");
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  className={cn(
                    "rounded-full px-3 py-1.5 text-sm font-medium",
                    active
                      ? "border border-primary bg-primary text-primary-foreground"
                      : "border border-transparent text-muted-foreground hover:bg-secondary hover:text-secondary-foreground",
                  )}
                  onClick={() => onViewModeChange(mode)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="text-sm text-muted-foreground">
        <p>{t("resultCount", { count: resultCount })}</p>
        {resultsTruncated ? (
          <p className="text-xs">{t("resultsTruncated")}</p>
        ) : null}
      </div>

      {geoError ? (
        <p className="text-sm text-destructive" role="status">
          {geoError}
        </p>
      ) : null}
    </div>
  );
}
