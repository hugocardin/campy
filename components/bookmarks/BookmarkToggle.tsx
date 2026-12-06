"use client";

import { setCampgroundBookmarkAction } from "@/app/actions/bookmarks";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { Bookmark } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  /**
   * `true`/`false` when known; `null` when unsigned (sign-in CTA) or when the
   * bookmark read failed (disabled — never treat as "not saved").
   */
  initialBookmarked: boolean | null;
  /** Post-auth return path (detail href with stay query). */
  returnTo?: string;
  /** When true, signed-in but bookmark state unknown — disable toggle. */
  stateUnknown?: boolean;
  className?: string;
};

export default function BookmarkToggle({
  campgroundId,
  initialBookmarked,
  returnTo,
  stateUnknown = false,
  className,
}: Props) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.bookmark");
  const tc = useTranslations("common");
  const tErrors = useTranslations("errors");
  const [bookmarked, setBookmarked] = useState(initialBookmarked === true);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // Unsigned: sign-in CTA (preserve stay query via returnTo).
  if (initialBookmarked == null && !stateUnknown) {
    const redirect = returnTo ?? routes.campgroundDetail(campgroundId);
    return (
      <Button asChild variant="outline" size="sm" className={className}>
        <Link href={routes.auth({ redirect })}>
          <Bookmark className="mr-2 h-4 w-4" aria-hidden />
          {t("signInToSave")}
        </Link>
      </Button>
    );
  }

  if (stateUnknown) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled
        className={className}
        title={t("unavailable")}
      >
        <Bookmark className="mr-2 h-4 w-4" aria-hidden />
        {t("unavailable")}
      </Button>
    );
  }

  // Stable button name (always "Save") + aria-pressed for state.
  // Status text sits beside the control so Label in Name (WCAG 2.5.3) holds.
  const buttonLabel = t("save");

  return (
    <div className={cn("flex flex-col items-start gap-1", className)}>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant={bookmarked ? "secondary" : "outline"}
          size="sm"
          disabled={isPending}
          aria-pressed={bookmarked}
          onClick={() => {
            setError(null);
            const next = !bookmarked;
            startTransition(async () => {
              const result = await setCampgroundBookmarkAction(
                campgroundId,
                next,
              );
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
              setBookmarked(result.data.bookmarked);
              // No router.refresh() — local state + bookmarks list revalidation
              // is enough (#100 review).
            });
          }}
        >
          <Bookmark
            className={cn("mr-2 h-4 w-4", bookmarked && "fill-current")}
            aria-hidden
          />
          {isPending ? tc("processing") : buttonLabel}
        </Button>
        {bookmarked && !isPending ? (
          <span className="text-xs text-muted-foreground">{t("saved")}</span>
        ) : null}
      </div>
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
