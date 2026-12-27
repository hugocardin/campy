/**
 * Guest display-currency conversion (issue 241).
 *
 * Listing prices, bookings, and checkout source amounts stay in the
 * campground's local currency. Conversion is display-only.
 *
 * Keep {@link SEED_EXCHANGE_RATES} in sync with SQL
 * `public.seed_currency_exchange_rate` and the migration seed rows.
 */

import {
  GUEST_PRICE_CURRENCIES,
  formatCampgroundPricePerNight,
  parseGuestPriceCurrency,
  resolveCampgroundPriceCurrency,
  type FormatCampgroundPriceOptions,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import { countryDefaultCurrency, type CountryCode } from "@/lib/countries";

export const DISPLAY_CURRENCY_COOKIE = "campy_display_currency";

/** Server-set preference. No client code reads this cookie. */
export const DISPLAY_CURRENCY_COOKIE_OPTIONS = {
  path: "/",
  sameSite: "lax" as const,
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  maxAge: 60 * 60 * 24 * 365,
};

export const DISPLAY_CURRENCY_FALLBACK: GuestPriceCurrency = "CAD";

/** Frankfurter/ECB 2026-12-24 seed, USD base. 1 base = rate quote. */
export const SEED_EXCHANGE_RATES: Record<
  GuestPriceCurrency,
  Record<GuestPriceCurrency, number>
> = {
  CAD: { CAD: 1, USD: 0.696185, MXN: 13.879281 },
  USD: { CAD: 1.4364, USD: 1, MXN: 19.9364 },
  MXN: { CAD: 0.072049, USD: 0.05016, MXN: 1 },
};

export type ExchangeRateTable = Record<
  GuestPriceCurrency,
  Record<GuestPriceCurrency, number>
>;

export type ExchangeRateRow = {
  base_currency: string;
  quote_currency: string;
  rate: number | string;
};

const TLD_CURRENCY: Record<string, GuestPriceCurrency> = {
  ca: "CAD",
  us: "USD",
  mx: "MXN",
};

export function cloneSeedExchangeRates(): ExchangeRateTable {
  return {
    CAD: { ...SEED_EXCHANGE_RATES.CAD },
    USD: { ...SEED_EXCHANGE_RATES.USD },
    MXN: { ...SEED_EXCHANGE_RATES.MXN },
  };
}

export function exchangeRatesFromRows(
  rows: readonly ExchangeRateRow[] | null | undefined,
): ExchangeRateTable {
  const table = cloneSeedExchangeRates();
  if (!rows) return table;
  for (const row of rows) {
    const from = parseGuestPriceCurrency(row.base_currency);
    const to = parseGuestPriceCurrency(row.quote_currency);
    const rate = typeof row.rate === "number" ? row.rate : Number(row.rate);
    if (!from || !to || !Number.isFinite(rate) || rate <= 0) continue;
    table[from][to] = rate;
  }
  for (const code of GUEST_PRICE_CURRENCIES) {
    table[code][code] = 1;
  }
  return table;
}

export function lookupExchangeRate(
  from: string | null | undefined,
  to: string | null | undefined,
  rates: ExchangeRateTable = SEED_EXCHANGE_RATES,
): number | null {
  const src = parseGuestPriceCurrency(from);
  const dst = parseGuestPriceCurrency(to);
  if (!src || !dst) return null;
  if (src === dst) return 1;
  const rate = rates[src]?.[dst];
  if (rate != null && Number.isFinite(rate) && rate > 0) return rate;
  const inverse = rates[dst]?.[src];
  if (inverse != null && Number.isFinite(inverse) && inverse > 0) {
    return 1 / inverse;
  }
  return lookupExchangeRate(src, dst, SEED_EXCHANGE_RATES);
}

export function convertCurrencyAmount(
  amount: number | null | undefined,
  from: string | null | undefined,
  to: string | null | undefined,
  rates: ExchangeRateTable = SEED_EXCHANGE_RATES,
): number | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  const src = resolveCampgroundPriceCurrency(from);
  const dst = resolveCampgroundPriceCurrency(to);
  if (src === dst) return amount;
  const rate = lookupExchangeRate(src, dst, rates);
  if (rate == null) return amount;
  return amount * rate;
}

export function currenciesDiffer(
  listing: string | null | undefined,
  display: string | null | undefined,
): boolean {
  return (
    resolveCampgroundPriceCurrency(listing) !==
    resolveCampgroundPriceCurrency(display)
  );
}

