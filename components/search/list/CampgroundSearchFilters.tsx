"use client";

import AdvancedFiltersDrawer, {
  type AdvancedFiltersDraft,
} from "@/components/search/AdvancedFiltersDrawer";
import QuickFilterStrip from "@/components/search/QuickFilterStrip";
import type {
  CampgroundRadiusKm,
  CampgroundSiteFilters,
  CampgroundSort,
} from "@/lib/campground-search";
import type { GuestSiteTypeOption } from "@/lib/guest-site-types";
import type { PopularSearchAmenityKey } from "@/lib/search-advanced-filters";
import type { FullHookupPreset } from "@/lib/search-hookup-preset";
import type { SearchViewMode } from "@/lib/search-view-mode";
import { useRef } from "react";

export type GuestAmenityOption = {
  code: string;
};

export type CampgroundSearchFiltersProps = {
  resultCount: number;
  resultsTruncated: boolean;
  provinces: string[];
  amenityOptions: GuestAmenityOption[];
  siteTypeOptions: GuestSiteTypeOption[];
  sortParam: CampgroundSort;
  provinceParam: string;
  geo: { lat: number; lng: number; radiusKm: CampgroundRadiusKm } | undefined;
  localFilters: CampgroundSiteFilters;
  advancedCount: number;
  drawerOpen: boolean;
  drawerDraft: AdvancedFiltersDraft;
  drawerDraftDirty: boolean;
  geoBusy: boolean;
  isListPending: boolean;
  geoError: string | null;
  onSortChange: (sort: CampgroundSort) => void;
  onRadiusChange: (radiusKm: CampgroundRadiusKm) => void;
  onFullHookupPreset: (preset: FullHookupPreset) => void;
  onPopularAmenityToggle: (
    code: PopularSearchAmenityKey,
    checked: boolean,
  ) => void;
  onOpenFilters: () => void;
  onCloseFilters: () => void;
  onDrawerDraftChange: (draft: AdvancedFiltersDraft) => void;
  onDrawerClearAll: () => void;
  onDrawerShowResults: () => void;
  viewMode: SearchViewMode;
  onViewModeChange: (mode: SearchViewMode) => void;
};

/** Slice 3 search chrome: quick strip, Sort, and the Advanced Filters drawer. */
export default function CampgroundSearchFilters({
  resultCount,
  resultsTruncated,
  provinces,
  amenityOptions,
  siteTypeOptions,
  sortParam,
  geo,
  localFilters,
  advancedCount,
  drawerOpen,
  drawerDraft,
  drawerDraftDirty,
  geoBusy,
  isListPending,
  geoError,
  onSortChange,
  onRadiusChange,
  onFullHookupPreset,
  onPopularAmenityToggle,
  onOpenFilters,
  onCloseFilters,
  onDrawerDraftChange,
  onDrawerClearAll,
  onDrawerShowResults,
  viewMode,
  onViewModeChange,
}: CampgroundSearchFiltersProps) {
  const disabled = geoBusy || isListPending;
  const filtersButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <div
      className={disabled ? "space-y-4 opacity-80" : "space-y-4"}
      suppressHydrationWarning
    >
      <QuickFilterStrip
        resultCount={resultCount}
        resultsTruncated={resultsTruncated}
        sortParam={sortParam}
        geo={geo}
        fullHookup={localFilters.fullHookup}
        amps={localFilters.amps}
        amenityCodes={localFilters.amenityCodes}
        advancedCount={advancedCount}
        disabled={disabled}
        geoError={geoError}
        filtersButtonRef={filtersButtonRef}
        onFullHookupPreset={onFullHookupPreset}
        onPopularAmenityToggle={onPopularAmenityToggle}
        onOpenFilters={onOpenFilters}
        onSortChange={onSortChange}
        onRadiusChange={onRadiusChange}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
      />
      <AdvancedFiltersDrawer
        open={drawerOpen}
        resultCount={resultCount}
        draftDirty={drawerDraftDirty}
        provinces={provinces}
        amenityOptions={amenityOptions}
        siteTypeOptions={siteTypeOptions}
        draft={drawerDraft}
        disabled={disabled}
        restoreFocusRef={filtersButtonRef}
        onDraftChange={onDrawerDraftChange}
        onClose={onCloseFilters}
        onClearAll={onDrawerClearAll}
        onShowResults={onDrawerShowResults}
      />
    </div>
  );
}
