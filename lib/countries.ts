/**
 * Central country config for Campy listings (issue 194 slice 1).
 *
 * CA / US / MX metadata lives here: localized names, default currency,
 * region and postal labels, subdivision lists, and validation helpers.
 * Callers look up a country and read config fields — do not scatter
 * `if (country === ...)` checks through booking or UI.
 *
 * Keep SQL helpers in the matching migration in sync (pinned by tests):
 * `normalize_listing_country`, `normalize_listing_region`,
 * `normalize_listing_postal`.
 */

import type { GuestPriceCurrency } from "@/lib/campground-price";

export const COUNTRY_CODES = ["CA", "US", "MX"] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

export const COUNTRY_NAME_LOCALES = ["en", "fr", "es"] as const;
export type CountryNameLocale = (typeof COUNTRY_NAME_LOCALES)[number];

export type LocalizedText = Record<CountryNameLocale, string>;

export type CountrySubdivision = {
  /** Canonical subdivision code stored on `campgrounds.province`. */
  code: string;
  names: LocalizedText;
  /** Extra spellings accepted by {@link resolveRegionCode} (code + names always included). */
  aliases: readonly string[];
};

export type CountryPostalConfig = {
  labels: LocalizedText;
  /**
   * Anchored pattern applied to {@link normalizePostalCode} output.
   * Source is stored so SQL pins can compare the same expression.
   */
  patternSource: string;
  example: string;
};

export type CountryMapDefaults = {
  center: { lat: number; lng: number };
  zoom: number;
};

export type CountryConfig = {
  code: CountryCode;
  names: LocalizedText;
  aliases: readonly string[];
  defaultCurrency: GuestPriceCurrency;
  regionLabels: LocalizedText;
  postal: CountryPostalConfig;
  subdivisions: readonly CountrySubdivision[];
  map: CountryMapDefaults;
};

/** Existing Canadian catalog default when country is omitted. */
export const DEFAULT_COUNTRY_CODE: CountryCode = "CA";

const COUNTRY_CODE_SET = new Set<string>(COUNTRY_CODES);

function subdivision(
  code: string,
  en: string,
  fr: string,
  es: string,
  extraAliases: readonly string[] = [],
): CountrySubdivision {
  return {
    code,
    names: { en, fr, es },
    aliases: extraAliases,
  };
}

const CA_SUBDIVISIONS: readonly CountrySubdivision[] = [
  subdivision("AB", "Alberta", "Alberta", "Alberta", ["Alta", "Alta."]),
  subdivision("BC", "British Columbia", "Colombie-Britannique", "Columbia Británica", [
    "Colombie Britannique",
    "C.-B.",
    "C.B.",
    "CB",
  ]),
  subdivision("MB", "Manitoba", "Manitoba", "Manitoba", ["Man", "Man."]),
  subdivision("NB", "New Brunswick", "Nouveau-Brunswick", "Nuevo Brunswick", ["N.B."]),
  subdivision("NL", "Newfoundland and Labrador", "Terre-Neuve-et-Labrador", "Terranova y Labrador", [
    "Newfoundland & Labrador",
    "Newfoundland",
    "Terre-Neuve et Labrador",
    "Terre-Neuve",
    "T.-N.-L.",
    "T.N.L.",
    "NF",
    "NFLD",
  ]),
  subdivision("NS", "Nova Scotia", "Nouvelle-Écosse", "Nueva Escocia", [
    "Nouvelle Ecosse",
    "N.S.",
  ]),
  subdivision("NT", "Northwest Territories", "Territoires du Nord-Ouest", "Territorios del Noroeste", [
    "N.W.T.",
    "NWT",
  ]),
  subdivision("NU", "Nunavut", "Nunavut", "Nunavut"),
  subdivision("ON", "Ontario", "Ontario", "Ontario", ["Ont", "Ont."]),
  subdivision("PE", "Prince Edward Island", "Île-du-Prince-Édouard", "Isla del Príncipe Eduardo", [
    "PEI",
    "P.E.I.",
    "Ile-du-Prince-Edouard",
    "Île du Prince-Édouard",
  ]),
  subdivision("QC", "Quebec", "Québec", "Quebec", [
    "Québec",
    "Que.",
    "PQ",
    "P.Q.",
    "Province de Québec",
    "Province de Quebec",
  ]),
  subdivision("SK", "Saskatchewan", "Saskatchewan", "Saskatchewan", ["Sask", "Sask."]),
  subdivision("YT", "Yukon", "Yukon", "Yukón", ["Yukon Territory", "Territoire du Yukon"]),
];

