import { routing } from "@/i18n/routing";

const LOCALE_SET = new Set<string>(routing.locales);

function uiLocaleFromTag(tag: string): string | null {
  const primary = tag.split("-")[0] ?? "";
  if (LOCALE_SET.has(primary)) return primary;
  return null;
}

/**
 * First supported UI locale (`en` / `fr` / `es`) from an Accept-Language header.
 * Splits on commas, strips `;q=` weights, and ignores unsupported tags.
 */
export function localeFromAcceptLanguage(
  acceptLanguage: string | null | undefined,
): string | null {
  if (!acceptLanguage) return null;
  for (const part of acceptLanguage.split(",")) {
    const tag = part.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!tag) continue;
    const locale = uiLocaleFromTag(tag);
    if (locale) return locale;
  }
  return null;
}
