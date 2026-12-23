"use client";

import { Link, usePathname } from "@/i18n/navigation";
import { showsGuestSiteFooter } from "@/lib/guest-site-footer";
import { routes } from "@/lib/routes";
import { useTranslations } from "next-intl";

const FOOTER_LINK_CLASS =
  "text-sm font-medium text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background rounded-sm";

type GuestSiteFooterProps = {
  /** UTC year from the server layout so SSR and the client agree. */
  year: number;
};

export default function GuestSiteFooter({ year }: GuestSiteFooterProps) {
  const pathname = usePathname();
  const t = useTranslations("legal");

  if (!showsGuestSiteFooter(pathname)) {
    return null;
  }

  return (
    <footer className="mt-auto shrink-0 border-t border-border bg-background">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 sm:py-4 lg:px-8">
        <nav
          aria-label={t("footer.navLabel")}
          className="flex flex-wrap items-center gap-x-4 gap-y-2"
        >
          <Link href={routes.terms()} className={FOOTER_LINK_CLASS}>
            {t("footer.terms")}
          </Link>
          <Link href={routes.privacy()} className={FOOTER_LINK_CLASS}>
            {t("footer.privacy")}
          </Link>
          <Link href={routes.cancellationPolicy()} className={FOOTER_LINK_CLASS}>
            {t("footer.cancellation")}
          </Link>
        </nav>
        <p className="text-sm text-muted-foreground">
          {t("footer.copyright", { year })}
        </p>
      </div>
    </footer>
  );
}
