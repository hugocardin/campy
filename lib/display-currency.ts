import "server-only";

import { cookies, headers } from "next/headers";
import {
  DISPLAY_CURRENCY_COOKIE,
  detectInitialDisplayCurrency,
  exchangeRatesFromRows,
  parseDisplayCurrencyCookie,
  type ExchangeRateTable,
} from "@/lib/currency-exchange";
import { parseGuestPriceCurrency, type GuestPriceCurrency } from "@/lib/campground-price";
import { isMissingProfilesColumn } from "@/lib/notification-preferences";
import { createClient } from "@/lib/supabase/server";

export type DisplayCurrencyState = {
  currency: GuestPriceCurrency;
  rates: ExchangeRateTable;
  ratesFromCache: boolean;
};

function requestHost(headerStore: Headers): string | null {
  return (
    headerStore.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    headerStore.get("host")?.trim() ||
    null
  );
}

export async function loadExchangeRates(): Promise<{
  rates: ExchangeRateTable;
  fromCache: boolean;
}> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("currency_exchange_rates")
      .select("base_currency, quote_currency, rate");
    if (error || !data) {
      return { rates: exchangeRatesFromRows(null), fromCache: false };
    }
    return { rates: exchangeRatesFromRows(data), fromCache: true };
  } catch {
    return { rates: exchangeRatesFromRows(null), fromCache: false };
  }
}

async function readProfilePreferredCurrency(): Promise<
  GuestPriceCurrency | undefined
> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return undefined;
    const query = await supabase
      .from("profiles")
      .select("preferred_currency")
      .eq("id", user.id)
      .maybeSingle();
    if (query.error) {
      if (isMissingProfilesColumn(query.error, "preferred_currency")) {
        return undefined;
      }
      return undefined;
    }
    return parseGuestPriceCurrency(
      (query.data as { preferred_currency?: string | null } | null)
        ?.preferred_currency,
    );
  } catch {
    return undefined;
  }
}

export async function resolveDisplayCurrency(): Promise<GuestPriceCurrency> {
  const profile = await readProfilePreferredCurrency();
  if (profile) return profile;

  const cookieStore = await cookies();
  const fromCookie = parseDisplayCurrencyCookie(
    cookieStore.get(DISPLAY_CURRENCY_COOKIE)?.value,
  );
  if (fromCookie) return fromCookie;

  const headerStore = await headers();
  return detectInitialDisplayCurrency({
    host: requestHost(headerStore),
    geoCountry: headerStore.get("x-vercel-ip-country"),
  });
}

export async function loadDisplayCurrencyState(): Promise<DisplayCurrencyState> {
  const [currency, rateState] = await Promise.all([
    resolveDisplayCurrency(),
    loadExchangeRates(),
  ]);
  return {
    currency,
    rates: rateState.rates,
    ratesFromCache: rateState.fromCache,
  };
}

export async function seedPreferredCurrencyIfUnset(
  currency: GuestPriceCurrency,
): Promise<void> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    const current = await supabase
      .from("profiles")
      .select("preferred_currency")
      .eq("id", user.id)
      .maybeSingle();
    if (current.error) return;
    const stored = parseGuestPriceCurrency(
      (current.data as { preferred_currency?: string | null } | null)
        ?.preferred_currency,
    );
    if (stored) return;
    await supabase
      .from("profiles")
      .update({ preferred_currency: currency })
      .eq("id", user.id);
  } catch {
    // Column missing until the coordinator applies the migration.
  }
}
