import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SEED_EXCHANGE_RATES,
  convertCurrencyAmount,
  detectDisplayCurrencyFromCountry,
  detectDisplayCurrencyFromHost,
  detectInitialDisplayCurrency,
  exchangeRatesFromRows,
  applyDisplayCurrencySearchFallback,
  formatGuestBrowsePrice,
  formatGuestCheckoutPrice,
  lookupExchangeRate,
} from "./currency-exchange";

describe("detectInitialDisplayCurrency", () => {
  it("prefers country TLD over geo and CAD fallback", () => {
    assert.equal(detectDisplayCurrencyFromHost("campy.ca"), "CAD");
    assert.equal(detectDisplayCurrencyFromHost("www.campy.mx:443"), "MXN");
    assert.equal(detectDisplayCurrencyFromHost("campy.us"), "USD");
    assert.equal(detectDisplayCurrencyFromHost("localhost"), null);
    assert.equal(detectDisplayCurrencyFromCountry("MX"), "MXN");
    assert.equal(
      detectInitialDisplayCurrency({ host: "localhost", geoCountry: "US" }),
      "USD",
    );
    assert.equal(
      detectInitialDisplayCurrency({ host: "campy.ca", geoCountry: "MX" }),
      "CAD",
    );
    assert.equal(detectInitialDisplayCurrency({ host: "localhost" }), "CAD");
  });
});

describe("convertCurrencyAmount", () => {
  it("returns the same amount when currencies match", () => {
    assert.equal(convertCurrencyAmount(50, "CAD", "CAD"), 50);
  });

  it("converts with seeded rates and inverts when needed", () => {
    const usd = convertCurrencyAmount(143.64, "CAD", "USD");
    assert.ok(usd != null);
    assert.equal(Math.round(usd * 100) / 100, 100);
    const cad = convertCurrencyAmount(100, "USD", "CAD");
    assert.ok(cad != null);
    assert.equal(Math.round(cad * 100) / 100, 143.64);
    assert.equal(lookupExchangeRate("CAD", "CAD"), 1);
  });

  it("falls back to seed rates when a table row is missing or invalid", () => {
    const table = exchangeRatesFromRows([
      { base_currency: "USD", quote_currency: "CAD", rate: 1.5 },
      { base_currency: "USD", quote_currency: "MXN", rate: "nope" },
    ]);
    assert.equal(table.USD.CAD, 1.5);
    assert.equal(table.USD.MXN, SEED_EXCHANGE_RATES.USD.MXN);
    assert.equal(convertCurrencyAmount(10, "USD", "CAD", table), 15);
  });
});

describe("guest price formatting", () => {
  it("uses a tilde only when browse currency differs", () => {
    assert.equal(
      formatGuestBrowsePrice(40, "en", "CAD", "CAD", SEED_EXCHANGE_RATES, {
        currencyDisplay: "narrowSymbol",
      }),
      "$40",
    );
    const converted = formatGuestBrowsePrice(
      40,
      "en",
      "USD",
      "CAD",
      SEED_EXCHANGE_RATES,
      { currencyDisplay: "narrowSymbol" },
    );
    assert.ok(converted?.startsWith("~$"));
    assert.notEqual(converted, "$40");
  });

  it("shows local plus estimate at checkout only when currencies differ", () => {
    assert.equal(
      formatGuestCheckoutPrice(1800, "en", "MXN", "MXN", SEED_EXCHANGE_RATES, {
        fractionDigits: 2,
      })?.includes("~"),
      false,
    );
    const mixed = formatGuestCheckoutPrice(
      1800,
      "en",
      "MXN",
      "CAD",
      SEED_EXCHANGE_RATES,
      { fractionDigits: 2 },
    );
    assert.ok(mixed?.includes("(~"));
    assert.ok(mixed?.startsWith("MX"));
  });
});

describe("applyDisplayCurrencySearchFallback", () => {
  it("filters and sorts mixed listing currencies in the display currency", () => {
    const rows = [
      { id: "cad", priceCurrency: "CAD", minPricePerNight: 50 },
      { id: "usd", priceCurrency: "USD", minPricePerNight: 40 },
      { id: "mxn", priceCurrency: "MXN", minPricePerNight: 1800 },
    ];
    const filtered = applyDisplayCurrencySearchFallback(
      rows,
      "CAD",
      SEED_EXCHANGE_RATES,
      { maxPrice: 60, sort: "price" },
    );
    assert.deepEqual(
      filtered.map((row) => row.id),
      ["cad", "usd"],
    );
    const sorted = applyDisplayCurrencySearchFallback(
      rows,
      "CAD",
      SEED_EXCHANGE_RATES,
      { sort: "price" },
    );
    assert.deepEqual(
      sorted.map((row) => row.id),
      ["cad", "usd", "mxn"],
    );
  });
});
