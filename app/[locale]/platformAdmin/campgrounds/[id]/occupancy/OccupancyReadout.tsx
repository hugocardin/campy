import type {
  CampgroundOccupancySiteRow,
  CampgroundOccupancySummary,
} from "@/data/campgrounds/get-campground-occupancy";
import { formatOccupancyPercent } from "@/lib/campground-occupancy";
import { resolveCampgroundPriceCurrency } from "@/lib/campground-price";
import {
  canadianIntlLocale,
  formatCanadianDateTime,
} from "@/lib/format-locale";
import { getLocale, getTranslations } from "next-intl/server";

type Props = {
  summary: CampgroundOccupancySummary;
  sites: CampgroundOccupancySiteRow[];
  firstNight: string;
  lastNight: string;
};

function formatMoney(
  amount: number,
  currency: string,
  locale: string,
): string {
  const code = resolveCampgroundPriceCurrency(currency);
  return new Intl.NumberFormat(canadianIntlLocale(locale), {
    style: "currency",
    currency: code,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/** Interpret YYYY-MM-DD as a UTC calendar date for locale display. */
function utcDateFromIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}

export default async function OccupancyReadout({
  summary,
  sites,
  firstNight,
  lastNight,
}: Props) {
  const t = await getTranslations("sites.occupancy");
  const locale = await getLocale();
  const money = (n: number) => formatMoney(n, summary.currency, locale);
  const pct = (rate: number | null) => formatOccupancyPercent(rate, locale);
  const dateLabel = (iso: string) =>
    formatCanadianDateTime(locale, utcDateFromIso(iso), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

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
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-sm">
          <div>
            <dt className="text-muted-foreground">{t("siteCount")}</dt>
            <dd className="font-medium tabular-nums">{summary.siteCount}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("nightCount")}</dt>
            <dd className="font-medium tabular-nums">{summary.nightCount}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("capacity")}</dt>
            <dd className="font-medium tabular-nums">
              {summary.capacitySiteNights}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("booked")}</dt>
            <dd className="font-medium tabular-nums">
              {summary.bookedSiteNights}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("pending")}</dt>
            <dd className="font-medium tabular-nums">
              {summary.pendingSiteNights}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("blocked")}</dt>
            <dd className="font-medium tabular-nums">
              {summary.blockedSiteNights}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("occupancyRate")}</dt>
            <dd className="font-medium tabular-nums">
              {pct(summary.occupancyRate)}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("revenue")}</dt>
            <dd className="font-medium tabular-nums">
              {money(summary.revenueConfirmed)}
            </dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">{t("formulaNote")}</p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t("bySiteTitle")}</h2>
        {sites.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noSites")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm border-collapse">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-2 pr-3 font-medium">{t("colSite")}</th>
                  <th className="py-2 pr-3 font-medium tabular-nums">
                    {t("colCapacity")}
                  </th>
                  <th className="py-2 pr-3 font-medium tabular-nums">
                    {t("colBooked")}
                  </th>
                  <th className="py-2 pr-3 font-medium tabular-nums">
                    {t("colPending")}
                  </th>
                  <th className="py-2 pr-3 font-medium tabular-nums">
                    {t("colBlocked")}
                  </th>
                  <th className="py-2 pr-3 font-medium tabular-nums">
                    {t("colRate")}
                  </th>
                  <th className="py-2 font-medium tabular-nums">
                    {t("colRevenue")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sites.map((row) => (
                  <tr key={row.siteId} className="border-b border-border/60">
                    <td className="py-2 pr-3">{row.siteName}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {row.capacityNights}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {row.bookedSiteNights}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {row.pendingSiteNights}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {row.blockedSiteNights}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {pct(row.occupancyRate)}
                    </td>
                    <td className="py-2 tabular-nums">
                      {money(row.revenueConfirmed)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
