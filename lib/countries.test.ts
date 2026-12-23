import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COUNTRIES,
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  assertCountryConfigIntegrity,
  countryDefaultCurrency,
  countryForRegionCode,
  countryNameLocaleFromUi,
  getCountryConfig,
  isValidPostalCode,
  isValidRegion,
  listCountrySubdivisions,
  listingMapView,
  normalizePostalCode,
  parseCountryCode,
  postalLabel,
  regionDisplayName,
  regionLabel,
  resolveRegionCode,
} from "./countries";

describe("country config lookup", () => {
  it("defines CA, US, and MX with default currencies and labels", () => {
    assert.deepEqual([...COUNTRY_CODES], ["CA", "US", "MX"]);
    assert.equal(DEFAULT_COUNTRY_CODE, "CA");
    assert.equal(getCountryConfig("CA")?.defaultCurrency, "CAD");
    assert.equal(getCountryConfig("US")?.defaultCurrency, "USD");
    assert.equal(getCountryConfig("MX")?.defaultCurrency, "MXN");
    assert.equal(countryDefaultCurrency("Canada"), "CAD");
    assert.equal(regionLabel("CA", "en"), "Province");
    assert.equal(regionLabel("US", "en"), "State");
    assert.equal(regionLabel("MX", "es"), "Estado");
    assert.equal(postalLabel("CA", "fr"), "Code postal");
    assert.equal(postalLabel("US", "en"), "ZIP code");
    assert.equal(postalLabel("MX", "es"), "Código postal");
    assert.equal(getCountryConfig("MX")?.names.es, "México");
    assert.equal(getCountryConfig("US")?.names.fr, "États-Unis");
  });

  it("parses ISO codes and localized aliases", () => {
    assert.equal(parseCountryCode("ca"), "CA");
    assert.equal(parseCountryCode("Canada"), "CA");
    assert.equal(parseCountryCode("Canadá"), "CA");
    assert.equal(parseCountryCode("United States"), "US");
    assert.equal(parseCountryCode("États-Unis"), "US");
    assert.equal(parseCountryCode("USA"), "US");
    assert.equal(parseCountryCode("México"), "MX");
    assert.equal(parseCountryCode("Mexique"), "MX");
    assert.equal(parseCountryCode(""), null);
    assert.equal(parseCountryCode("FR"), null);
    assert.equal(parseCountryCode("%"), null);
  });

  it("lists subdivisions from config without country conditionals", () => {
    assert.equal(listCountrySubdivisions("CA").length, 13);
    assert.equal(listCountrySubdivisions("US").length, 51);
    assert.equal(listCountrySubdivisions("MX").length, 32);
    assert.ok(listCountrySubdivisions("CA").some((sub) => sub.code === "QC"));
    assert.ok(listCountrySubdivisions("US").some((sub) => sub.code === "WA"));
    assert.ok(listCountrySubdivisions("MX").some((sub) => sub.code === "JAL"));
    assert.deepEqual(listCountrySubdivisions("ZZ"), []);
  });

  it("keeps alias maps collision-free", () => {
    assert.doesNotThrow(() => assertCountryConfigIntegrity());
  });
});

describe("region validation", () => {
  it("accepts CA codes and aliases", () => {
    assert.equal(resolveRegionCode("CA", "QC"), "QC");
    assert.equal(resolveRegionCode("Canada", "Québec"), "QC");
    assert.equal(resolveRegionCode("CA", "British Columbia"), "BC");
    assert.equal(resolveRegionCode("CA", "Colombie-Britannique"), "BC");
    assert.equal(isValidRegion("CA", "TX"), false);
    assert.equal(resolveRegionCode("CA", "California"), null);
  });

  it("accepts US codes and aliases, including California vs country CA", () => {
    assert.equal(resolveRegionCode("US", "CA"), "CA");
    assert.equal(resolveRegionCode("US", "California"), "CA");
    assert.equal(resolveRegionCode("United States", "Washington"), "WA");
    assert.equal(resolveRegionCode("US", "District of Columbia"), "DC");
    assert.equal(isValidRegion("US", "BC"), false);
    assert.equal(resolveRegionCode("US", "QC"), null);
  });

  it("accepts MX codes and aliases", () => {
    assert.equal(resolveRegionCode("MX", "JAL"), "JAL");
    assert.equal(resolveRegionCode("México", "Jalisco"), "JAL");
    assert.equal(resolveRegionCode("MX", "Ciudad de México"), "CMX");
    assert.equal(resolveRegionCode("MX", "CDMX"), "CMX");
    assert.equal(resolveRegionCode("MX", "Nuevo León"), "NLE");
    assert.equal(isValidRegion("MX", "BC"), false);
    assert.equal(resolveRegionCode("MX", "Texas"), null);
  });

  it("resolves México/Mexico to Estado de México, and Mexico City by city aliases", () => {
    assert.equal(resolveRegionCode("MX", "México"), "MEX");
    assert.equal(resolveRegionCode("MX", "Mexico"), "MEX");
    assert.equal(resolveRegionCode("MX", "Estado de México"), "MEX");
    assert.equal(resolveRegionCode("MX", "Ciudad de México"), "CMX");
    assert.equal(resolveRegionCode("MX", "Mexico City"), "CMX");
    assert.equal(resolveRegionCode("MX", "CDMX"), "CMX");
    assert.equal(resolveRegionCode("MX", "CMX"), "CMX");
    assert.equal(resolveRegionCode("MX", "Ville de Mexico"), "CMX");
    assert.equal(
      listCountrySubdivisions("MX").find((sub) => sub.code === "CMX")?.names.fr,
      "Ville de Mexico",
    );
  });

  it("rejects empty, unknown, and malicious values", () => {
    assert.equal(resolveRegionCode("CA", ""), null);
    assert.equal(resolveRegionCode("CA", "%"), null);
    assert.equal(resolveRegionCode("US", 'a",b.eq.c'), null);
    assert.equal(resolveRegionCode("ZZ", "QC"), null);
  });
});

