import { routing } from "@/i18n/routing";

/** Regex that strips a leading `/{locale}` segment for any configured locale. */
export const localePrefixPattern = new RegExp(
  `^/(?:${routing.locales
    .map((locale) => locale.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})(?=/|$)`,
  "i",
);

export function stripLocalePrefix(pathname: string): string {
  return pathname.replace(localePrefixPattern, "") || "/";
}

function localePrefixMode(): string {
  const prefix = routing.localePrefix;
  if (typeof prefix === "string") return prefix;
  return prefix?.mode ?? "always";
}

/**
 * Public pathname for a locale under the configured prefix strategy.
 * Default `en` is unprefixed (`/`, `/campgrounds/...`); `fr` uses `/fr` and `es` uses `/es`.
 */
export function localizedPathname(locale: string, pathname: string): string {
  const allowed = routing.locales as readonly string[];
  const loc = allowed.includes(locale) ? locale : routing.defaultLocale;
  const path = stripLocalePrefix(
    pathname.startsWith("/") ? pathname : `/${pathname}`,
  );
  const omitPrefix =
    localePrefixMode() === "as-needed" && loc === routing.defaultLocale;

  if (omitPrefix) return path;
  if (path === "/") return `/${loc}`;
  return `/${loc}${path}`;
}
