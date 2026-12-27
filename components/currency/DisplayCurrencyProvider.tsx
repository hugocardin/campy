"use client";

import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import {
  SEED_EXCHANGE_RATES,
  formatGuestBrowsePrice,
  formatGuestCheckoutPrice,
  type ExchangeRateTable,
  type FormatGuestBrowsePriceOptions,
} from "@/lib/currency-exchange";

type DisplayCurrencyContextValue = {
  currency: GuestPriceCurrency;
  rates: ExchangeRateTable;
  formatBrowse: (
    amount: number | null | undefined,
    locale: string,
    listingCurrency: string | null | undefined,
    options?: FormatGuestBrowsePriceOptions,
  ) => string | null;
  formatCheckout: (
    amount: number | null | undefined,
    locale: string,
    listingCurrency: string | null | undefined,
    options?: FormatGuestBrowsePriceOptions,
  ) => string | null;
};

const DisplayCurrencyContext = createContext<DisplayCurrencyContextValue>({
  currency: "CAD",
  rates: SEED_EXCHANGE_RATES,
  formatBrowse: (amount, locale, listing, options) =>
    formatGuestBrowsePrice(amount, locale, listing, "CAD", SEED_EXCHANGE_RATES, options),
  formatCheckout: (amount, locale, listing, options) =>
    formatGuestCheckoutPrice(amount, locale, listing, "CAD", SEED_EXCHANGE_RATES, options),
});

export function DisplayCurrencyProvider({
  currency,
  rates,
  children,
}: {
  currency: GuestPriceCurrency;
  rates: ExchangeRateTable;
  children: ReactNode;
}) {
  const value = useMemo<DisplayCurrencyContextValue>(
    () => ({
      currency,
      rates,
      formatBrowse: (amount, locale, listing, options) =>
        formatGuestBrowsePrice(
          amount,
          locale,
          listing,
          currency,
          rates,
          options,
        ),
      formatCheckout: (amount, locale, listing, options) =>
        formatGuestCheckoutPrice(
          amount,
          locale,
          listing,
          currency,
          rates,
          options,
        ),
    }),
    [currency, rates],
  );

  return (
    <DisplayCurrencyContext.Provider value={value}>
      {children}
    </DisplayCurrencyContext.Provider>
  );
}

export function useDisplayCurrency(): DisplayCurrencyContextValue {
  return useContext(DisplayCurrencyContext);
}
