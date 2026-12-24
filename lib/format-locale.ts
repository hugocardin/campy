/**
 * Intl tags for dates, numbers, and currency.
 * UI / route locales are `en`, `fr`, and `es`. English and French stay
 * Canada-first (`en-CA` / `fr-CA`). Spanish uses `es-419` for Campy's
 * Canada, US, Mexico, and later Central America audience.
 */
export function canadianIntlLocale(
  locale: string,
): "en-CA" | "fr-CA" | "es-419" {
  const lower = locale.toLowerCase();
  if (lower.startsWith("fr")) return "fr-CA";
  if (lower.startsWith("es")) return "es-419";
  return "en-CA";
}

/** UTC calendar date/time using English/French Canadian or Latin American Spanish conventions. */
export function formatCanadianDateTime(
  locale: string,
  date: Date,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(canadianIntlLocale(locale), options).format(
    date,
  );
}
