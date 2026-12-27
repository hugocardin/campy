"use client";

import { Star } from "lucide-react";
import Image from "next/image";
import { memo, useEffect, useRef, type RefObject } from "react";

import CampgroundSaveButton from "@/components/search/CampgroundSaveButton";
import { Badge } from "@/components/ui/badge";
import { Campground } from "@/entities/campground";
import { Link } from "@/i18n/navigation";
import { formatDistanceKm } from "@/lib/campground-search";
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
import { scrollChildIntoContainer } from "@/lib/search-hover-sync";
import {
  formatRigLengthForDisplay,
  type RigLengthUnit,
} from "@/lib/site-rig-length";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "next-intl";

interface Props {
  campground: Campground;
  /** Carry guest rig prefs into the detail URL (#34). */
  detailQuery?: CampgroundDetailQuery;
  /** Shared list ↔ map hover highlight (#24 §4). */
  highlighted?: boolean;
  /** Scroll into view when the map drives the highlight (lg+ only). */
  scrollIntoViewOnHighlight?: boolean;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  onHover?: (id: string | null) => void;
  onSelect?: (id: string) => void;
  bookmarkStateUnknown?: boolean;
  /** Eager-load the cover when it can be the LCP (first search card). */
  eager?: boolean;
}

const HOOKUP_LABEL_KEY = {
  full50: "cardHookupFull50",
  full30: "cardHookupFull30",
  full: "cardHookupFull",
  electric: "cardHookupElectric",
} as const;

function CampgroundCard({
  campground,
  detailQuery,
  highlighted = false,
  scrollIntoViewOnHighlight = false,
  scrollContainerRef,
  onHover,
  onSelect,
  bookmarkStateUnknown = false,
  eager = false,
}: Props) {
  const t = useTranslations("search.controls");
  const tAmenities = useTranslations("amenities.codes");
  const tUnits = useTranslations("common.units");
  const locale = useLocale();
  const { currency: displayCurrency, formatBrowse } = useDisplayCurrency();
  const distanceLabel = formatDistanceKm(campground.distanceMeters);
  const priceLabel = formatBrowse(
    campground.seasonalRate ?? campground.minPricePerNight,
    locale,
    campground.priceCurrency,
    { currencyDisplay: "narrowSymbol" },
  );
  const cardRef = useRef<HTMLDivElement>(null);
  const detailHref = routes.campgroundDetail(campground.id, detailQuery);
  const rigUnit: RigLengthUnit = detailQuery?.rigUnit === "m" ? "m" : "ft";
  const rigDisplay = formatRigLengthForDisplay(
    campground.maxRigLengthFt,
    rigUnit,
    locale,
  );
  const showRating = shouldShowReviewSummary(
    campground.averageRating,
    campground.reviewCount,
  );
  const roundedRating = roundAverageRating(campground.averageRating);

  useEffect(() => {
    if (!highlighted || !scrollIntoViewOnHighlight) return;
    const container = scrollContainerRef?.current;
    const card = cardRef.current;
    if (!container || !card) return;
    const timer = window.setTimeout(() => {
      scrollChildIntoContainer(container, card);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [highlighted, scrollIntoViewOnHighlight, scrollContainerRef]);

  return (
    <article
      ref={cardRef}
      data-campground-id={campground.id}
      data-highlighted={highlighted ? "true" : undefined}
      className={cn(
        "overflow-hidden flex flex-col h-full rounded-xl border border-border bg-card text-card-foreground shadow-sm transition-shadow",
        highlighted
          ? "shadow-md ring-2 ring-primary ring-offset-2 ring-offset-background"
          : "hover:shadow-md",
      )}
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        onHover?.(campground.id);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "touch") return;
        if (cardRef.current?.contains(document.activeElement)) return;
        onHover?.(null);
      }}
      onFocusCapture={() => onHover?.(campground.id)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onHover?.(null);
        }
      }}
      onClick={() => onSelect?.(campground.id)}
    >
      <div className="relative aspect-[16/10]">
        <Image
          src={resolveCampgroundCoverSrc(campground.coverPhoto)}
          alt={campground.name}
          fill
          className="object-cover"
          sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          loading={eager ? "eager" : undefined}
        />
        {campground.hookupBadge ? (
          <Badge className="absolute left-3 top-3 rounded-full bg-primary/95 text-primary-foreground shadow">
            {t(HOOKUP_LABEL_KEY[campground.hookupBadge])}
          </Badge>
        ) : null}
        <div className="absolute right-3 top-3">
          <CampgroundSaveButton
            campgroundId={campground.id}
            bookmarked={
              campground.bookmarked === undefined
                ? null
                : campground.bookmarked
            }
            stateUnknown={
              bookmarkStateUnknown || campground.bookmarked === undefined
            }
            returnTo={detailHref}
          />
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-semibold text-base leading-tight line-clamp-2">
            <Link
              href={detailHref}
              className="hover:underline"
              onClick={(event) => event.stopPropagation()}
            >
              {campground.name}
            </Link>
          </h3>
          {showRating && roundedRating != null ? (
            <p className="flex shrink-0 items-center gap-1 text-sm font-medium">
              <Star className="h-3.5 w-3.5 fill-current text-star" aria-hidden />
              <span>{formatAverageRating(locale, roundedRating)}</span>
            </p>
          ) : null}
        </div>

        <p className="text-sm text-muted-foreground">
          {formatListingCampgroundLocation(
            {
              city: campground.city,
              province: campground.province,
              country: campground.country,
            },
            locale,
          )}
        </p>
        {campground.description ? (
          <p className="text-sm text-muted-foreground line-clamp-2">
            {campground.description}
          </p>
        ) : null}
        {distanceLabel ? (
          <p className="text-sm text-muted-foreground">
            {t("distanceKm", { km: distanceLabel })}
          </p>
        ) : null}

        {rigDisplay || (campground.specAmenityCodes?.length ?? 0) > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {rigDisplay ? (
              <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                {t("cardRigUpTo", {
                  length: rigDisplay,
                  unit: tUnits(rigUnit),
                })}
              </span>
            ) : null}
            {(campground.specAmenityCodes ?? []).map((code) => (
              <span
                key={code}
                className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground"
              >
                {tAmenities.has(code) ? tAmenities(code) : code}
              </span>
            ))}
          </div>
        ) : null}

        <div className="mt-auto flex items-center justify-between gap-3 border-t border-border pt-3">
          {campground.seasonalRate != null && priceLabel ? (
            <div className="text-sm font-medium">
              <p>
                {t("seasonalFromPrice", {
                  price: priceLabel,
                  currency: displayCurrency,
                })}
              </p>
              {campground.seasonStart && campground.seasonEnd ? (
                <p className="text-xs font-normal text-muted-foreground">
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
          ) : priceLabel ? (
            <p className="text-sm font-medium">
              {t("fromPrice", {
                price: priceLabel,
                currency: displayCurrency,
              })}
            </p>
          ) : (
            <span />
          )}
          <Link
            href={detailHref}
            className="text-sm font-medium text-link hover:underline"
            onClick={(event) => event.stopPropagation()}
          >
            {t("viewCampgroundShort")}
          </Link>
        </div>
      </div>
    </article>
  );
}

export default memo(CampgroundCard);
