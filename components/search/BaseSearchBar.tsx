"use client";

import GuestsPopover from "@/components/search/GuestsPopover";
import SearchSuggestInput from "@/components/search/SearchSuggestInput";
import SiteTypePopover from "@/components/search/SiteTypePopover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SearchSuggestion } from "@/lib/geocoding/types";
import type { SearchParty } from "@/lib/search-party";
import type { SearchSiteBucket } from "@/lib/search-site-buckets";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import { addUtcDays } from "@/lib/site-availability-blocks";
import { LocateFixed } from "lucide-react";
import { useTranslations } from "next-intl";

type Props = {
  search: string;
  nearMeActive: boolean;
  geoBusy: boolean;
  checkIn: string;
  checkOut: string;
  earliestCheckInUtc: string;
  siteBuckets: readonly SearchSiteBucket[];
  party: SearchParty;
  disabled?: boolean;
  dateHint: string;
  onSearchInputChange: (value: string) => void;
  onSelectPlace: (place: Extract<SearchSuggestion, { kind: "place" }>) => void;
  onSelectCampground: (
    campground: Extract<SearchSuggestion, { kind: "campground" }>,
  ) => void;
  onNearMe: () => void;
  onCheckInChange: (value: string) => void;
  onCheckOutChange: (value: string) => void;
  onSiteBucketToggle: (bucket: SearchSiteBucket, checked: boolean) => void;
  onPartyChange: (party: SearchParty) => void;
  onPartyClear: () => void;
  onSearch: () => void;
};

export default function BaseSearchBar({
  search,
  nearMeActive,
  geoBusy,
  checkIn,
  checkOut,
  earliestCheckInUtc,
  siteBuckets,
  party,
  disabled,
  dateHint,
  onSearchInputChange,
  onSelectPlace,
  onSelectCampground,
  onNearMe,
  onCheckInChange,
  onCheckOutChange,
  onSiteBucketToggle,
  onPartyChange,
  onPartyClear,
  onSearch,
}: Props) {
  const t = useTranslations("search.controls");
  const checkOutMin = addUtcDays(checkIn || earliestCheckInUtc, 1);

  return (
    <div className="space-y-1">
      <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-2 shadow-sm lg:flex-row lg:items-stretch lg:gap-0 lg:divide-x lg:divide-border">
        <div className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-medium text-muted-foreground">
              {t("whereLabel")}
            </p>
            <SearchSuggestInput
              value={search}
              onChange={onSearchInputChange}
              onSelectPlace={onSelectPlace}
              onSelectCampground={onSelectCampground}
              disabled={geoBusy}
              plain
              onSubmit={onSearch}
            />
          </div>
          <Button
            type="button"
            variant={nearMeActive ? "default" : "outline"}
            size="sm"
            className={
              nearMeActive
                ? "shrink-0 rounded-full border border-primary"
                : "shrink-0 rounded-full"
            }
            disabled={disabled || geoBusy}
            aria-pressed={nearMeActive}
            onClick={onNearMe}
          >
            <LocateFixed className="h-3.5 w-3.5" />
            {geoBusy ? t("nearMeLocating") : t("nearMe")}
          </Button>
        </div>

        <div className="grid w-full min-w-0 grid-cols-2 gap-2 px-1 lg:w-[19rem] lg:shrink-0 lg:px-2 xl:w-[23rem]">
          <label className="min-w-0 px-1 py-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("checkInShort")}
            </span>
            <Input
              type="date"
              aria-label={t("checkInShort")}
              className="mt-0.5 h-8 w-full min-w-0 border-0 px-0 shadow-none focus-visible:ring-0"
              value={checkIn}
              min={earliestCheckInUtc}
              disabled={disabled}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE_PROPS}
              onChange={(event) => onCheckInChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onSearch();
                }
              }}
            />
          </label>
          <label className="min-w-0 px-1 py-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              {t("checkOutShort")}
            </span>
            <Input
              type="date"
              aria-label={t("checkOutShort")}
              className="mt-0.5 h-8 w-full min-w-0 border-0 px-0 shadow-none focus-visible:ring-0"
              value={checkOut}
              min={checkOutMin}
              disabled={disabled}
              autoComplete="off"
              {...PASSWORD_MANAGER_IGNORE_PROPS}
              onChange={(event) => onCheckOutChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onSearch();
                }
              }}
            />
          </label>
        </div>

        <div className="min-w-0 lg:w-28 lg:shrink-0 xl:w-44">
          <SiteTypePopover
            selected={siteBuckets}
            disabled={disabled}
            onToggle={onSiteBucketToggle}
          />
        </div>

        <div className="min-w-0 lg:w-28 lg:shrink-0 xl:w-44">
          <GuestsPopover
            party={party}
            disabled={disabled}
            onChange={onPartyChange}
            onClear={onPartyClear}
          />
        </div>

        <div className="flex items-center px-2 py-1 lg:w-36 lg:shrink-0">
          <Button
            type="button"
            className="h-10 w-full rounded-full px-5"
            disabled={disabled || geoBusy}
            onClick={onSearch}
          >
            {t("searchAction")}
          </Button>
        </div>
      </div>
      {dateHint ? (
        <p className="px-1 text-xs text-muted-foreground">{dateHint}</p>
      ) : null}
    </div>
  );
}