const US_SUBDIVISIONS: readonly CountrySubdivision[] = [
  subdivision("AL", "Alabama", "Alabama", "Alabama"),
  subdivision("AK", "Alaska", "Alaska", "Alaska"),
  subdivision("AZ", "Arizona", "Arizona", "Arizona"),
  subdivision("AR", "Arkansas", "Arkansas", "Arkansas"),
  subdivision("CA", "California", "Californie", "California"),
  subdivision("CO", "Colorado", "Colorado", "Colorado"),
  subdivision("CT", "Connecticut", "Connecticut", "Connecticut"),
  subdivision("DE", "Delaware", "Delaware", "Delaware"),
  subdivision("DC", "District of Columbia", "District de Columbia", "Distrito de Columbia", [
    "Washington DC",
    "Washington D.C.",
    "D.C.",
  ]),
  subdivision("FL", "Florida", "Floride", "Florida"),
  subdivision("GA", "Georgia", "Géorgie", "Georgia"),
  subdivision("HI", "Hawaii", "Hawaï", "Hawái", ["Hawai'i"]),
  subdivision("ID", "Idaho", "Idaho", "Idaho"),
  subdivision("IL", "Illinois", "Illinois", "Illinois"),
  subdivision("IN", "Indiana", "Indiana", "Indiana"),
  subdivision("IA", "Iowa", "Iowa", "Iowa"),
  subdivision("KS", "Kansas", "Kansas", "Kansas"),
  subdivision("KY", "Kentucky", "Kentucky", "Kentucky"),
  subdivision("LA", "Louisiana", "Louisiane", "Luisiana"),
  subdivision("ME", "Maine", "Maine", "Maine"),
  subdivision("MD", "Maryland", "Maryland", "Maryland"),
  subdivision("MA", "Massachusetts", "Massachusetts", "Massachusetts"),
  subdivision("MI", "Michigan", "Michigan", "Míchigan"),
  subdivision("MN", "Minnesota", "Minnesota", "Minnesota"),
  subdivision("MS", "Mississippi", "Mississippi", "Misisipi"),
  subdivision("MO", "Missouri", "Missouri", "Misuri"),
  subdivision("MT", "Montana", "Montana", "Montana"),
  subdivision("NE", "Nebraska", "Nebraska", "Nebraska"),
  subdivision("NV", "Nevada", "Nevada", "Nevada"),
  subdivision("NH", "New Hampshire", "New Hampshire", "Nuevo Hampshire"),
  subdivision("NJ", "New Jersey", "New Jersey", "Nueva Jersey"),
  subdivision("NM", "New Mexico", "Nouveau-Mexique", "Nuevo México"),
  subdivision("NY", "New York", "New York", "Nueva York"),
  subdivision("NC", "North Carolina", "Caroline du Nord", "Carolina del Norte"),
  subdivision("ND", "North Dakota", "Dakota du Nord", "Dakota del Norte"),
  subdivision("OH", "Ohio", "Ohio", "Ohio"),
  subdivision("OK", "Oklahoma", "Oklahoma", "Oklahoma"),
  subdivision("OR", "Oregon", "Oregon", "Oregón"),
  subdivision("PA", "Pennsylvania", "Pennsylvanie", "Pensilvania"),
  subdivision("RI", "Rhode Island", "Rhode Island", "Rhode Island"),
  subdivision("SC", "South Carolina", "Caroline du Sud", "Carolina del Sur"),
  subdivision("SD", "South Dakota", "Dakota du Sud", "Dakota del Sur"),
  subdivision("TN", "Tennessee", "Tennessee", "Tennessee"),
  subdivision("TX", "Texas", "Texas", "Texas"),
  subdivision("UT", "Utah", "Utah", "Utah"),
  subdivision("VT", "Vermont", "Vermont", "Vermont"),
  subdivision("VA", "Virginia", "Virginie", "Virginia"),
  subdivision("WA", "Washington", "Washington", "Washington", ["Washington State"]),
  subdivision("WV", "West Virginia", "Virginie-Occidentale", "Virginia Occidental"),
  subdivision("WI", "Wisconsin", "Wisconsin", "Wisconsin"),
  subdivision("WY", "Wyoming", "Wyoming", "Wyoming"),
];

