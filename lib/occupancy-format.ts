import { resolveCampgroundPriceCurrency } from "@/lib/campground-price";
import { canadianIntlLocale } from "@/lib/format-locale";

export function formatOccupancyMoney(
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
export function utcDateFromIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d));
}
