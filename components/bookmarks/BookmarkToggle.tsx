"use client";

import { toggleCampgroundBookmarkAction } from "@/app/actions/bookmarks";
import { Button } from "@/components/ui/button";
import { Link, useRouter } from "@/i18n/navigation";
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
  /** Null when unsigned — show sign-in CTA instead of toggle. */
  initialBookmarked: boolean | null;
  className?: string;
};

export default function BookmarkToggle({
  campgroundId,
  initialBookmarked,
  className,
}: Props) {
  const t = useTranslations("campgrounds.CampgroundDetailsPage.bookmark");
  const tc = useTranslations("common");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const [bookmarked, setBookmarked] = useState(initialBookmarked === true);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  if (initialBookmarked == null) {
    return (
      <Button asChild variant="outline" size="sm" className={className}>
        <Link
          href={routes.auth({
            redirect: routes.campgroundDetail(campgroundId),
          })}
        >
          <Bookmark className="mr-2 h-4 w-4" aria-hidden />
          {t("signInToSave")}
        </Link>
      </Button>
    );
  }

  const label = bookmarked ? t("saved") : t("save");

  return (
    <div className={cn("flex flex-col items-start gap-1", className)}>
      <Button
        type="button"
        variant={bookmarked ? "secondary" : "outline"}
        size="sm"
        disabled={isPending}
        aria-pressed={bookmarked}
        aria-label={label}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await toggleCampgroundBookmarkAction(campgroundId);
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
            router.refresh();
          });
        }}
      >
        <Bookmark
          className={cn(
            "mr-2 h-4 w-4",
            bookmarked && "fill-current",
          )}
          aria-hidden
        />
        {isPending ? tc("processing") : label}
      </Button>
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