const MX_SUBDIVISIONS: readonly CountrySubdivision[] = [
  subdivision("AGU", "Aguascalientes", "Aguascalientes", "Aguascalientes"),
  subdivision("BCN", "Baja California", "Basse-Californie", "Baja California"),
  subdivision("BCS", "Baja California Sur", "Basse-Californie du Sud", "Baja California Sur"),
  subdivision("CAM", "Campeche", "Campêche", "Campeche"),
  subdivision("CHP", "Chiapas", "Chiapas", "Chiapas"),
  subdivision("CHH", "Chihuahua", "Chihuahua", "Chihuahua"),
  subdivision("CMX", "Mexico City", "Ville de Mexico", "Ciudad de México", [
    "CDMX",
    "Distrito Federal",
    "DF",
    "Ciudad de Mexico",
  ]),
  subdivision("COA", "Coahuila", "Coahuila", "Coahuila", ["Coahuila de Zaragoza"]),
  subdivision("COL", "Colima", "Colima", "Colima"),
  subdivision("DUR", "Durango", "Durango", "Durango"),
  subdivision("GUA", "Guanajuato", "Guanajuato", "Guanajuato"),
  subdivision("GRO", "Guerrero", "Guerrero", "Guerrero"),
  subdivision("HID", "Hidalgo", "Hidalgo", "Hidalgo"),
  subdivision("JAL", "Jalisco", "Jalisco", "Jalisco"),
  subdivision("MEX", "Mexico State", "État de Mexico", "Estado de México", [
    "Edomex",
    "Estado de Mexico",
    "México",
    "Mexico",
  ]),
  subdivision("MIC", "Michoacán", "Michoacán", "Michoacán", [
    "Michoacan",
    "Michoacán de Ocampo",
  ]),
  subdivision("MOR", "Morelos", "Morelos", "Morelos"),
  subdivision("NAY", "Nayarit", "Nayarit", "Nayarit"),
  subdivision("NLE", "Nuevo León", "Nuevo León", "Nuevo León", ["Nuevo Leon"]),
  subdivision("OAX", "Oaxaca", "Oaxaca", "Oaxaca"),
  subdivision("PUE", "Puebla", "Puebla", "Puebla"),
  subdivision("QUE", "Querétaro", "Querétaro", "Querétaro", ["Queretaro"]),
  subdivision("ROO", "Quintana Roo", "Quintana Roo", "Quintana Roo"),
  subdivision("SLP", "San Luis Potosí", "San Luis Potosí", "San Luis Potosí", [
    "San Luis Potosi",
  ]),
  subdivision("SIN", "Sinaloa", "Sinaloa", "Sinaloa"),
  subdivision("SON", "Sonora", "Sonora", "Sonora"),
  subdivision("TAB", "Tabasco", "Tabasco", "Tabasco"),
  subdivision("TAM", "Tamaulipas", "Tamaulipas", "Tamaulipas"),
  subdivision("TLA", "Tlaxcala", "Tlaxcala", "Tlaxcala"),
  subdivision("VER", "Veracruz", "Veracruz", "Veracruz", [
    "Veracruz de Ignacio de la Llave",
  ]),
  subdivision("YUC", "Yucatán", "Yucatán", "Yucatán", ["Yucatan"]),
  subdivision("ZAC", "Zacatecas", "Zacatecas", "Zacatecas"),
];