describe("postal-code validation", () => {
  it("normalizes and accepts Canadian postal codes", () => {
    assert.equal(normalizePostalCode("CA", "v6b1a1"), "V6B 1A1");
    assert.equal(normalizePostalCode("CA", "V6B 1A1"), "V6B 1A1");
    assert.equal(isValidPostalCode("Canada", "H0H 0H0"), true);
    assert.equal(isValidPostalCode("CA", "D6B 1A1"), false);
    assert.equal(isValidPostalCode("CA", "98101"), false);
  });

  it("normalizes and accepts US ZIP and ZIP+4", () => {
    assert.equal(normalizePostalCode("US", "98101"), "98101");
    assert.equal(normalizePostalCode("US", "98101-1234"), "98101-1234");
    assert.equal(isValidPostalCode("USA", "981011234"), true);
    assert.equal(isValidPostalCode("US", "9810"), false);
    assert.equal(isValidPostalCode("US", "V6B 1A1"), false);
  });

  it("accepts 5-digit Mexican postal codes", () => {
    assert.equal(normalizePostalCode("MX", "06000"), "06000");
    assert.equal(isValidPostalCode("México", "44100"), true);
    assert.equal(isValidPostalCode("MX", "0600"), false);
    assert.equal(isValidPostalCode("MX", "060000"), false);
  });

  it("rejects postal codes for the wrong country", () => {
    assert.equal(isValidPostalCode("CA", "06000"), false);
    assert.equal(isValidPostalCode("MX", "V6B 1A1"), false);
    assert.equal(isValidPostalCode("US", ""), false);
  });

  it("returns null for invalid codes and does not strip embedded letters or punctuation", () => {
    assert.equal(normalizePostalCode("CA", "D6B 1A1"), null);
    assert.equal(normalizePostalCode("CA", "123456"), null);
    assert.equal(normalizePostalCode("CA", "V6B---1A1!!!"), null);
    assert.equal(isValidPostalCode("CA", "V6B---1A1!!!"), false);
    assert.equal(normalizePostalCode("US", "abc98101xyz"), null);
    assert.equal(normalizePostalCode("US", "98-101"), null);
    assert.equal(isValidPostalCode("US", "abc98101xyz"), false);
    assert.equal(normalizePostalCode("MX", "foo06000bar"), null);
    assert.equal(isValidPostalCode("MX", "foo06000bar"), false);
    assert.equal(normalizePostalCode("CA", "V6B-1A1"), "V6B 1A1");
  });
});

describe("UI locale and region display helpers", () => {
  it("maps UI locales and formats region names from config", () => {
    assert.equal(countryNameLocaleFromUi("fr-CA"), "fr");
    assert.equal(countryNameLocaleFromUi("en"), "en");
    assert.equal(countryForRegionCode("WA"), "US");
    assert.equal(countryForRegionCode("BCS"), "MX");
    assert.equal(countryForRegionCode("BC"), "CA");
    assert.equal(regionDisplayName("US", "WA", "fr"), "Washington");
    assert.equal(regionDisplayName("CA", "BC", "fr"), "Colombie-Britannique");
    assert.equal(regionDisplayName("MX", "CMX", "fr"), "Ville de Mexico");
  });
});

describe("listing map view", () => {
  it("uses a country map default and a multi-country center otherwise", () => {
    assert.deepEqual(listingMapView("US"), COUNTRIES.US.map);
    assert.deepEqual(listingMapView("MX"), COUNTRIES.MX.map);
    const all = listingMapView();
    assert.equal(all.zoom, 3);
    assert.notEqual(all.center.lat, COUNTRIES.CA.map.center.lat);
    assert.notEqual(all.center.lng, COUNTRIES.CA.map.center.lng);
  });
});

describe("config examples match validators", () => {
  it("treats each country postal example as valid", () => {
    for (const code of COUNTRY_CODES) {
      assert.equal(
        isValidPostalCode(code, COUNTRIES[code].postal.example),
        true,
        `${code} example ${COUNTRIES[code].postal.example}`,
      );
    }
  });
});
