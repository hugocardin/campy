"use client";

import { setCampgroundBookmarkAction } from "@/app/actions/bookmarks";
import { Link } from "@/i18n/navigation";
import {
  translateErrorCode,
  withErrorReference,
} from "@/lib/errors";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { Heart } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";

type Props = {
  campgroundId: string;
  /**
   * `true`/`false` when known; `null` when unsigned (sign-in) or when the
   * bookmark read failed (disabled).
   */
  bookmarked: boolean | null;
  stateUnknown?: boolean;
  returnTo?: string;
  className?: string;
};

export default function CampgroundSaveButton({
  campgroundId,
  bookmarked: initialBookmarked,
  stateUnknown = false,
  returnTo,
  className,
}: Props) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.bookmark");
  const tc = useTranslations("common");
  const tErrors = useTranslations("errors");
  const bookmarkedProp = initialBookmarked === true;
  const [bookmarked, setBookmarked] = useState(bookmarkedProp);
  const [syncedBookmark, setSyncedBookmark] = useState({
    campgroundId,
    bookmarkedProp,
  });
  const [isPending, startTransition] = useTransition();

  if (
    syncedBookmark.campgroundId !== campgroundId ||
    syncedBookmark.bookmarkedProp !== bookmarkedProp
  ) {
    setSyncedBookmark({ campgroundId, bookmarkedProp });
    setBookmarked(bookmarkedProp);
  }

  const buttonClass = cn(
    "inline-flex h-8 w-8 items-center justify-center rounded-full border border-border/70 bg-background/90 text-foreground shadow-sm hover:bg-background",
    className,
  );

  if (initialBookmarked == null && !stateUnknown) {
    const redirect = returnTo ?? routes.campgroundDetail(campgroundId);
    return (
      <Link
        href={routes.auth({ redirect })}
        className={buttonClass}
        aria-label={t("signInToSave")}
        onClick={(event) => event.stopPropagation()}
      >
        <Heart className="h-4 w-4" aria-hidden />
      </Link>
    );
  }

  if (stateUnknown) {
    return (
      <button
        type="button"
        className={cn(buttonClass, "opacity-60")}
        disabled
        aria-label={t("unavailable")}
      >
        <Heart className="h-4 w-4" aria-hidden />
      </button>
    );
  }

  return (
    <button
      type="button"
      className={buttonClass}
      disabled={isPending}
      aria-pressed={bookmarked}
      aria-label={t("save")}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const next = !bookmarked;
        startTransition(async () => {
          const result = await setCampgroundBookmarkAction(campgroundId, next);
          if (!result.success) {
            toast.error(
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
        });
      }}
    >
      <Heart
        className={cn("h-4 w-4", bookmarked && "fill-current text-rose-600")}
        aria-hidden
      />
    </button>
  );
}