export const COUNTRIES: Record<CountryCode, CountryConfig> = {
  CA: {
    code: "CA",
    names: { en: "Canada", fr: "Canada", es: "Canadá" },
    aliases: ["CA", "CAN", "Canada", "Canadá"],
    defaultCurrency: "CAD",
    regionLabels: { en: "Province", fr: "Province", es: "Provincia" },
    postal: {
      labels: {
        en: "Postal code",
        fr: "Code postal",
        es: "Código postal",
      },
      // Canada Post: no D, F, I, O, Q, U; W/Z not first letter.
      patternSource:
        "^[ABCEGHJ-NPRSTVXY]\\d[ABCEGHJ-NPRSTV-Z] \\d[ABCEGHJ-NPRSTV-Z]\\d$",
      example: "V6B 1A1",
    },
    subdivisions: CA_SUBDIVISIONS,
    map: { center: { lat: 56.1304, lng: -106.3468 }, zoom: 4 },
  },
  US: {
    code: "US",
    names: { en: "United States", fr: "États-Unis", es: "Estados Unidos" },
    aliases: [
      "US",
      "USA",
      "United States",
      "United States of America",
      "États-Unis",
      "Etats-Unis",
      "Estados Unidos",
    ],
    defaultCurrency: "USD",
    regionLabels: { en: "State", fr: "État", es: "Estado" },
    postal: {
      labels: { en: "ZIP code", fr: "Code ZIP", es: "Código ZIP" },
      patternSource: "^\\d{5}(-\\d{4})?$",
      example: "98101",
    },
    subdivisions: US_SUBDIVISIONS,
    map: { center: { lat: 39.8283, lng: -98.5795 }, zoom: 4 },
  },
  MX: {
    code: "MX",
    names: { en: "Mexico", fr: "Mexique", es: "México" },
    aliases: ["MX", "MEX", "Mexico", "México"],
    defaultCurrency: "MXN",
    regionLabels: { en: "State", fr: "État", es: "Estado" },
    postal: {
      labels: {
        en: "Postal code",
        fr: "Code postal",
        es: "Código postal",
      },
      patternSource: "^\\d{5}$",
      example: "06000",
    },
    subdivisions: MX_SUBDIVISIONS,
    map: { center: { lat: 23.6345, lng: -102.5528 }, zoom: 5 },
  },
};

/** Fold for alias lookup: strip accents/punctuation, lowercase. */
export function foldCountryKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function isCountryCode(value: string): value is CountryCode {
  return COUNTRY_CODE_SET.has(value);
}

function countryAliasEntries(config: CountryConfig): string[] {
  return [config.code, ...Object.values(config.names), ...config.aliases];
}

function subdivisionAliasEntries(sub: CountrySubdivision): string[] {
  return [sub.code, ...Object.values(sub.names), ...sub.aliases];
}

function buildCountryAliasMap(): Map<string, CountryCode> {
  const map = new Map<string, CountryCode>();
  for (const code of COUNTRY_CODES) {
    for (const alias of countryAliasEntries(COUNTRIES[code])) {
      const folded = foldCountryKey(alias);
      if (!folded) continue;
      const existing = map.get(folded);
      if (existing != null && existing !== code) {
        throw new Error(
          `Folded country alias collision: "${alias}" → "${folded}" maps to both ${existing} and ${code}`,
        );
      }
      map.set(folded, code);
    }
  }
  return map;
}

function buildRegionAliasMaps(): Record<CountryCode, Map<string, string>> {
  const maps = {
    CA: new Map<string, string>(),
    US: new Map<string, string>(),
    MX: new Map<string, string>(),
  };
  for (const country of COUNTRY_CODES) {
    const map = maps[country];
    for (const sub of COUNTRIES[country].subdivisions) {
      for (const alias of subdivisionAliasEntries(sub)) {
        const folded = foldCountryKey(alias);
        if (!folded) continue;
        const existing = map.get(folded);
        if (existing != null && existing !== sub.code) {
          throw new Error(
            `Folded region alias collision in ${country}: "${alias}" → "${folded}" maps to both ${existing} and ${sub.code}`,
          );
        }
        map.set(folded, sub.code);
      }
    }
  }
  return maps;
}

