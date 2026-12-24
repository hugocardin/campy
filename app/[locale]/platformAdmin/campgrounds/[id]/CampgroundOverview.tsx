import CampgroundCoverAdmin from "@/components/media/CampgroundCoverAdmin";
import CampgroundPhotosAdmin from "@/components/media/CampgroundPhotosAdmin";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CampgroundOccupancySummary } from "@/data/campgrounds/get-campground-occupancy";
import { CampgroundAdmin } from "@/entities/campground-admin";
import { Link } from "@/i18n/navigation";
import { formatOccupancyPercent } from "@/lib/campground-occupancy";
import { formatListingCampgroundLocation } from "@/lib/format-campground-location";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  formatOccupancyMoney,
  utcDateFromIso,
} from "@/lib/occupancy-format";
import { routes } from "@/lib/routes";
import { getLocale, getTranslations } from "next-intl/server";
import { CampgroundActions } from "./CampgroundActions";

type Props = {
  campground: CampgroundAdmin;
  siteCount: number;
  occupancy: CampgroundOccupancySummary | null;
  firstNight: string;
  lastNight: string;
  occupancyError: boolean;
  allowDelete: boolean;
  allowActivate: boolean;
  sharedTurnoverDay: boolean;
};

export default async function CampgroundOverview({
  campground,
  siteCount,
  occupancy,
  firstNight,
  lastNight,
  occupancyError,
  allowDelete,
  allowActivate,
  sharedTurnoverDay,
}: Props) {
  const t = await getTranslations("campgrounds.parkOps");
  const tCampgrounds = await getTranslations("campgrounds");
  const locale = await getLocale();

  const dateLabel = (iso: string) =>
    formatCanadianDateTime(locale, utcDateFromIso(iso), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  const kpis = occupancy
    ? [
        {
          label: t("kpiOccupancy"),
          value: formatOccupancyPercent(occupancy.occupancyRate, locale),
        },
        {
          label: t("kpiBooked"),
          value: String(occupancy.bookedSiteNights),
        },
        {
          label: t("kpiRevenue"),
          value: formatOccupancyMoney(
            occupancy.revenueConfirmed,
            occupancy.currency,
            locale,
          ),
        },
        {
          label: t("kpiPending"),
          value: String(occupancy.pendingSiteNights),
        },
        {
          label: t("kpiBlocked"),
          value: String(occupancy.blockedSiteNights),
        },
        {
          label: t("kpiSites"),
          value: String(occupancy.siteCount),
        },
      ]
    : [];

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">
            {t("overviewTitle")}
          </h2>
          {firstNight && lastNight ? (
            <p className="text-sm text-muted-foreground">
              {t("overviewHint", {
                first: dateLabel(firstNight),
                last: dateLabel(lastNight),
              })}
            </p>
          ) : null}
        </div>
        {allowDelete || allowActivate ? (
          <CampgroundActions
            campground={campground}
            allowDelete={allowDelete}
            allowActivate={allowActivate}
          />
        ) : null}
      </div>

      {sharedTurnoverDay ? (
        <p className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm">
          {t("sharedTurnoverNote")}
        </p>
      ) : null}

      {occupancyError ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {t("occupancyUnavailable")}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
          {kpis.map((kpi) => (
            <Card key={kpi.label} className="shadow-sm">
              <CardHeader className="p-4 pb-1">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {kpi.label}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-1">
                <p className="text-2xl font-semibold tabular-nums tracking-tight">
                  {kpi.value}
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="shadow-sm">
          <CardHeader>
            <CardTitle>{t("statusTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-muted-foreground">{t("statusLabel")}</dt>
                <dd className="font-medium">
                  {campground.active
                    ? tCampgrounds("form.active")
                    : tCampgrounds("form.inactive")}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("kpiSites")}</dt>
                <dd className="font-medium tabular-nums">{siteCount}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("location")}</dt>
                <dd className="font-medium">
                  {formatListingCampgroundLocation(
                    {
                      city: campground.city,
                      province: campground.province,
                      country: campground.country,
                      postalCode: campground.postalCode,
                    },
                    locale,
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("currency")}</dt>
                <dd className="font-medium">{campground.currency}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted-foreground">{t("owner")}</dt>
                <dd className="font-medium">
                  {campground.owner_full_name
                    ? `${campground.owner_full_name} (${campground.owner_email})`
                    : campground.owner_email}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader>
            <CardTitle>{t("actionsTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href={routes.platformAdmin.campgroundSites(campground.id)}>
                {t("sites")}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link
                href={routes.platformAdmin.campgroundAvailability(campground.id)}
              >
                {t("availability")}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link
                href={routes.platformAdmin.campgroundOccupancy(campground.id)}
              >
                {t("openOccupancy")}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link
                href={routes.platformAdmin.campgroundAmenities(campground.id)}
              >
                {t("amenities")}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={routes.platformAdmin.campgroundEdit(campground.id)}>
                {t("edit")}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={routes.platformAdmin.campgroundAgeBands(campground.id)}>
                {t("ageBands")}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={routes.platformAdmin.campgroundPetFees(campground.id)}>
                {t("petFees")}
              </Link>
            </Button>
            {campground.active ? (
              <Button asChild>
                <Link href={routes.campgroundDetail(campground.id)}>
                  {t("viewGuestPage")}
                </Link>
              </Button>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <CampgroundCoverAdmin
        campgroundId={campground.id}
        coverPhoto={campground.coverPhoto}
      />
      <CampgroundPhotosAdmin
        campgroundId={campground.id}
        photos={campground.photos}
      />
    </div>
  );
}
