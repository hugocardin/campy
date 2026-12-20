import { BackHeader } from "@/components/layout/back-header";
import { getCampgroundOccupancy } from "@/data/campgrounds/get-campground-occupancy";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { Link, redirect } from "@/i18n/navigation";
import {
  OCCUPANCY_PARSE_REASON_MESSAGE_KEY,
  OCCUPANCY_QUERY_FROM,
  OCCUPANCY_QUERY_LAST_NIGHT,
  resolveOccupancyRangeFromSearchParams,
} from "@/lib/campground-occupancy";
import { resolveParkTimeZone } from "@/lib/park-timezone";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";
import OccupancyRangeForm from "./OccupancyRangeForm";
import OccupancyReadout from "./OccupancyReadout";

const PAGE_NAMESPACE = "sites.AdminCampgroundOccupancyPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.campgroundOccupancy(id));
}

type OccupancySearchParams = Record<
  string,
  string | string[] | undefined
>;

function firstSearchParam(
  value: string | string[] | undefined,
): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default async function CampgroundOccupancyPage({
  params: paramsPromise,
  searchParams: searchParamsPromise,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<OccupancySearchParams>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const to = await getTranslations("sites.occupancy");
  const params = await paramsPromise;
  const searchParams = await searchParamsPromise;

  const campgroundResult = await getCampgroundAdminById(params.id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data;
  // TODO(#143): pass campgrounds.timezone once the column exists (+ DB check).
  // Until then, intentional operator fallback America/Toronto (Eastern Canada).
  const occupancyTimeZone = resolveParkTimeZone(null);
  const pageDescription = t("pageHeader.description", {
    timeZone: occupancyTimeZone,
  });
  const rangeResult = resolveOccupancyRangeFromSearchParams(
    {
      from: searchParams[OCCUPANCY_QUERY_FROM],
      lastNight: searchParams[OCCUPANCY_QUERY_LAST_NIGHT],
    },
    { timeZone: occupancyTimeZone },
  );

  if (!rangeResult.ok) {
    const errorKey = OCCUPANCY_PARSE_REASON_MESSAGE_KEY[rangeResult.reason];
    return (
      <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8 space-y-6">
        <BackHeader
          title={t("pageHeader.title", { name: campground.name })}
          description={pageDescription}
          backTo={routes.platformAdmin.campgroundView(params.id)}
        />
        <p className="text-destructive">{to(`errors.${errorKey}`)}</p>
        <OccupancyRangeForm
          from={firstSearchParam(searchParams[OCCUPANCY_QUERY_FROM])}
          lastNight={firstSearchParam(
            searchParams[OCCUPANCY_QUERY_LAST_NIGHT],
          )}
        />
        <Link
          href={routes.platformAdmin.campgroundView(params.id)}
          className="text-sm underline underline-offset-2"
        >
          {to("loadErrorBack")}
        </Link>
      </div>
    );
  }

  const occupancyResult = await getCampgroundOccupancy(
    params.id,
    rangeResult,
    campground.currency,
  );

  if (!occupancyResult.success) {
    return (
      <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8 space-y-6">
        <BackHeader
          title={t("pageHeader.title", { name: campground.name })}
          description={pageDescription}
          backTo={routes.platformAdmin.campgroundView(params.id)}
        />
        <p className="text-destructive">{to("loadError")}</p>
        <Link
          href={routes.platformAdmin.campgroundView(params.id)}
          className="text-sm underline underline-offset-2"
        >
          {to("loadErrorBack")}
        </Link>
      </div>
    );
  }

  const { summary, sites, range } = occupancyResult.data;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8 space-y-8">
      <BackHeader
        title={t("pageHeader.title", { name: campground.name })}
        description={pageDescription}
        backTo={routes.platformAdmin.campgroundView(params.id)}
      />

      <OccupancyRangeForm from={range.from} lastNight={range.lastNight} />

      <OccupancyReadout
        summary={summary}
        sites={sites}
        firstNight={range.from}
        lastNight={range.lastNight}
      />
    </div>
  );
}