const FOLDED_COUNTRY_ALIAS = buildCountryAliasMap();
const FOLDED_REGION_ALIAS = buildRegionAliasMaps();

const POSTAL_PATTERNS: Record<CountryCode, RegExp> = {
  CA: new RegExp(COUNTRIES.CA.postal.patternSource),
  US: new RegExp(COUNTRIES.US.postal.patternSource),
  MX: new RegExp(COUNTRIES.MX.postal.patternSource),
};

/** Exported for tests — builds alias maps and asserts no collisions. */
export function assertCountryConfigIntegrity(): void {
  buildCountryAliasMap();
  buildRegionAliasMaps();
  for (const code of COUNTRY_CODES) {
    const config = COUNTRIES[code];
    if (config.code !== code) {
      throw new Error(`Country config key mismatch for ${code}`);
    }
    if (config.subdivisions.length === 0) {
      throw new Error(`Country ${code} has no subdivisions`);
    }
    const codes = new Set<string>();
    for (const sub of config.subdivisions) {
      if (codes.has(sub.code)) {
        throw new Error(`Duplicate subdivision ${sub.code} in ${code}`);
      }
      codes.add(sub.code);
    }
  }
}

/**
 * Resolve a country string to `CA` / `US` / `MX`.
 * Accepts ISO codes and configured aliases. Unknown / empty → null.
 */
export function parseCountryCode(
  raw: string | null | undefined,
): CountryCode | null {
  if (raw == null) return null;
  const trimmed = raw.trim().slice(0, 100);
  if (!trimmed) return null;
  if (isCountryCode(trimmed.toUpperCase())) {
    return trimmed.toUpperCase() as CountryCode;
  }
  return FOLDED_COUNTRY_ALIAS.get(foldCountryKey(trimmed)) ?? null;
}

export function getCountryConfig(
  raw: string | null | undefined,
): CountryConfig | null {
  const code = parseCountryCode(raw);
  return code ? COUNTRIES[code] : null;
}

export function countryDefaultCurrency(
  raw: string | null | undefined,
): GuestPriceCurrency | null {
  return getCountryConfig(raw)?.defaultCurrency ?? null;
}

export function listCountrySubdivisions(
  raw: string | null | undefined,
): readonly CountrySubdivision[] {
  return getCountryConfig(raw)?.subdivisions ?? [];
}

/**
 * Resolve a region string to the canonical subdivision code for `country`.
 * Unknown / empty / wrong-country → null.
 */
export function resolveRegionCode(
  country: string | null | undefined,
  raw: string | null | undefined,
): string | null {
  const countryCode = parseCountryCode(country);
  if (!countryCode || raw == null) return null;
  const trimmed = raw.trim().slice(0, 100);
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  const byCode = COUNTRIES[countryCode].subdivisions.find(
    (sub) => sub.code === upper,
  );
  if (byCode) return byCode.code;
  return FOLDED_REGION_ALIAS[countryCode].get(foldCountryKey(trimmed)) ?? null;
}

export function isValidRegion(
  country: string | null | undefined,
  raw: string | null | undefined,
): boolean {
  return resolveRegionCode(country, raw) != null;
}

const POSTAL_INPUT_PATTERNS: Record<CountryCode, RegExp> = {
  CA: /^[A-Za-z0-9]{3}[\s-]?[A-Za-z0-9]{3}$/,
  US: /^\d{5}(?:[\s-]?\d{4})?$/,
  MX: /^\d{5}$/,
};

/**
 * Canonical postal form for the country:
 * CA `A1A 1A1`, US `#####` or `#####-####`, MX `#####`.
 * Accepts only letters/digits plus one optional space or hyphen separator.
 * Returns null when the value is invalid for that country.
 */
