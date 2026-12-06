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
import type {
  FlaggedReviewGroup,
  OpenReviewFlag,
  ReviewHiddenByRole,
} from "@/entities/flagged-review";
import {
  OPEN_FLAGGED_REVIEWS_PAGE_LIMIT,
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
  hasMore: boolean;
};

type FlagLabelMode = "open" | "context";

/** Visibility label; elevated stamp is rare in this open queue (no audit). */
const HIDDEN_BY_ROLE_LABEL: Record<
  ReviewHiddenByRole,
  "hiddenByOwner" | "hiddenByElevated"
> = {
  owner: "hiddenByOwner",
  elevated: "hiddenByElevated",
};

function FlagList({
  flags,
  labelMode,
  t,
}: {
  flags: OpenReviewFlag[];
  labelMode: FlagLabelMode;
  t: ReturnType<typeof useTranslations>;
}) {
  return (
    <ul className="space-y-2">
      {flags.map((flag) => {
        let label: string | null = null;
        if (labelMode === "open") {
          if (flag.source === "owner_hide_audit") {
            label = t("ownerHideAudit");
          } else if (flag.isOwnerFlag) {
            label = t("ownerPriority");
          }
        } else if (flag.isOwnerFlag) {
          label = t("ownerReport");
        }

        return (
          <li key={flag.id} className="text-sm text-muted-foreground">
            {label ? (
              <span className="font-medium text-foreground">{label}: </span>
            ) : null}
            {flag.reason}
          </li>
        );
      })}
    </ul>
  );
}

export default function FlaggedReviewsClient({ groups, hasMore }: Props) {
  const t = useTranslations("flaggedReviews.AdminFlaggedReviewsPage");
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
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
    setPendingIds((prev) => new Set(prev).add(reviewId));
    startTransition(async () => {
      const result = await action();
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(reviewId);
        return next;
      });
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        return;
      }
      setHideDraft((draft) =>
        draft?.reviewId === reviewId ? null : draft,
      );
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

  const actionsBusy = isPending || pendingIds.size > 0;

  return (
    <div className="space-y-8">
      {error ? <ErrorAlert errorMsg={error} /> : null}

      {hasMore ? (
        <p className="text-sm text-muted-foreground">
          {t("hasMore", { limit: OPEN_FLAGGED_REVIEWS_PAGE_LIMIT })}
        </p>
      ) : null}

      {groups.map((group) => {
        const busy = pendingIds.has(group.reviewId);
        const isHidden = Boolean(group.hiddenAt);
        const author =
          group.authorDisplayName?.trim() || t("guestAuthor");
        const openFlags = group.flags.filter(
          (flag) => flag.status === "open",
        );
        const contextFlags = group.flags.filter(
          (flag) => flag.status === "actioned",
        );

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
                    {isHidden
                      ? group.hiddenByRole
                        ? t(HIDDEN_BY_ROLE_LABEL[group.hiddenByRole])
                        : t("hidden")
                      : t("visible")}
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
                  group.contextFlagCount > 0 ? (
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={actionsBusy}
                        >
                          {busy ? t("working") : t("unhide")}
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            {t("unhideConfirmTitle")}
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            {t("unhideConfirm", {
                              count: group.contextFlagCount,
                            })}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{tc("cancel")}</AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() => handleUnhide(group.reviewId)}
                          >
                            {t("unhide")}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={actionsBusy}
                      onClick={() => handleUnhide(group.reviewId)}
                    >
                      {busy ? t("working") : t("unhide")}
                    </Button>
                  )
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={actionsBusy}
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
                      disabled={actionsBusy}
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
                    disabled={actionsBusy}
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
                    disabled={actionsBusy}
                    onClick={handleHideConfirm}
                  >
                    {busy ? t("working") : t("hideConfirm")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={actionsBusy}
                    onClick={() => setHideDraft(null)}
                  >
                    {t("hideCancel")}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="space-y-4">
              <div className="space-y-2">
                <h3 className="text-sm font-medium">{t("flagsHeading")}</h3>
                <FlagList flags={openFlags} labelMode="open" t={t} />
              </div>

              {contextFlags.length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-sm font-medium">
                    {t("contextFlagsHeading")}
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {t("contextFlagsNote")}
                  </p>
                  {group.contextFlagCount > contextFlags.length ? (
                    <p className="text-xs text-muted-foreground">
                      {t("contextFlagsCapped", {
                        shown: contextFlags.length,
                        total: group.contextFlagCount,
                      })}
                    </p>
                  ) : null}
                  <FlagList
                    flags={contextFlags}
                    labelMode="context"
                    t={t}
                  />
                </div>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
