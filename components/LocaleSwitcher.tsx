"use client";

import { setPreferredLocaleAction } from "@/app/actions/preferred-locale";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { Globe } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Suspense, useTransition } from "react";
import { toast } from "sonner";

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
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1 rounded-full px-1.5 text-xs font-medium sm:gap-1.5 sm:px-2.5 [&_svg]:size-3.5"
          aria-label={t("header.localeToggle")}
          disabled={pending}
        >
          <Globe className="h-3.5 w-3.5" aria-hidden />
          <span>{localeCode(currentLocale)}</span>
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-40">
        {routing.locales.map((locale) => (
          <DropdownMenuItem
            key={locale}
            disabled={locale === currentLocale || pending}
            className={locale === currentLocale ? "font-medium" : "cursor-pointer"}
            onSelect={() => {
              if (locale === currentLocale) return;
              startTransition(async () => {
                try {
                  const result = await setPreferredLocaleAction(locale);
                  if (!result.ok) {
                    toast.error(t("header.localeUpdateFailed"));
                    return;
                  }
                  router.replace(hrefForPath, { locale });
                } catch {
                  toast.error(t("header.localeUpdateFailed"));
                }
              });
            }}
          >
            {localeNames[locale] || localeCode(locale)}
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
