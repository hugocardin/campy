"use client";

import SearchPopover from "@/components/search/SearchPopover";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  SEARCH_SITE_BUCKETS,
  type SearchSiteBucket,
} from "@/lib/search-site-buckets";
import { useTranslations } from "next-intl";

type Props = {
  selected: readonly SearchSiteBucket[];
  disabled?: boolean;
  onToggle: (bucket: SearchSiteBucket, checked: boolean) => void;
};

const LABEL_KEY: Record<
  SearchSiteBucket,
  "siteBucketRv" | "siteBucketTent" | "siteBucketCabin"
> = {
  rv: "siteBucketRv",
  tent: "siteBucketTent",
  cabin: "siteBucketCabin",
};

export default function SiteTypePopover({
  selected,
  disabled,
  onToggle,
}: Props) {
  const t = useTranslations("search.controls");
  const selectedSet = new Set(selected);
  const summary =
    selected.length === 0
      ? t("siteTypeAny")
      : selected.map((bucket) => t(LABEL_KEY[bucket])).join(", ");

  return (
    <SearchPopover
      label={t("siteTypesLabel")}
      value={summary}
      disabled={disabled}
    >
      <div className="space-y-2">
        {SEARCH_SITE_BUCKETS.map((bucket) => {
          const id = `base-site-${bucket}`;
          return (
            <div key={bucket} className="flex items-center gap-2">
              <Checkbox
                id={id}
                checked={selectedSet.has(bucket)}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  onToggle(bucket, checked === true)
                }
              />
              <Label htmlFor={id} className="cursor-pointer font-normal">
                {t(LABEL_KEY[bucket])}
              </Label>
            </div>
          );
        })}
      </div>
    </SearchPopover>
  );
}
