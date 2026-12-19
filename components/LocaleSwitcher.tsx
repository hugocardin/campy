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
import { useLocale, useTranslations } from "next-intl";

const localeNames: Record<string, string> = {
  "en-CA": "English",
  "fr-CA": "Français",
};

function localeCode(locale: string): string {
  return locale.toUpperCase();
}

export default function LocaleSwitcher() {
  const currentLocale = useLocale();
  const pathname = usePathname();
  const t = useTranslations("common");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 rounded-full px-2.5 text-xs font-medium"
          aria-label={t("header.localeToggle")}
        >
          {localeCode(currentLocale)}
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
              <Link href={pathname} locale={locale} className="cursor-pointer">
                {localeNames[locale] || localeCode(locale)}
              </Link>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
