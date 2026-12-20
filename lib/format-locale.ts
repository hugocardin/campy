/**
 * Canadian Intl tags for dates, numbers, and currency.
 * UI / route locales are `en` and `fr`; formatting stays Canada-first
 * (`$48` CAD, French decimal comma, `juill.`).
 */
export function canadianIntlLocale(locale: string): "en-CA" | "fr-CA" {
  return locale.toLowerCase().startsWith("fr") ? "fr-CA" : "en-CA";
}

/** UTC calendar date/time using Canadian English or French conventions. */
export function formatCanadianDateTime(
  locale: string,
  date: Date,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(canadianIntlLocale(locale), options).format(
    date,
  );
}
