import { BackHeader } from "@/components/layout/back-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { countUnreadMyMessageThreads } from "@/data/messages/list-my-message-threads";
import { Link } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

type AccountPageShellProps = {
  title: string;
  description?: string;
  backTo?: string;
  current: "profile" | "bookings" | "bookmarks" | "notifications";
  children: ReactNode;
};

export default async function AccountPageShell({
  title,
  description,
  backTo,
  current,
  children,
}: AccountPageShellProps) {
  const t = await getTranslations("profile");
  const unreadMessages = await countUnreadMyMessageThreads();

  const links = [
    {
      id: "profile" as const,
      href: routes.profile(),
      label: t("ProfilePage.navLink"),
    },
    {
      id: "bookings" as const,
      href: routes.profileBookings(),
      label: t("BookingsPage.navLink"),
    },
    {
      id: "bookmarks" as const,
      href: routes.profileBookmarks(),
      label: t("BookmarksPage.navLink"),
    },
    {
      id: "messages" as const,
      href: routes.profileMessages(),
      label: t("MessagesPage.navLink"),
    },
    {
      id: "notifications" as const,
      href: routes.profileNotifications(),
      label: t("NotificationsPage.navLink"),
    },
  ];

  return (
    <div className="container mx-auto space-y-6 px-4 py-6 sm:px-6 md:py-8 lg:px-8">
      <BackHeader
        title={title}
        description={description}
        backTo={backTo}
        className="mb-0"
      />

      <nav
        aria-label={t("accountLinks.title")}
        className="flex gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1 shadow-sm"
      >
        {links.map((link) => {
          const isActive = current === link.id;
          return (
            <Button
              key={link.id}
              asChild
              variant={isActive ? "default" : "ghost"}
              size="sm"
              className={cn(
                "shrink-0 rounded-lg",
                !isActive &&
                  "text-muted-foreground hover:bg-secondary hover:text-secondary-foreground",
              )}
            >
              <Link
                href={link.href}
                aria-current={isActive ? "page" : undefined}
                className="inline-flex items-center gap-2"
              >
                {link.label}
                {link.id === "messages" && unreadMessages > 0 ? (
                  <Badge className="border-primary-border bg-primary-soft text-primary">
                    <span aria-hidden="true">{unreadMessages}</span>
                    <span className="sr-only">
                      {t("MessagesPage.unread", { count: unreadMessages })}
                    </span>
                  </Badge>
                ) : null}
              </Link>
            </Button>
          );
        })}
      </nav>

      {children}
    </div>
  );
}
