import {
  GUEST_PRICE_CURRENCIES,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  cloneSeedExchangeRates,
  type ExchangeRateTable,
} from "@/lib/currency-exchange";

const FRANKFURTER_LATEST =
  "https://api.frankfurter.dev/v1/latest?from=USD&to=CAD,MXN";

type FrankfurterLatest = {
  date?: string;
  rates?: { CAD?: number; MXN?: number };
};

export type RefreshExchangeRatesResult = {
  refreshed: boolean;
  rateDate: string | null;
  source: "frankfurter" | "fallback";
  rates: ExchangeRateTable;
};

function crossRatesFromUsd(usdCad: number, usdMxn: number): ExchangeRateTable {
  const table = cloneSeedExchangeRates();
  table.USD.CAD = usdCad;
  table.USD.MXN = usdMxn;
  table.CAD.USD = 1 / usdCad;
  table.MXN.USD = 1 / usdMxn;
  table.CAD.MXN = usdMxn / usdCad;
  table.MXN.CAD = usdCad / usdMxn;
  for (const code of GUEST_PRICE_CURRENCIES) {
    table[code][code] = 1;
  }
  return table;
}

export function flattenExchangeRates(
  rates: ExchangeRateTable,
  rateDate: string,
  source: "frankfurter" | "fallback",
): Array<{
  base_currency: GuestPriceCurrency;
  quote_currency: GuestPriceCurrency;
  rate: number;
  rate_date: string;
  source: "frankfurter" | "fallback";
}> {
  const rows = [];
  for (const from of GUEST_PRICE_CURRENCIES) {
    for (const to of GUEST_PRICE_CURRENCIES) {
      rows.push({
        base_currency: from,
        quote_currency: to,
        rate: rates[from][to],
        rate_date: rateDate,
        source,
      });
    }
  }
  return rows;
}

export async function fetchFrankfurterRates(
  fetchImpl: typeof fetch = fetch,
): Promise<{ rates: ExchangeRateTable; rateDate: string } | null> {
  try {
    const response = await fetchImpl(FRANKFURTER_LATEST, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as FrankfurterLatest;
    const cad = body.rates?.CAD;
    const mxn = body.rates?.MXN;
    if (
      typeof cad !== "number" ||
      typeof mxn !== "number" ||
      !Number.isFinite(cad) ||
      !Number.isFinite(mxn) ||
      !(cad > 0) ||
      !(mxn > 0)
    ) {
      return null;
    }
    const rateDate =
      typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
        ? body.date
        : new Date().toISOString().slice(0, 10);
    return {
      rates: crossRatesFromUsd(cad, mxn),
      rateDate,
    };
  } catch {
    return null;
  }
}
