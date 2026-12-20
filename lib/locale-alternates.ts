import { routing } from "@/i18n/routing";
import { localizedPathname, stripLocalePrefix } from "@/lib/locale-path";
import type { Metadata } from "next";
import { getLocale } from "next-intl/server";

/**
 * Canonical + hreflang map for as-needed URLs.
 * `pathname` may be locale-prefixed or bare.
 */
export async function bilingualAlternates(
  pathname: string,
): Promise<NonNullable<Metadata["alternates"]>> {
  const locale = await getLocale();
  const pathOnly = pathname.split("?")[0] ?? "/";
  const bare = stripLocalePrefix(
    pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`,
  );
  const languages: Record<string, string> = {
    "x-default": localizedPathname(routing.defaultLocale, bare),
  };
  for (const loc of routing.locales) {
    languages[loc] = localizedPathname(loc, bare);
  }

  return {
    canonical: localizedPathname(locale, bare),
    languages,
  };
}
