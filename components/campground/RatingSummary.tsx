"use client";

import { Star } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import {
  formatAverageRating,
  roundAverageRating,
  shouldShowReviewSummary,
} from "@/lib/campground-reviews";
import { cn } from "@/lib/utils";

type Props = {
  averageRating: number | null | undefined;
  reviewCount: number;
  /**
   * Detail page: show “No reviews yet” when empty.
   * Search cards: omit the line (`false`).
   */
  showNone?: boolean;
  size?: "sm" | "md";
  className?: string;
};

/**
 * Shared average + review-count line for search cards and park detail.
 * Messages live under `common.ratingSummary`.
 */
export default function RatingSummary({
  averageRating,
  reviewCount,
  showNone = false,
  size = "sm",
  className,
}: Props) {
  const t = useTranslations("common.ratingSummary");
  const locale = useLocale();
  const rounded = roundAverageRating(averageRating);
  const show = shouldShowReviewSummary(averageRating, reviewCount);

  if (!show) {
    if (!showNone) return null;
    return (
      <div
        className={cn(
          "flex items-center gap-1.5 text-sm text-muted-foreground",
          className,
        )}
      >
        <Star
          className={cn(
            "shrink-0 text-amber-600 dark:text-amber-400",
            size === "md" ? "h-4 w-4" : "h-3.5 w-3.5",
          )}
          aria-hidden
        />
        <span>{t("averageRatingNone")}</span>
      </div>
    );
  }

  const averageLabel = formatAverageRating(locale, rounded!);
  const visible = t("averageRating", {
    average: averageLabel,
    count: reviewCount,
  });
  const aria = t("ratingAria", {
    average: averageLabel,
    count: reviewCount,
  });

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 text-sm text-muted-foreground",
        className,
      )}
    >
      <Star
        className={cn(
          "shrink-0 text-amber-600 dark:text-amber-400",
          size === "md" ? "h-4 w-4" : "h-3.5 w-3.5",
        )}
        aria-hidden
      />
      <span aria-hidden>{visible}</span>
      <span className="sr-only">{aria}</span>
    </div>
  );
}