export function normalizePostalCode(
  country: string | null | undefined,
  raw: string | null | undefined,
): string | null {
  const countryCode = parseCountryCode(country);
  if (!countryCode || raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!POSTAL_INPUT_PATTERNS[countryCode].test(trimmed)) return null;

  let formatted: string;
  if (countryCode === "CA") {
    const compact = trimmed.toUpperCase().replace(/[\s-]/g, "");
    formatted = `${compact.slice(0, 3)} ${compact.slice(3)}`;
  } else if (countryCode === "US") {
    const digits = trimmed.replace(/[\s-]/g, "");
    formatted =
      digits.length === 9
        ? `${digits.slice(0, 5)}-${digits.slice(5)}`
        : digits;
  } else {
    formatted = trimmed;
  }

  return POSTAL_PATTERNS[countryCode].test(formatted) ? formatted : null;
}

export function isValidPostalCode(
  country: string | null | undefined,
  raw: string | null | undefined,
): boolean {
  const countryCode = parseCountryCode(country);
  if (!countryCode) return false;
  const normalized = normalizePostalCode(countryCode, raw);
  if (!normalized) return false;
  return POSTAL_PATTERNS[countryCode].test(normalized);
}

export function countryName(
  raw: string | null | undefined,
  locale: CountryNameLocale,
): string | null {
  return getCountryConfig(raw)?.names[locale] ?? null;
}

export function regionLabel(
  raw: string | null | undefined,
  locale: CountryNameLocale,
): string | null {
  return getCountryConfig(raw)?.regionLabels[locale] ?? null;
}

export function postalLabel(
  raw: string | null | undefined,
  locale: CountryNameLocale,
): string | null {
  return getCountryConfig(raw)?.postal.labels[locale] ?? null;
}

/** Map a UI locale (`en`, `fr`, `en-CA`, …) onto country-config name locales. */
export function countryNameLocaleFromUi(locale: string): CountryNameLocale {
  const lower = locale.trim().toLowerCase();
  if (lower.startsWith("fr")) return "fr";
  if (lower.startsWith("es")) return "es";
  return "en";
}

export function findSubdivision(
  country: string | null | undefined,
  raw: string | null | undefined,
): CountrySubdivision | null {
  const countryCode = parseCountryCode(country);
  const regionCode = resolveRegionCode(countryCode, raw);
  if (!countryCode || !regionCode) return null;
  return (
    COUNTRIES[countryCode].subdivisions.find((sub) => sub.code === regionCode) ??
    null
  );
}

export function regionDisplayName(
  country: string | null | undefined,
  raw: string | null | undefined,
  locale: CountryNameLocale,
): string | null {
  return findSubdivision(country, raw)?.names[locale] ?? null;
}

/**
 * Country that owns a canonical subdivision code.
 * Codes are unique across CA / US / MX (`QUE` vs `QC`, `CA` = California).
 */
export function countryForRegionCode(
  code: string | null | undefined,
): CountryCode | null {
  if (code == null) return null;
  const upper = code.trim().toUpperCase();
  if (!upper) return null;
  const hits: CountryCode[] = [];
  for (const country of COUNTRY_CODES) {
    if (COUNTRIES[country].subdivisions.some((sub) => sub.code === upper)) {
      hits.push(country);
    }
  }
  return hits.length === 1 ? hits[0]! : null;
}

export function listCountryOptions(
  locale: CountryNameLocale,
): Array<{ code: CountryCode; name: string }> {
  return COUNTRY_CODES.map((code) => ({
    code,
    name: COUNTRIES[code].names[locale],
  }));
}

/**
 * Empty-map view. A selected country uses that country's map defaults.
 * With no country, center on the span of CA / US / MX instead of Canada alone.
 */
export function listingMapView(country?: string | null): {
  center: { lat: number; lng: number };
  zoom: number;
} {
  const code = parseCountryCode(country);
  if (code) {
    return COUNTRIES[code].map;
  }
  const centers = COUNTRY_CODES.map((item) => COUNTRIES[item].map.center);
  const lat =
    centers.reduce((sum, center) => sum + center.lat, 0) / centers.length;
  const lng =
    centers.reduce((sum, center) => sum + center.lng, 0) / centers.length;
  return { center: { lat, lng }, zoom: 3 };
}
