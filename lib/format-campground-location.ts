import {
  countryForRegionCode,
  countryName,
  countryNameLocaleFromUi,
  parseCountryCode,
  regionDisplayName,
} from "@/lib/countries";
import { resolveListingRegionCode } from "@/lib/listing-regions";

/** Join non-empty location parts (nullable city/province/country, etc.). */
export function formatCampgroundLocation(
  ...parts: Array<string | null | undefined>
): string {
  return parts.filter(Boolean).join(", ");
}

/**
 * Guest-facing location: city, localized region, optional postal, localized country.
 * Unknown country/region spellings fall back to the stored strings.
 */
export function formatListingCampgroundLocation(
  parts: {
    city?: string | null;
    province?: string | null;
    country?: string | null;
    postalCode?: string | null;
  },
  locale: string,
): string {
  const nameLocale = countryNameLocaleFromUi(locale);
  const countryCode =
    parseCountryCode(parts.country) ??
    countryForRegionCode(resolveListingRegionCode(parts.province) ?? "");
  const region =
    (countryCode
      ? regionDisplayName(countryCode, parts.province, nameLocale)
      : null) ??
    parts.province ??
    null;
  const countryLabel = countryCode
    ? countryName(countryCode, nameLocale)
    : (parts.country ?? null);
  return formatCampgroundLocation(
    parts.city,
    region,
    parts.postalCode,
    countryLabel,
  );
}
