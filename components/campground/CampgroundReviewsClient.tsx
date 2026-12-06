"use client";

import { createCampgroundReviewAction } from "@/app/actions/reviews";
import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type {
  CampgroundReview,
  ReviewableBooking,
} from "@/entities/campground-review";
import {
  REVIEW_BODY_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
  parseReviewBody,
  parseReviewRating,
} from "@/lib/campground-reviews";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { Link, useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Star } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  /** null = list failed to load; still show the submit form. */
  reviews: CampgroundReview[] | null;
  reviewsLoadError: boolean;
  reviewableBookings: ReviewableBooking[];
  signedIn: boolean;
  signInHref: string;
};

function formatStayLabel(
  booking: ReviewableBooking,
  locale: string,
  t: (key: string, values?: Record<string, string>) => string,
): string {
  const checkIn = new Date(`${booking.checkIn}T00:00:00Z`);
  const lastNight = new Date(`${booking.checkOut}T00:00:00Z`);
  lastNight.setUTCDate(lastNight.getUTCDate() - 1);
  const fmt = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  return t("stayLabel", {
    site: booking.siteName,
    checkIn: fmt.format(checkIn),
    lastNight: fmt.format(lastNight),
  });
}

function StarRatingDisplay({ rating }: { rating: number }) {
  return (
    <span
      className="inline-flex items-center gap-0.5 text-amber-600 dark:text-amber-400"
      aria-hidden
    >
      {Array.from({ length: REVIEW_RATING_MAX }, (_, i) => {
        const filled = i < rating;
        return (
          <Star
            key={i}
            className={cn(
              "h-3.5 w-3.5",
              filled ? "fill-current" : "text-muted-foreground/40",
            )}
          />
        );
      })}
    </span>
  );
}

