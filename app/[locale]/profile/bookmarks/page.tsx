import { BackHeader } from "@/components/layout/back-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getMyBookmarkedCampgrounds } from "@/data/bookmarks/get-my-bookmarks";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { Link } from "@/i18n/navigation";
import { formatListingCampgroundLocation } from "@/lib/format-campground-location";
import { resolveCampgroundCoverSrc } from "@/lib/park-media";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { Bookmark } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import Image from "next/image";

const PAGE_NAMESPACE = "profile.BookmarksPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.profileBookmarks());

function BookmarksEmptyState({
  title,
  description,
  browseCta,
}: {
  title: string;
  description: string;
  browseCta: string;
}) {
  return (
    <Card className="border-border/60 shadow-sm">
      <CardContent className="flex flex-col items-center gap-4 px-6 py-16 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Bookmark className="h-7 w-7" aria-hidden />
        </div>
        <div className="space-y-2 max-w-md">
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <Button asChild className="mt-2">
          <Link href={routes.home()}>{browseCta}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export default async function ProfileBookmarksPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const { user } = await requireCurrentProfile();
  const result = await getMyBookmarkedCampgrounds(user.id);

  const unavailable = !result.success;
  const campgrounds = result.success ? result.data : [];

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.profile()}
      />

      {unavailable ? (
        <BookmarksEmptyState
          title={t("unavailable.title")}
          description={t("unavailable.description")}
          browseCta={t("browseCta")}
        />
      ) : campgrounds.length === 0 ? (
        <BookmarksEmptyState
          title={t("empty.title")}
          description={t("empty.description")}
          browseCta={t("browseCta")}
        />
      ) : (
        <ul className="space-y-4">
          {campgrounds.map((campground) => {
            const location = formatListingCampgroundLocation(
              {
                city: campground.city,
                province: campground.province,
                country: campground.country,
              },
              locale,
            );
            return (
              <li key={campground.id}>
                <Card className="border-border/60 shadow-sm overflow-hidden">
                  <CardContent className="p-0">
                    <Link
                      href={routes.campgroundDetail(campground.id)}
                      className="flex flex-col sm:flex-row gap-0 sm:gap-4 hover:bg-muted/40 transition-colors"
                    >
                      <div className="relative aspect-[16/10] sm:aspect-auto sm:h-28 sm:w-40 shrink-0 bg-muted">
                        <Image
                          src={resolveCampgroundCoverSrc(campground.coverPhoto)}
                          alt=""
                          fill
                          className="object-cover"
                          sizes="(max-width: 640px) 100vw, 160px"
                        />
                      </div>
                      <div className="flex flex-1 flex-col justify-center gap-1 p-4">
                        <h2 className="text-lg font-semibold tracking-tight">
                          {campground.name}
                        </h2>
                        {location ? (
                          <p className="text-sm text-muted-foreground">
                            {location}
                          </p>
                        ) : null}
                      </div>
                    </Link>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
