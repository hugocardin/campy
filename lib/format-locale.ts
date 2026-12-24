/**
 * Canadian Intl tags for dates, numbers, and currency.
 * UI / route locales are `en`, `fr`, and `es`; formatting stays Canada-first
 * (`$48` CAD, French and Spanish decimal comma, `juill.` / `julio`).
 */
export function canadianIntlLocale(
  locale: string,
): "en-CA" | "fr-CA" | "es-CA" {
  const lower = locale.toLowerCase();
  if (lower.startsWith("fr")) return "fr-CA";
  if (lower.startsWith("es")) return "es-CA";
  return "en-CA";
}

/** UTC calendar date/time using Canadian English, French, or Spanish conventions. */
export function formatCanadianDateTime(
  locale: string,
  date: Date,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(canadianIntlLocale(locale), options).format(
    date,
  );
}