export default function CampgroundReviewsClient({
  campgroundId,
  reviews,
  reviewsLoadError,
  reviewableBookings,
  signedIn,
  signInHref,
}: Props) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.reviews");
  const tPage = useTranslations("campgrounds.CampgroundDetailsPage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();

  const createdAtFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
    [locale],
  );

  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [body, setBody] = useState("");
  // Draft selection; if props drop that stay after refresh, fall back to first.
  const [bookingIdDraft, setBookingIdDraft] = useState<string | null>(null);
  const bookingId = useMemo(() => {
    const ids = reviewableBookings.map((b) => b.bookingId);
    if (bookingIdDraft && ids.includes(bookingIdDraft)) return bookingIdDraft;
    return ids[0] ?? "";
  }, [reviewableBookings, bookingIdDraft]);

  const canWrite = signedIn && reviewableBookings.length > 0;

  const stayOptions = useMemo(
    () =>
      reviewableBookings.map((b) => ({
        id: b.bookingId,
        label: formatStayLabel(b, locale, t),
      })),
    [reviewableBookings, locale, t],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const ratingParsed = parseReviewRating(rating);
    if (!ratingParsed.ok) {
      setError(t("errors.ratingRequired"));
      return;
    }
    const bodyParsed = parseReviewBody(body);
    if (!bodyParsed.ok) {
      setError(
        bodyParsed.reason === "too_long"
          ? t("errors.bodyTooLong", { max: REVIEW_BODY_MAX_LENGTH })
          : t("errors.bodyInvalid"),
      );
      return;
    }
    if (!bookingId) {
      setError(t("errors.bookingRequired"));
      return;
    }

    startTransition(async () => {
      const result = await createCampgroundReviewAction({
        campgroundId,
        bookingId,
        rating: ratingParsed.rating,
        body: bodyParsed.body,
      });

      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              tErrors,
              tc("error"),
              result.details,
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }

      setBody("");
      setRating(null);
      router.refresh();
    });
  };

  return (
    <div className="space-y-8">
      {canWrite ? (
        <form onSubmit={handleSubmit} className="space-y-4 max-w-xl">
          <div>
            <h3 className="text-base font-medium mb-1">{t("formTitle")}</h3>
            <p className="text-sm text-muted-foreground">{t("formHint")}</p>
          </div>

          {stayOptions.length > 1 ? (
            <div className="space-y-2">
              <Label htmlFor="review-booking">{t("stayLabelField")}</Label>
              <select
                id="review-booking"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={bookingId}
                onChange={(e) => setBookingIdDraft(e.target.value)}
                disabled={isPending}
              >
                {stayOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : stayOptions[0] ? (
            <p className="text-sm text-muted-foreground">{stayOptions[0].label}</p>
          ) : null}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("ratingLabel")}</legend>
            <div className="flex flex-wrap gap-3">
              {Array.from(
                { length: REVIEW_RATING_MAX - REVIEW_RATING_MIN + 1 },
                (_, i) => REVIEW_RATING_MIN + i,
              ).map((value) => {
                const selected = rating === value;
                const inputId = `review-rating-${value}`;
                return (
                  <label
                    key={value}
                    htmlFor={inputId}
                    className={cn(
                      "inline-flex h-9 min-w-9 cursor-pointer items-center justify-center rounded-md border px-2 text-sm transition-colors",
                      "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2",
                      selected
                        ? "border-amber-600 bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100"
                        : "border-input hover:bg-muted",
                      isPending && "opacity-50 pointer-events-none",
                    )}
                  >
                    <input
                      id={inputId}
                      type="radio"
                      name="review-rating"
                      value={value}
                      checked={selected}
                      disabled={isPending}
                      onChange={() => setRating(value)}
                      className="sr-only"
                    />
                    <span>{value}</span>
                    <Star
                      className={cn(
                        "ml-1 h-3.5 w-3.5",
                        selected ? "fill-current" : "opacity-40",
                      )}
                      aria-hidden
                    />
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor="review-body">{t("bodyLabel")}</Label>
            <Textarea
              id="review-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={REVIEW_BODY_MAX_LENGTH}
              rows={4}
              placeholder={t("bodyPlaceholder")}
              disabled={isPending}
            />
            <p className="text-xs text-muted-foreground">
              {t("bodyHint", { max: REVIEW_BODY_MAX_LENGTH })}
            </p>
          </div>

          {error ? <ErrorAlert errorMsg={error} /> : null}

          <Button type="submit" disabled={isPending}>
            {isPending ? tc("processing") : t("submit")}
          </Button>
        </form>
      ) : signedIn ? (
        <p className="text-sm text-muted-foreground">{t("noEligibleStay")}</p>
      ) : (
        <p className="text-sm text-muted-foreground">
          <Link href={signInHref} className="text-primary hover:underline">
            {t("signInToReview")}
          </Link>
        </p>
      )}

      <div className="space-y-4">
        <h3 className="text-base font-medium">{t("listHeading")}</h3>
        {reviewsLoadError || reviews == null ? (
          <p className="text-sm text-destructive">{tPage("reviewsLoadError")}</p>
        ) : reviews.length === 0 ? (
          <p className="text-sm text-muted-foreground italic">{t("empty")}</p>
        ) : (
          <ul className="space-y-5 divide-y divide-border">
            {reviews.map((review) => (
              <li key={review.id} className="pt-5 first:pt-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium text-sm">
                    {review.authorDisplayName?.trim() || t("anonymousAuthor")}
                  </span>
                  <StarRatingDisplay rating={review.rating} />
                  <span className="sr-only">
                    {t("ratingOption", { rating: review.rating })}
                  </span>
                  <time
                    className="text-xs text-muted-foreground"
                    dateTime={review.createdAt}
                  >
                    {createdAtFormatter.format(new Date(review.createdAt))}
                  </time>
                </div>
                {review.body ? (
                  <p className="text-sm leading-relaxed whitespace-pre-wrap">
                    {review.body}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
