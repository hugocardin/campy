import {
  parkOpsCardClass,
  parkOpsCardListClass,
  parkOpsEmptyClass,
  parkOpsTableWrapClass,
} from "@/components/park-ops/park-ops-list";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type {
  CampgroundOccupancySiteRow,
  CampgroundOccupancySummary,
} from "@/data/campgrounds/get-campground-occupancy";
import { formatOccupancyPercent } from "@/lib/campground-occupancy";
import { formatCanadianDateTime } from "@/lib/format-locale";
import {
  formatOccupancyMoney,
  utcDateFromIso,
} from "@/lib/occupancy-format";
import { getLocale, getTranslations } from "next-intl/server";

type Props = {
  summary: CampgroundOccupancySummary;
  sites: CampgroundOccupancySiteRow[];
  firstNight: string;
  lastNight: string;
};

export default async function OccupancyReadout({
  summary,
  sites,
  firstNight,
  lastNight,
}: Props) {
  const t = await getTranslations("sites.occupancy");
  const locale = await getLocale();
  const money = (n: number) => formatOccupancyMoney(n, summary.currency, locale);
  const pct = (rate: number | null) => formatOccupancyPercent(rate, locale);
  const dateLabel = (iso: string) =>
    formatCanadianDateTime(locale, utcDateFromIso(iso), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  const summaryItems = [
    { label: t("siteCount"), value: String(summary.siteCount) },
    { label: t("nightCount"), value: String(summary.nightCount) },
    { label: t("capacity"), value: String(summary.capacitySiteNights) },
    { label: t("booked"), value: String(summary.bookedSiteNights) },
    { label: t("pending"), value: String(summary.pendingSiteNights) },
    { label: t("blocked"), value: String(summary.blockedSiteNights) },
    { label: t("occupancyRate"), value: pct(summary.occupancyRate) },
    { label: t("revenue"), value: money(summary.revenueConfirmed) },
  ];

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("summaryTitle")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("summaryHint", {
            first: dateLabel(firstNight),
            last: dateLabel(lastNight),
          })}
        </p>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {summaryItems.map((item) => (
            <Card key={item.label} className="shadow-sm">
              <CardHeader className="p-4 pb-1">
                <CardTitle className="text-xs font-medium text-muted-foreground">
                  {item.label}
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-1">
                <p className="text-xl font-semibold tabular-nums">{item.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t("formulaNote")}</p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("bySiteTitle")}</h2>
        {sites.length === 0 ? (
          <p className={parkOpsEmptyClass}>{t("noSites")}</p>
        ) : (
          <>
            <ul className={parkOpsCardListClass}>
              {sites.map((row) => (
                <li key={row.siteId} className={parkOpsCardClass}>
                  <div className="flex items-start justify-between gap-3">
                    <p className="font-medium">{row.siteName}</p>
                    <p className="text-sm font-medium tabular-nums">
                      {pct(row.occupancyRate)}
                    </p>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <dt className="text-muted-foreground">{t("colCapacity")}</dt>
                      <dd className="tabular-nums">{row.capacityNights}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("colBooked")}</dt>
                      <dd className="tabular-nums">{row.bookedSiteNights}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("colPending")}</dt>
                      <dd className="tabular-nums">{row.pendingSiteNights}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("colBlocked")}</dt>
                      <dd className="tabular-nums">{row.blockedSiteNights}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-muted-foreground">{t("colRevenue")}</dt>
                      <dd className="tabular-nums">
                        {money(row.revenueConfirmed)}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>

            <div className={parkOpsTableWrapClass}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left">
                    <th className="px-3 py-2 font-medium text-muted-foreground">
                      {t("colSite")}
                    </th>
                    <th className="px-3 py-2 font-medium tabular-nums text-muted-foreground">
                      {t("colCapacity")}
                    </th>
                    <th className="px-3 py-2 font-medium tabular-nums text-muted-foreground">
                      {t("colBooked")}
                    </th>
                    <th className="px-3 py-2 font-medium tabular-nums text-muted-foreground">
                      {t("colPending")}
                    </th>
                    <th className="px-3 py-2 font-medium tabular-nums text-muted-foreground">
                      {t("colBlocked")}
                    </th>
                    <th className="px-3 py-2 font-medium tabular-nums text-muted-foreground">
                      {t("colRate")}
                    </th>
                    <th className="px-3 py-2 font-medium tabular-nums text-muted-foreground">
                      {t("colRevenue")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sites.map((row) => (
                    <tr key={row.siteId} className="border-b border-border/60 last:border-0">
                      <td className="px-3 py-2">{row.siteName}</td>
                      <td className="px-3 py-2 tabular-nums">
                        {row.capacityNights}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {row.bookedSiteNights}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {row.pendingSiteNights}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {row.blockedSiteNights}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {pct(row.occupancyRate)}
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {money(row.revenueConfirmed)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
