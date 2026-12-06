"use client";

import {
  createCampgroundReviewAction,
  flagCampgroundReviewAction,
  loadMoreCampgroundReviewsAction,
  setCampgroundReviewHiddenAction,
  setCampgroundReviewOwnerReplyAction,
  updateCampgroundReviewAction,
} from "@/app/actions/reviews";
import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { isEditableOwnReview } from "@/data/reviews/review-row";
import type {
  CampgroundReview,
  ReviewableBooking,
} from "@/entities/campground-review";
import {
  REVIEW_BODY_MAX_LENGTH,
  REVIEW_FLAG_REASON_MAX_LENGTH,
  REVIEW_HIDE_REASON_MAX_LENGTH,
  REVIEW_OWNER_REPLY_MAX_LENGTH,
  REVIEW_RATING_MAX,
  REVIEW_RATING_MIN,
  parseReviewBody,
  parseReviewFlagReason,
  parseReviewHideReason,
  parseReviewOwnerReply,
  parseReviewRating,
  type ReviewListCursor,
} from "@/lib/campground-reviews";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import {
  disambiguateEditReviewOptions,
  formatEditReviewOption,
  formatStayLabel,
} from "@/lib/review-labels";
import { Link, useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Star } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  /** null = list failed to load; still show the submit form. */
  reviews: CampgroundReview[] | null;
  /** True when more public reviews exist after the first page (#103). */
  reviewsHasMore: boolean;
  /** Server next-page cursor for the first page (null when !hasMore). */
  reviewsNextCursor: ReviewListCursor | null;
  reviewsLoadError: boolean;
  reviewableBookings: ReviewableBooking[];
  /** Caller's own reviews for this park (edit form; select_own). */
  myReviews: CampgroundReview[];
  signedIn: boolean;
  signInHref: string;
  /** Park owner / admin / platform_admin — hide/unhide (#103). */
  canModerate: boolean;
  /**
   * Park owner only — public owner reply (#103 L2.5). Admin reply-as-park
   * deferred.
   */
  canOwnerReply: boolean;
  /** Review ids the caller has already flagged. */
  flaggedReviewIds: string[];
};

type MapActionError = (result: {
  errorCode?: string;
  details?: Record<string, unknown>;
}) => string;

/**
 * Fingerprint first-page ids + updatedAt/editedAt so an edit refresh drops
 * stale load-more extras (content can change without id churn).
 */
