import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canadianIntlLocale,
  formatCanadianDateTime,
} from "./format-locale";

describe("canadianIntlLocale", () => {
  it("keeps English and French on Canadian tags", () => {
    assert.equal(canadianIntlLocale("en"), "en-CA");
    assert.equal(canadianIntlLocale("fr"), "fr-CA");
    assert.equal(canadianIntlLocale("fr-CA"), "fr-CA");
  });

  it("maps Spanish UI locales onto es-419", () => {
    assert.equal(canadianIntlLocale("es"), "es-419");
    assert.equal(canadianIntlLocale("es-MX"), "es-419");
  });
});

describe("Spanish date, number, and currency formatting", () => {
  const day = new Date(Date.UTC(2026, 6, 10));

  it("formats a UTC calendar date in Spanish", () => {
    assert.equal(
      formatCanadianDateTime("es", day, {
        dateStyle: "long",
        timeZone: "UTC",
      }),
      "10 de julio de 2026",
    );
  });

  it("uses Latin American Spanish grouping, decimal point, and CAD currency", () => {
    assert.equal(
      new Intl.NumberFormat(canadianIntlLocale("es")).format(1234.5),
      "1,234.5",
    );
    const cad = new Intl.NumberFormat(canadianIntlLocale("es"), {
      style: "currency",
      currency: "CAD",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(48);
    assert.match(cad, /CAD/);
    assert.match(cad, /48/);
    assert.doesNotMatch(cad, /48,/);
  });
});
