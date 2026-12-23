"use client";

import GuestSiteFooter from "@/components/layout/GuestSiteFooter";
import { usePathname } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";

type GuestMainChromeProps = {
  children: React.ReactNode;
  year: number;
};

/**
 * Guest pages scroll with the footer after the content. Desktop home keeps a
 * filled split view and leaves the legal links visible under that view.
 */
export default function GuestMainChrome({
  children,
  year,
}: GuestMainChromeProps) {
  const pathname = usePathname();
  const isHome = pathname === routes.home();

  return (
    <div
      className={cn(
        "flex flex-1 flex-col",
        isHome ? "lg:h-full lg:min-h-0" : "min-h-full",
      )}
    >
      <div
        className={cn(
          "flex flex-1 flex-col",
          isHome && "lg:min-h-0",
        )}
      >
        {children}
      </div>
      <GuestSiteFooter year={year} />
    </div>
  );
}