function reviewsPageKey(reviews: CampgroundReview[] | null): string {
  if (reviews == null) return "error";
  if (reviews.length === 0) return "empty";
  return reviews
    .map(
      (r) =>
        `${r.id}:${r.updatedAt}:${r.editedAt ?? ""}:${r.ownerRepliedAt ?? ""}`,
    )
    .join(",");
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

function RatingRadioGroup({
  name,
  legend,
  rating,
  onChange,
  disabled,
}: {
  name: string;
  legend: string;
  rating: number | null;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-3">
        {Array.from(
          { length: REVIEW_RATING_MAX - REVIEW_RATING_MIN + 1 },
          (_, i) => REVIEW_RATING_MIN + i,
        ).map((value) => {
          const selected = rating === value;
          const inputId = `${name}-${value}`;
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
                disabled && "opacity-50 pointer-events-none",
              )}
            >
              <input
                id={inputId}
                type="radio"
                name={name}
                value={value}
                checked={selected}
                disabled={disabled}
                onChange={() => onChange(value)}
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
  );
}

function FlagReviewControls({
  reviewId,
  alreadyFlagged,
  isPending,
  startTransition,
  mapActionError,
  onFlagged,
}: {
  reviewId: string;
  alreadyFlagged: boolean;
  isPending: boolean;
  startTransition: (fn: () => void) => void;
  mapActionError: MapActionError;
  onFlagged: () => void;
}) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.reviews");
  const tc = useTranslations("common");
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(alreadyFlagged);

  if (success || alreadyFlagged) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        {t("flaggedLabel")}
      </p>
    );
  }

  if (!open) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto px-0 text-xs text-muted-foreground"
        disabled={isPending}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {t("flagOpen")}
      </Button>
    );
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = parseReviewFlagReason(reason);
    if (!parsed.ok) {
      setError(
        parsed.reason === "too_long"
          ? t("errors.flagReasonTooLong", {
              max: REVIEW_FLAG_REASON_MAX_LENGTH,
            })
          : t("errors.flagReasonRequired"),
      );
      return;
    }

    startTransition(async () => {
      const result = await flagCampgroundReviewAction({
        reviewId,
        reason: parsed.reason,
      });
      if (!result.success) {
        setError(mapActionError(result));
        return;
      }
      setSuccess(true);
      setOpen(false);
      onFlagged();
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-2 max-w-md">
      <Label htmlFor={`flag-reason-${reviewId}`}>{t("flagReasonLabel")}</Label>
      <Textarea
        id={`flag-reason-${reviewId}`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={REVIEW_FLAG_REASON_MAX_LENGTH}
        rows={2}
        placeholder={t("flagReasonPlaceholder")}
        disabled={isPending}
      />
      {error ? <ErrorAlert errorMsg={error} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending ? tc("processing") : t("flagSubmit")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isPending}
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
        >
          {tc("cancel")}
        </Button>
      </div>
    </form>
  );
}

function ModerateReviewControls({
  review,
  isPending,
  startTransition,
  mapActionError,
  onChanged,
}: {
  review: CampgroundReview;
  isPending: boolean;
  startTransition: (fn: () => void) => void;
  mapActionError: MapActionError;
  onChanged: () => void;
}) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.reviews");
  const tc = useTranslations("common");
  const hidden = review.hiddenAt != null;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const runHide = (hide: boolean, hideReason: string | null) => {
    setError(null);
    startTransition(async () => {
      const result = await setCampgroundReviewHiddenAction({
        reviewId: review.id,
        hide,
        reason: hideReason,
      });
      if (!result.success) {
        setError(mapActionError(result));
        return;
      }
      setOpen(false);
      setReason("");
      onChanged();
    });
  };

  if (hidden) {
    const canUnhide = review.canUnhide !== false;
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">{t("hiddenLabel")}</p>
        {canUnhide ? null : (
          <p className="text-xs text-muted-foreground">
            {t("hiddenByOtherModerator")}
          </p>
        )}
        {error ? <ErrorAlert errorMsg={error} /> : null}
        {canUnhide ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending}
            onClick={() => runHide(false, null)}
          >
            {isPending ? tc("processing") : t("unhideSubmit")}
          </Button>
        ) : null}
      </div>
    );
  }

  // UI contract: undefined = unknown → show Hide; false = elevated-approval
  // gate (keep-visible stamp). Submit still uses DB_REVIEW_CANNOT_HIDE_*.
  // Detail on a focusable wrapper — Button's disabled:pointer-events-none
  // would swallow title hover/tap.
  const canHide = review.canHide !== false;
  if (!canHide) {
    const detailId = `kept-visible-detail-${review.id}`;
    return (
      <span
        className="inline-flex"
        title={t("keptVisibleByCampyDetail")}
        tabIndex={0}
      >
        <span
          className="h-auto px-0 text-xs text-muted-foreground"
          aria-describedby={detailId}
        >
          {t("keptVisibleByCampy")}
        </span>
        <span id={detailId} className="sr-only">
          {t("keptVisibleByCampyDetail")}
        </span>
      </span>
    );
  }

  if (!open) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto px-0 text-xs text-muted-foreground"
        disabled={isPending}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {t("hideOpen")}
      </Button>
    );
  }

  return (
    <div className="space-y-2 max-w-md">
      <Label htmlFor={`hide-reason-${review.id}`}>{t("hideReasonLabel")}</Label>
      <Textarea
        id={`hide-reason-${review.id}`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={REVIEW_HIDE_REASON_MAX_LENGTH}
        rows={2}
        placeholder={t("hideReasonPlaceholder")}
        disabled={isPending}
      />
      {error ? <ErrorAlert errorMsg={error} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={isPending}
          onClick={() => {
            const parsed = parseReviewHideReason(reason);
            if (!parsed.ok) {
              setError(
                parsed.reason === "missing"
                  ? t("errors.hideReasonRequired")
                  : parsed.reason === "too_long"
                    ? t("errors.hideReasonTooLong", {
                        max: REVIEW_HIDE_REASON_MAX_LENGTH,
                      })
                    : t("errors.hideReasonInvalid"),
              );
              return;
            }
            runHide(true, parsed.reason);
          }}
        >
          {isPending ? tc("processing") : t("hideSubmit")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={isPending}
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
        >
          {tc("cancel")}
        </Button>
      </div>
    </div>
  );
}

function OwnerReplyControls({
  review,
  isPending,
  startTransition,
  mapActionError,
  onChanged,
}: {
  review: CampgroundReview;
  isPending: boolean;
  startTransition: (fn: () => void) => void;
  mapActionError: MapActionError;
  onChanged: () => void;
}) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.reviews");
  const tc = useTranslations("common");
  const existing = review.ownerReply?.trim() || "";
  const hidden = review.hiddenAt != null;
  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [draft, setDraft] = useState(existing);
  const [error, setError] = useState<string | null>(null);
  const [seenReply, setSeenReply] = useState(existing);
  if (existing !== seenReply) {
    setSeenReply(existing);
    if (!open) {
      setDraft(existing);
      setConfirmClear(false);
    }
  }

  const runSave = (reply: string | null) => {
    setError(null);
    startTransition(async () => {
      const result = await setCampgroundReviewOwnerReplyAction({
        reviewId: review.id,
        reply,
      });
      if (!result.success) {
        setError(mapActionError(result));
        return;
      }
      setOpen(false);
      setConfirmClear(false);
      onChanged();
    });
  };

  if (!open) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto px-0 text-xs text-muted-foreground"
        disabled={isPending}
        onClick={() => {
          setError(null);
          setConfirmClear(false);
          setDraft(existing);
          setOpen(true);
        }}
      >
        {existing ? t("ownerReplyEdit") : t("ownerReplyOpen")}
      </Button>
    );
  }

  return (
    <form
      className="space-y-2 max-w-md"
      onSubmit={(e) => {
        e.preventDefault();
        setConfirmClear(false);
        const parsed = parseReviewOwnerReply(draft);
        if (!parsed.ok) {
          setError(
            parsed.reason === "too_long"
              ? t("errors.ownerReplyTooLong", {
                  max: REVIEW_OWNER_REPLY_MAX_LENGTH,
                })
              : t("errors.ownerReplyInvalid"),
          );
          return;
        }
        runSave(parsed.reply);
      }}
    >
      <Label htmlFor={`owner-reply-${review.id}`}>{t("ownerReplyLabel")}</Label>
      <Textarea
        id={`owner-reply-${review.id}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        maxLength={REVIEW_OWNER_REPLY_MAX_LENGTH}
        rows={3}
        placeholder={t("ownerReplyPlaceholder")}
        disabled={isPending}
      />
      <p className="text-xs text-muted-foreground">
        {t("ownerReplyHint", { max: REVIEW_OWNER_REPLY_MAX_LENGTH })}
      </p>
      {hidden ? (
        <p className="text-xs text-muted-foreground" role="status">
          {t("ownerReplyHiddenNote")}
        </p>
      ) : null}
      {error ? <ErrorAlert errorMsg={error} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={isPending}>
          {isPending ? tc("processing") : t("ownerReplySubmit")}
        </Button>
        {existing ? (
          confirmClear ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={isPending}
                onClick={() => runSave(null)}
              >
                {t("ownerReplyClearConfirm")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isPending}
                onClick={() => setConfirmClear(false)}
              >
                {tc("cancel")}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={() => {
                setError(null);
                setConfirmClear(true);
              }}
            >
              {t("ownerReplyClear")}
            </Button>
          )
        ) : null}
        {!confirmClear ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isPending}
            onClick={() => {
              setOpen(false);
              setError(null);
              setConfirmClear(false);
              setDraft(existing);
            }}
          >
            {tc("cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** True when guest edited after the park reply was last set (V1 keep reply). */
function reviewEditedAfterOwnerReply(review: CampgroundReview): boolean {
  if (!review.editedAt || !review.ownerRepliedAt || !review.ownerReply?.trim()) {
    return false;
  }
  const edited = Date.parse(review.editedAt);
  const replied = Date.parse(review.ownerRepliedAt);
  return Number.isFinite(edited) && Number.isFinite(replied) && edited > replied;
}

function EditReviewForm({
  review,
  isPending,
  startTransition,
  onSaved,
  onDirty,
  mapActionError,
}: {
  review: CampgroundReview;
  isPending: boolean;
  startTransition: (fn: () => void) => void;
  onSaved: () => void;
  /** Pin parent selection the first time the user edits. */
  onDirty: () => void;
  mapActionError: MapActionError;
}) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.reviews");
  const tc = useTranslations("common");

  const [draft, setDraft] = useState<{
    baseUpdatedAt: string;
    rating: number;
    body: string;
  } | null>(null);
  const [saved, setSaved] = useState<{
    baseUpdatedAt: string;
    rating: number;
    body: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const activeDraft =
    draft && draft.baseUpdatedAt === review.updatedAt ? draft : null;
  const activeSaved =
    saved && saved.baseUpdatedAt === review.updatedAt ? saved : null;
  const rating = activeDraft?.rating ?? review.rating;
  const body = activeDraft?.body ?? review.body ?? "";
  const baselineRating = activeSaved?.rating ?? review.rating;
  const baselineBody = activeSaved?.body ?? review.body ?? "";
  const dirty = rating !== baselineRating || body !== baselineBody;

  const setRating = (next: number) => {
    setSuccess(false);
    onDirty();
    setDraft({
      baseUpdatedAt: review.updatedAt,
      rating: next,
      body: activeDraft?.body ?? review.body ?? "",
    });
  };

  const setBody = (next: string) => {
    setSuccess(false);
    onDirty();
    setDraft({
      baseUpdatedAt: review.updatedAt,
      rating: activeDraft?.rating ?? review.rating,
      body: next,
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(false);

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

    startTransition(async () => {
      const result = await updateCampgroundReviewAction({
        reviewId: review.id,
        rating: ratingParsed.rating,
        body: bodyParsed.body,
      });

      if (!result.success) {
        setError(mapActionError(result));
        return;
      }

      const next = {
        baseUpdatedAt: review.updatedAt,
        rating: ratingParsed.rating,
        body: bodyParsed.body ?? "",
      };
      setDraft(next);
      setSaved(next);
      setSuccess(true);
      onSaved();
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-xl">
      <RatingRadioGroup
        name={`edit-review-rating-${review.id}`}
        legend={t("ratingLabel")}
        rating={rating}
        onChange={setRating}
        disabled={isPending}
      />

      <div className="space-y-2">
        <Label htmlFor={`edit-review-body-${review.id}`}>{t("bodyLabel")}</Label>
        <Textarea
          id={`edit-review-body-${review.id}`}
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
      {success ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t("editSuccess")}
        </p>
      ) : null}

      <Button type="submit" disabled={isPending || !dirty}>
        {isPending ? tc("processing") : t("editSubmit")}
      </Button>
    </form>
  );
}

export default function CampgroundReviewsClient({
  campgroundId,
  reviews,
  reviewsHasMore,
  reviewsNextCursor,
  reviewsLoadError,
  reviewableBookings,
  myReviews,
  signedIn,
  signInHref,
  canModerate,
  canOwnerReply,
  flaggedReviewIds,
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

  const editableReviews = useMemo(
    () => myReviews.filter(isEditableOwnReview),
    [myReviews],
  );

  const [isPending, startTransition] = useTransition();
  const [isLoadingMore, startLoadMore] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [loadMoreAnnounce, setLoadMoreAnnounce] = useState("");
  const [rating, setRating] = useState<number | null>(null);
  const [body, setBody] = useState("");
  const [bookingIdDraft, setBookingIdDraft] = useState<string | null>(null);

  const flaggedKey = useMemo(
    () => [...flaggedReviewIds].sort().join(","),
    [flaggedReviewIds],
  );
  const [seenFlaggedKey, setSeenFlaggedKey] = useState(flaggedKey);
  const [flaggedIds, setFlaggedIds] = useState(
    () => new Set(flaggedReviewIds),
  );
  if (flaggedKey !== seenFlaggedKey) {
    setSeenFlaggedKey(flaggedKey);
    setFlaggedIds(new Set(flaggedReviewIds));
  }
  const myReviewIds = useMemo(
    () => new Set(myReviews.map((r) => r.id)),
    [myReviews],
  );

  const firstPageKey = reviewsPageKey(reviews);
  const [moreState, setMoreState] = useState<{
    pageKey: string;
    extras: CampgroundReview[];
    hasMore: boolean;
    nextCursor: ReviewListCursor | null;
  } | null>(null);
  const activeMore =
    moreState && moreState.pageKey === firstPageKey ? moreState : null;
  const displayedReviews = useMemo(() => {
    if (reviews == null) return null;
    if (!activeMore || activeMore.extras.length === 0) return reviews;
    return [...reviews, ...activeMore.extras];
  }, [reviews, activeMore]);
  const listHasMore = activeMore ? activeMore.hasMore : reviewsHasMore;
  const listNextCursor = activeMore ? activeMore.nextCursor : reviewsNextCursor;

  const bookingId = useMemo(() => {
    const ids = reviewableBookings.map((b) => b.bookingId);
    if (bookingIdDraft && ids.includes(bookingIdDraft)) return bookingIdDraft;
    return ids[0] ?? "";
  }, [reviewableBookings, bookingIdDraft]);

  const [editReviewIdDraft, setEditReviewIdDraft] = useState<string | null>(
    null,
  );
  const editReviewId = useMemo(() => {
    const ids = editableReviews.map((r) => r.id);
    if (editReviewIdDraft && ids.includes(editReviewIdDraft)) {
      return editReviewIdDraft;
    }
    return ids.length > 0 ? ids[ids.length - 1]! : "";
  }, [editableReviews, editReviewIdDraft]);

  const selectedOwnReview = useMemo(
    () => editableReviews.find((r) => r.id === editReviewId) ?? null,
    [editableReviews, editReviewId],
  );

  const canCreate = signedIn && reviewableBookings.length > 0;
  const canEdit = signedIn && editableReviews.length > 0;

  const stayOptions = useMemo(
    () =>
      reviewableBookings.map((b) => ({
        id: b.bookingId,
        label: formatStayLabel(b, locale, t),
      })),
    [reviewableBookings, locale, t],
  );

  const editReviewOptions = useMemo(() => {
    const now = new Date();
    return disambiguateEditReviewOptions(
      editableReviews.map((review) => ({
        id: review.id,
        label: formatEditReviewOption(
          review,
          locale,
          createdAtFormatter,
          t,
          { now },
        ),
        createdAt: review.createdAt,
      })),
      createdAtFormatter,
    );
  }, [editableReviews, locale, createdAtFormatter, t]);

  const mapActionError = (result: {
    errorCode?: string;
    details?: Record<string, unknown>;
  }) =>
    withErrorReference(
      translateErrorCode(
        result.errorCode,
        tErrors,
        tc("error"),
        result.details,
      ),
      result.details,
      (errorId) => tc("errorReference", { errorId }),
    );

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);

    const ratingParsed = parseReviewRating(rating);
    if (!ratingParsed.ok) {
      setCreateError(t("errors.ratingRequired"));
      return;
    }
    const bodyParsed = parseReviewBody(body);
    if (!bodyParsed.ok) {
      setCreateError(
        bodyParsed.reason === "too_long"
          ? t("errors.bodyTooLong", { max: REVIEW_BODY_MAX_LENGTH })
          : t("errors.bodyInvalid"),
      );
      return;
    }
    if (!bookingId) {
      setCreateError(t("errors.bookingRequired"));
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
        setCreateError(mapActionError(result));
        return;
      }

      setBody("");
      setRating(null);
      setMoreState(null);
      setLoadMoreAnnounce("");
      router.refresh();
    });
  };

  const clearLoadedExtras = () => {
    setMoreState(null);
    setLoadMoreAnnounce("");
  };

  const handleLoadMore = () => {
    if (!listHasMore || !listNextCursor) {
      return;
    }
    setLoadMoreError(null);
    setLoadMoreAnnounce("");

    startLoadMore(async () => {
      const result = await loadMoreCampgroundReviewsAction({
        campgroundId,
        afterCreatedAt: listNextCursor.createdAt,
        afterId: listNextCursor.id,
        includeModeratorHidden: canModerate,
      });

      if (!result.success) {
        setLoadMoreError(mapActionError(result));
        return;
      }

      const added = result.data.reviews.length;
      setMoreState({
        pageKey: firstPageKey,
        extras: [...(activeMore?.extras ?? []), ...result.data.reviews],
        hasMore: result.data.hasMore,
        nextCursor: result.data.nextCursor,
      });
      setLoadMoreAnnounce(
        added > 0 ? t("loadedMore", { count: added }) : "",
      );
    });
  };

  return (
    <div className="space-y-8">
      {canCreate ? (
        <form onSubmit={handleCreate} className="space-y-4 max-w-xl">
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

          <RatingRadioGroup
            name="review-rating"
            legend={t("ratingLabel")}
            rating={rating}
            onChange={setRating}
            disabled={isPending}
          />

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

          {createError ? <ErrorAlert errorMsg={createError} /> : null}

          <Button type="submit" disabled={isPending}>
            {isPending ? tc("processing") : t("submit")}
          </Button>
        </form>
      ) : null}

      {canEdit ? (
        <div className="space-y-4 max-w-xl">
          <div>
            <h3 className="text-base font-medium mb-1">{t("editFormTitle")}</h3>
            <p className="text-sm text-muted-foreground">{t("editFormHint")}</p>
          </div>

          {editableReviews.length > 1 ? (
            <div className="space-y-2">
              <Label htmlFor="edit-review">{t("editReviewField")}</Label>
              <select
                id="edit-review"
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                value={editReviewId}
                onChange={(e) => setEditReviewIdDraft(e.target.value)}
                disabled={isPending}
              >
                {editReviewOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {selectedOwnReview ? (
            <EditReviewForm
              key={selectedOwnReview.id}
              review={selectedOwnReview}
              isPending={isPending}
              startTransition={startTransition}
              onSaved={() => {
                clearLoadedExtras();
                router.refresh();
              }}
              onDirty={() => setEditReviewIdDraft(selectedOwnReview.id)}
              mapActionError={mapActionError}
            />
          ) : null}
        </div>
      ) : null}

      {!canCreate && !canEdit ? (
        signedIn ? (
          <p className="text-sm text-muted-foreground">{t("noEligibleStay")}</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            <Link href={signInHref} className="text-primary hover:underline">
              {t("signInToReview")}
            </Link>
          </p>
        )
      ) : null}

      <div className="space-y-4">
        <h3 className="text-base font-medium">{t("listHeading")}</h3>
        {reviewsLoadError || displayedReviews == null ? (
          <p className="text-sm text-destructive">{tPage("reviewsLoadError")}</p>
        ) : displayedReviews.length === 0 ? (
          <p className="text-sm text-muted-foreground italic">{t("empty")}</p>
        ) : (
          <>
            <ul
              className="space-y-5 divide-y divide-border"
              aria-busy={isLoadingMore || undefined}
            >
              {displayedReviews.map((review) => (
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
                    {review.editedAt ? (
                      <time
                        className="text-xs text-muted-foreground"
                        dateTime={review.editedAt}
                        title={createdAtFormatter.format(
                          new Date(review.editedAt),
                        )}
                      >
                        {t("editedLabel")}
                        <span className="sr-only">
                          {" "}
                          {createdAtFormatter.format(
                            new Date(review.editedAt),
                          )}
                        </span>
                      </time>
                    ) : null}
                  </div>
                  {review.body ? (
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">
                      {review.body}
                    </p>
                  ) : null}
                  {review.ownerReply?.trim() ? (
                    <div className="mt-2 border-l-2 border-muted-foreground/30 pl-3 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-xs font-medium text-muted-foreground">
                          {t("ownerReplyHeading")}
                        </span>
                        {review.ownerRepliedAt ? (
                          <time
                            className="text-xs text-muted-foreground"
                            dateTime={review.ownerRepliedAt}
                          >
                            {createdAtFormatter.format(
                              new Date(review.ownerRepliedAt),
                            )}
                          </time>
                        ) : null}
                      </div>
                      <p className="text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground">
                        {review.ownerReply}
                      </p>
                      {reviewEditedAfterOwnerReply(review) ? (
                        <p className="text-xs text-muted-foreground" role="note">
                          {t("ownerReplyEditedAfter")}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="flex flex-col gap-2 pt-1">
                    {canModerate ? (
                      <ModerateReviewControls
                        review={review}
                        isPending={isPending}
                        startTransition={startTransition}
                        mapActionError={mapActionError}
                        onChanged={() => {
                          clearLoadedExtras();
                          router.refresh();
                        }}
                      />
                    ) : null}
                    {canOwnerReply ? (
                      <OwnerReplyControls
                        review={review}
                        isPending={isPending}
                        startTransition={startTransition}
                        mapActionError={mapActionError}
                        onChanged={() => {
                          clearLoadedExtras();
                          router.refresh();
                        }}
                      />
                    ) : null}
                    {signedIn &&
                    !myReviewIds.has(review.id) &&
                    review.hiddenAt == null ? (
                      <FlagReviewControls
                        reviewId={review.id}
                        alreadyFlagged={flaggedIds.has(review.id)}
                        isPending={isPending}
                        startTransition={startTransition}
                        mapActionError={mapActionError}
                        onFlagged={() => {
                          setFlaggedIds((prev) => {
                            const next = new Set(prev);
                            next.add(review.id);
                            return next;
                          });
                        }}
                      />
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
            <p className="sr-only" aria-live="polite">
              {loadMoreAnnounce}
            </p>
            {listHasMore ? (
              <div className="space-y-2 pt-1">
                {loadMoreError ? <ErrorAlert errorMsg={loadMoreError} /> : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isLoadingMore || isPending}
                  aria-busy={isLoadingMore || undefined}
                  onClick={handleLoadMore}
                >
                  {isLoadingMore ? tc("processing") : t("seeMore")}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}