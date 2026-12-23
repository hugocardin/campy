import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CampgroundAdmin } from "@/entities/campground-admin";
import { Link } from "@/i18n/navigation";
import { formatListingCampgroundLocation } from "@/lib/format-campground-location";
import { routes } from "@/lib/routes";
import { ArrowLeft } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { countUnreadCampgroundMessageThreads } from "@/data/messages/list-campground-message-threads";
import ParkOpsNav from "./ParkOpsNav";

type Props = {
  campground: CampgroundAdmin;
  children: ReactNode;
};

export default async function ParkOpsShell({ campground, children }: Props) {
  const t = await getTranslations("campgrounds.parkOps");
  const tCampgrounds = await getTranslations("campgrounds");
  const locale = await getLocale();
  const unreadMessages = await countUnreadCampgroundMessageThreads(
    campground.id,
  );

  return (
    <div className="container mx-auto space-y-6 px-4 py-6 sm:px-6 md:py-8 lg:px-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="mt-0.5 h-10 w-10 shrink-0 rounded-full"
          >
            <Link
              href={routes.platformAdmin.campgrounds()}
              aria-label={t("backToParks")}
            >
              <ArrowLeft className="h-5 w-5" />
            </Link>
          </Button>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight md:text-3xl">
                {campground.name}
              </h1>
              {campground.active ? (
                <Badge className="border-primary-border bg-primary-soft text-primary">
                  {tCampgrounds("form.active")}
                </Badge>
              ) : (
                <Badge className="border-warning/40 bg-warning/15 text-warning">
                  {tCampgrounds("form.inactive")}
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {formatListingCampgroundLocation(
                {
                  city: campground.city,
                  province: campground.province,
                  country: campground.country,
                  postalCode: campground.postalCode,
                },
                locale,
              )}
            </p>
          </div>
        </div>
      </div>

      <ParkOpsNav
        campgroundId={campground.id}
        unreadMessages={unreadMessages}
      />

      <div data-slot="park-ops-body">{children}</div>
    </div>
  );
}
