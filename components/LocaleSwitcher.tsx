"use client";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link, usePathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { Globe } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Suspense } from "react";

const localeNames: Record<string, string> = {
  en: "English",
  fr: "Français",
  es: "Español",
};

function localeCode(locale: string): string {
  return locale.toUpperCase();
}

function LocaleSwitcherMenu({ hrefForPath }: { hrefForPath: string }) {
  const currentLocale = useLocale();
  const t = useTranslations("common");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 rounded-full px-1.5 text-xs font-medium sm:gap-1.5 sm:px-2.5 [&_svg]:size-3.5"
          aria-label={t("header.localeToggle")}
        >
          <Globe className="h-3.5 w-3.5" aria-hidden />
          <span>{localeCode(currentLocale)}</span>
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-40">
        {routing.locales.map((locale) => (
          <DropdownMenuItem
            key={locale}
            asChild={locale !== currentLocale}
            disabled={locale === currentLocale}
            className={locale === currentLocale ? "font-medium" : undefined}
          >
            {locale === currentLocale ? (
              localeNames[locale] || localeCode(locale)
            ) : (
              <Link
                href={hrefForPath}
                locale={locale}
                className="cursor-pointer"
              >
                {localeNames[locale] || localeCode(locale)}
              </Link>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LocaleSwitcherWithSearch() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const hrefForPath = search ? `${pathname}?${search}` : pathname;

  return <LocaleSwitcherMenu hrefForPath={hrefForPath} />;
}

/** SSR-safe fallback while search params resolve — path only, no query. */
function LocaleSwitcherFallback() {
  const pathname = usePathname();
  return <LocaleSwitcherMenu hrefForPath={pathname} />;
}

export default function LocaleSwitcher() {
  return (
    <Suspense fallback={<LocaleSwitcherFallback />}>
      <LocaleSwitcherWithSearch />
    </Suspense>
  );
}