export function detectDisplayCurrencyFromHost(
  host: string | null | undefined,
): GuestPriceCurrency | null {
  if (!host) return null;
  const hostname = host.trim().toLowerCase().split(":")[0] ?? "";
  const parts = hostname.split(".").filter(Boolean);
  const tld = parts[parts.length - 1];
  if (!tld) return null;
  return TLD_CURRENCY[tld] ?? null;
}

export function detectDisplayCurrencyFromCountry(
  country: string | null | undefined,
): GuestPriceCurrency | null {
  if (!country) return null;
  const code = country.trim().toUpperCase();
  if (code === "CA" || code === "US" || code === "MX") {
    return countryDefaultCurrency(code as CountryCode);
  }
  return null;
}

/**
 * First-visit default: TLD → geo country header → CAD.
 */
export function detectInitialDisplayCurrency(input: {
  host?: string | null;
  geoCountry?: string | null;
}): GuestPriceCurrency {
  return (
    detectDisplayCurrencyFromHost(input.host) ??
    detectDisplayCurrencyFromCountry(input.geoCountry) ??
    DISPLAY_CURRENCY_FALLBACK
  );
}

export function parseDisplayCurrencyCookie(
  value: string | null | undefined,
): GuestPriceCurrency | undefined {
  return parseGuestPriceCurrency(value);
}

export type FormatGuestBrowsePriceOptions = FormatCampgroundPriceOptions;

/** Search cards / detail: `~` only when converted from another listing currency. */
export function formatGuestBrowsePrice(
  amount: number | null | undefined,
  locale: string,
  listingCurrency: string | null | undefined,
  displayCurrency: string | null | undefined,
  rates: ExchangeRateTable = SEED_EXCHANGE_RATES,
  options?: FormatGuestBrowsePriceOptions,
): string | null {
  const listing = resolveCampgroundPriceCurrency(listingCurrency);
  const display = resolveCampgroundPriceCurrency(displayCurrency);
  const converted = convertCurrencyAmount(amount, listing, display, rates);
  const label = formatCampgroundPricePerNight(
    converted,
    locale,
    display,
    options,
  );
  if (!label) return null;
  return listing === display ? label : `~${label}`;
}

/**
 * Checkout / bookings: exact local amount, plus converted estimate when
 * display currency differs. Matching currencies stay a plain local price.
 */
export type DisplayCurrencySearchRow = {
  priceCurrency: string;
  minPricePerNight?: number | null;
  seasonalRate?: number | null;
};

/**
 * Client/app fallback when the FX search RPCs are not applied yet:
 * filter and price-sort mixed listing currencies in the display currency.
 */
export function applyDisplayCurrencySearchFallback<
  T extends DisplayCurrencySearchRow,
>(
  rows: readonly T[],
  displayCurrency: string,
  rates: ExchangeRateTable,
  options: { maxPrice?: number; sort?: string },
): T[] {
  const display = resolveCampgroundPriceCurrency(displayCurrency);
  const priced = rows.filter((row) => {
    if (options.maxPrice == null) return true;
    const amount = row.seasonalRate ?? row.minPricePerNight;
    const converted = convertCurrencyAmount(
      amount,
      row.priceCurrency,
      display,
      rates,
    );
    return converted != null && converted <= options.maxPrice;
  });
  if (options.sort !== "price" && options.sort !== "price-desc") {
    return priced;
  }
  const direction = options.sort === "price-desc" ? -1 : 1;
  return [...priced].sort((a, b) => {
    const aAmt = convertCurrencyAmount(
      a.seasonalRate ?? a.minPricePerNight,
      a.priceCurrency,
      display,
      rates,
    );
    const bAmt = convertCurrencyAmount(
      b.seasonalRate ?? b.minPricePerNight,
      b.priceCurrency,
      display,
      rates,
    );
    if (aAmt == null && bAmt == null) return 0;
    if (aAmt == null) return 1;
    if (bAmt == null) return -1;
    return (aAmt - bAmt) * direction;
  });
}

export function formatGuestCheckoutPrice(
  amount: number | null | undefined,
  locale: string,
  listingCurrency: string | null | undefined,
  displayCurrency: string | null | undefined,
  rates: ExchangeRateTable = SEED_EXCHANGE_RATES,
  options?: FormatGuestBrowsePriceOptions,
): string | null {
  const listing = resolveCampgroundPriceCurrency(listingCurrency);
  const display = resolveCampgroundPriceCurrency(displayCurrency);
  const local = formatCampgroundPricePerNight(amount, locale, listing, options);
  if (!local) return null;
  if (listing === display) return local;
  const converted = convertCurrencyAmount(amount, listing, display, rates);
  const estimate = formatCampgroundPricePerNight(
    converted,
    locale,
    display,
    options,
  );
  if (!estimate) return local;
  return `${local} (~${estimate})`;
}
