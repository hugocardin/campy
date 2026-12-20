"use client";

import { setCampgroundBookmarkAction } from "@/app/actions/bookmarks";
import { Link } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { Heart } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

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
  const [bookmarked, setBookmarked] = useState(initialBookmarked === true);
  const [isPending, startTransition] = useTransition();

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
      aria-label={bookmarked ? t("saved") : t("save")}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const next = !bookmarked;
        startTransition(async () => {
          const result = await setCampgroundBookmarkAction(campgroundId, next);
          if (!result.success) return;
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
