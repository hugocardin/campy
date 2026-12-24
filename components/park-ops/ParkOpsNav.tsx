"use client";

import { Link, usePathname } from "@/i18n/navigation";
import { parkOpsActiveTab, type ParkOpsTab } from "@/lib/park-ops-nav";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";

type Props = {
  campgroundId: string;
  unreadMessages?: number;
};

const TAB_HREF: Record<ParkOpsTab, (id: string) => string> = {
  overview: (id) => routes.platformAdmin.campgroundView(id),
  sites: (id) => routes.platformAdmin.campgroundSites(id),
  availability: (id) => routes.platformAdmin.campgroundAvailability(id),
  occupancy: (id) => routes.platformAdmin.campgroundOccupancy(id),
  bookings: (id) => routes.platformAdmin.campgroundBookings(id),
  messages: (id) => routes.platformAdmin.campgroundMessages(id),
  amenities: (id) => routes.platformAdmin.campgroundAmenities(id),
  ageBands: (id) => routes.platformAdmin.campgroundAgeBands(id),
  petFees: (id) => routes.platformAdmin.campgroundPetFees(id),
  assistant: (id) => routes.platformAdmin.campgroundAssistant(id),
  seasonal: (id) => routes.platformAdmin.campgroundSeasonal(id),
  edit: (id) => routes.platformAdmin.campgroundEdit(id),
};

export default function ParkOpsNav({
  campgroundId,
  unreadMessages = 0,
}: Props) {
  const t = useTranslations("campgrounds.parkOps");
  const pathname = usePathname();
  const active = parkOpsActiveTab(pathname, campgroundId);
  const navRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const current = navRef.current?.querySelector('[aria-current="page"]');
    current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [active]);

  const tabs: { id: ParkOpsTab; label: string }[] = [
    { id: "overview", label: t("overview") },
    { id: "sites", label: t("sites") },
    { id: "availability", label: t("availability") },
    { id: "occupancy", label: t("occupancy") },
    { id: "bookings", label: t("bookings") },
    { id: "messages", label: t("messages") },
    { id: "amenities", label: t("amenities") },
    { id: "ageBands", label: t("ageBands") },
    { id: "petFees", label: t("petFees") },
    { id: "assistant", label: t("assistant") },
    { id: "seasonal", label: t("seasonal") },
    { id: "edit", label: t("edit") },
  ];

  return (
    <nav
      ref={navRef}
      aria-label={t("navLabel")}
      data-slot="park-ops-nav"
      className="flex gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1 shadow-sm"
    >
      {tabs.map((tab) => {
        const isActive = active === tab.id;
        return (
          <Link
            key={tab.id}
            href={TAB_HREF[tab.id](campgroundId)}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "shrink-0 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors",
              isActive
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-secondary hover:text-secondary-foreground",
            )}
          >
            {tab.label}
            {tab.id === "messages" && unreadMessages > 0 ? (
              <span
                className={cn(
                  "ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold",
                  isActive
                    ? "bg-primary-foreground/20"
                    : "bg-primary text-primary-foreground",
                )}
              >
                <span aria-hidden="true">{unreadMessages}</span>
                <span className="sr-only">
                  {t("messagesUnread", { count: unreadMessages })}
                </span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
