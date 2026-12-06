"use client";

import {
  dismissCampgroundReviewFlagsAction,
  setCampgroundReviewHiddenAction,
} from "@/app/actions/reviews";
import { ErrorAlert } from "@/components/alerts/ErrorAlert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { FlaggedReviewGroup } from "@/entities/flagged-review";
import {
  parseReviewHideReason,
  REVIEW_HIDE_REASON_MAX_LENGTH,
} from "@/lib/campground-reviews";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { routes } from "@/lib/routes";
import { Link, useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  groups: FlaggedReviewGroup[];
};

export default function FlaggedReviewsClient({ groups }: Props) {
  const t = useTranslations("flaggedReviews.AdminFlaggedReviewsPage");
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pendingReviewId, setPendingReviewId] = useState<string | null>(null);
  const [hideDraft, setHideDraft] = useState<{
    reviewId: string;
    reason: string;
  } | null>(null);
  const [isPending, startTransition] = useTransition();

  const showActionError = (
    errorCode: string | undefined,
    details: Record<string, unknown> | undefined,
  ) => {
    const message = translateErrorCode(
      errorCode,
      t_errors,
      tc("error"),
      details,
    );
    setError(
      withErrorReference(message, details, (errorId) =>
        tc("errorReference", { errorId }),
      ),
    );
  };

  const runAction = (
    reviewId: string,
    action: () => Promise<{
      success: boolean;
      errorCode?: string;
      details?: Record<string, unknown>;
    }>,
  ) => {
    setError(null);
    setPendingReviewId(reviewId);
    startTransition(async () => {
      const result = await action();
      setPendingReviewId(null);
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        return;
      }
      setHideDraft(null);
      router.refresh();
    });
  };

  const handleDismiss = (reviewId: string) => {
    runAction(reviewId, () =>
      dismissCampgroundReviewFlagsAction({ reviewId }),
    );
  };

  const handleUnhide = (reviewId: string) => {
    runAction(reviewId, () =>
      setCampgroundReviewHiddenAction({ reviewId, hide: false }),
    );
  };

  const handleHideConfirm = () => {
    if (!hideDraft) return;
    const parsed = parseReviewHideReason(hideDraft.reason);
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
    const reviewId = hideDraft.reviewId;
    runAction(reviewId, () =>
      setCampgroundReviewHiddenAction({
        reviewId,
        hide: true,
        reason: parsed.reason,
      }),
    );
  };

  if (groups.length === 0) {
    return <p className="text-muted-foreground">{t("empty")}</p>;
  }

  return (
    <div className="space-y-8">
      {error ? <ErrorAlert errorMsg={error} /> : null}

      {groups.map((group) => {
        const busy = isPending && pendingReviewId === group.reviewId;
        const isHidden = Boolean(group.hiddenAt);
        const author =
          group.authorDisplayName?.trim() || t("guestAuthor");

        return (
          <article
            key={group.reviewId}
            className="space-y-4 border-b border-border pb-8 last:border-b-0"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-medium truncate">
                    {group.campgroundName}
                  </h2>
                  {group.hasOwnerFlag ? (
                    <span className="text-xs font-medium text-amber-800 dark:text-amber-200">
                      {t("ownerPriority")}
                    </span>
                  ) : null}
                  <span className="text-xs text-muted-foreground">
                    {t("flagCount", { count: group.flagCount })}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {isHidden ? t("hidden") : t("visible")}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {author} · {group.rating}/5
                </p>
                <p className="text-sm whitespace-pre-wrap">
                  {group.body?.trim() || t("reviewBodyEmpty")}
                </p>
                <p>
                  <Link
                    href={routes.campgroundDetail(group.campgroundId)}
                    className="text-sm text-primary underline-offset-4 hover:underline"
                  >
                    {t("viewCampground")}
                  </Link>
                </p>
              </div>

              <div className="flex flex-wrap gap-2 shrink-0">
                {isHidden ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => handleUnhide(group.reviewId)}
                  >
                    {busy ? t("working") : t("unhide")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      setHideDraft({
                        reviewId: group.reviewId,
                        reason: "",
                      })
                    }
                  >
                    {t("hide")}
                  </Button>
                )}

                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                    >
                      {t("dismiss")}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {t("dismissConfirmTitle")}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {t("dismissConfirm")}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() => handleDismiss(group.reviewId)}
                      >
                        {t("dismiss")}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>

            {hideDraft?.reviewId === group.reviewId ? (
              <div className="space-y-3 max-w-md rounded-md border border-border p-4">
                <div className="space-y-2">
                  <Label htmlFor={`hide-reason-${group.reviewId}`}>
                    {t("hideReasonLabel")}
                  </Label>
                  <Input
                    id={`hide-reason-${group.reviewId}`}
                    value={hideDraft.reason}
                    maxLength={REVIEW_HIDE_REASON_MAX_LENGTH}
                    placeholder={t("hideReasonPlaceholder")}
                    disabled={busy}
                    onChange={(e) =>
                      setHideDraft({
                        reviewId: group.reviewId,
                        reason: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={handleHideConfirm}
                  >
                    {busy ? t("working") : t("hideConfirm")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setHideDraft(null)}
                  >
                    {t("hideCancel")}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t("flagsHeading")}</h3>
              <ul className="space-y-2">
                {group.flags.map((flag) => (
                  <li
                    key={flag.id}
                    className="text-sm text-muted-foreground"
                  >
                    {flag.isOwnerFlag ? (
                      <span className="font-medium text-foreground">
                        {t("ownerPriority")}:{" "}
                      </span>
                    ) : null}
                    {flag.reason}
                  </li>
                ))}
              </ul>
            </div>
          </article>
        );
      })}
    </div>
  );
}
