"use client";

import Image from "next/image";
import { Campground } from "@/entities/campground";
import { Link } from "@/i18n/navigation";
import { useDisplayCurrency } from "@/components/currency/DisplayCurrencyProvider";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  formatAverageRating,
  roundAverageRating,
  shouldShowReviewSummary,
} from "@/lib/campground-reviews";
import { formatListingCampgroundLocation } from "@/lib/format-campground-location";
import { resolveCampgroundCoverSrc } from "@/lib/park-media";
import { routes, type CampgroundDetailQuery } from "@/lib/routes";
import { useLocale, useTranslations } from "next-intl";

type Props = {
  campground: Campground;
  detailQuery?: CampgroundDetailQuery;
  /** Detail page already shows this park; hide the search-card jump link. */
  showViewLink?: boolean;
};

export default function CampgroundMapPreview({
  campground,
  detailQuery,
  showViewLink = true,
}: Props) {
  const t = useTranslations("search.controls");
  const locale = useLocale();
  const { currency: displayCurrency, formatBrowse } = useDisplayCurrency();
  const priceLabel = formatBrowse(
    campground.seasonalRate ?? campground.minPricePerNight,
    locale,
    campground.priceCurrency,
    { currencyDisplay: "narrowSymbol" },
  );
  const showRating = shouldShowReviewSummary(
    campground.averageRating,
    campground.reviewCount,
  );
  const roundedRating = roundAverageRating(campground.averageRating);
  const detailHref = routes.campgroundDetail(campground.id, detailQuery);

  return (
    <div className="pointer-events-auto flex gap-3 rounded-xl border border-border bg-card/95 p-2 shadow-lg backdrop-blur">
      <div className="relative h-16 w-20 shrink-0 overflow-hidden rounded-lg">
        <Image
          src={resolveCampgroundCoverSrc(campground.coverPhoto)}
          alt=""
          fill
          className="object-cover"
          sizes="80px"
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{campground.name}</p>
        <p className="truncate text-xs text-muted-foreground">
          {formatListingCampgroundLocation(
            {
              city: campground.city,
              province: campground.province,
              country: campground.country,
            },
            locale,
          )}
          {showRating && roundedRating != null
            ? ` · ${formatAverageRating(locale, roundedRating)}`
            : ""}
        </p>
        {priceLabel ? (
          <p className="mt-1 text-xs font-medium">
            {campground.seasonalRate != null
              ? t("seasonalFromPrice", {
                  price: priceLabel,
                  currency: displayCurrency,
                })
              : t("fromPrice", {
                  price: priceLabel,
                  currency: displayCurrency,
                })}
          </p>
        ) : null}
        {campground.seasonalRate != null &&
        campground.seasonStart &&
        campground.seasonEnd ? (
          <p className="text-xs text-muted-foreground">
            {t("seasonDates", {
              start: formatCanadianDateTime(
                locale,
                new Date(`${campground.seasonStart}T00:00:00Z`),
                { dateStyle: "medium", timeZone: "UTC" },
              ),
              end: formatCanadianDateTime(
                locale,
                new Date(`${campground.seasonEnd}T00:00:00Z`),
                { dateStyle: "medium", timeZone: "UTC" },
              ),
            })}
          </p>
        ) : null}
      </div>
      {showViewLink ? (
        <Link
          href={detailHref}
          className="self-center text-xs font-medium text-link hover:underline"
        >
          {t("viewCampgroundShort")}
        </Link>
      ) : null}
    </div>
  );
}
