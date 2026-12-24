"use client";

import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
  pollMyNotificationsAction,
} from "@/app/actions/notifications";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link, useRouter } from "@/i18n/navigation";
import { MESSAGE_POLL_MS } from "@/lib/messaging";
import { renderNotificationCopy } from "@/lib/notifications/render";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/client";
import { Bell } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";

type BellItem = {
  id: string;
  eventKey: string;
  href: string;
  payload: Record<string, string>;
  readAt: string | null;
};

export default function NotificationBell() {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const router = useRouter();
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<BellItem[]>([]);
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();

  const refreshCount = useCallback(() => {
    const supabase = createClient();
    void supabase.rpc("count_unread_notifications").then(({ data, error }) => {
      if (error || typeof data !== "number") return;
      setUnread(data);
    });
  }, []);

  const refreshList = useCallback(() => {
    void pollMyNotificationsAction().then((result) => {
      if (!result.success) return;
      setItems(
        result.data.map((row) => ({
          id: row.id,
          eventKey: row.eventKey,
          href: row.href,
          payload: row.payload,
          readAt: row.readAt,
        })),
      );
    });
  }, []);

  useEffect(() => {
    refreshCount();
    const timer = window.setInterval(refreshCount, MESSAGE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [refreshCount]);

  useEffect(() => {
    if (!open) return;
    refreshList();
    refreshCount();
  }, [open, refreshCount, refreshList]);

  const openItem = (item: BellItem) => {
    startTransition(async () => {
      if (!item.readAt) {
        const result = await markNotificationReadAction({
          notificationId: item.id,
        });
        if (!result.success) return;
        setUnread((count) => Math.max(0, count - 1));
      }
      setOpen(false);
      router.push(item.href);
    });
  };

  const markAll = () => {
    startTransition(async () => {
      const result = await markAllNotificationsReadAction();
      if (!result.success) return;
      setUnread(0);
      setItems((current) =>
        current.map((item) => ({ ...item, readAt: item.readAt ?? "read" })),
      );
    });
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-8 w-8"
          aria-label={
            unread > 0
              ? t("bellUnread", { count: unread })
              : t("bell")
          }
          data-testid="notification-bell"
        >
          <Bell className="h-4 w-4" />
          {unread > 0 ? (
            <span
              className="absolute -right-0.5 -top-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
              data-testid="notification-unread-count"
            >
              <span aria-hidden="true">{unread > 99 ? "99+" : unread}</span>
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-80" align="end">
        <DropdownMenuLabel className="flex items-center justify-between gap-2">
          <span>{t("title")}</span>
          {unread > 0 ? (
            <button
              type="button"
              className="text-xs font-normal text-primary hover:underline"
              onClick={markAll}
              data-testid="notification-mark-all"
            >
              {t("markAllRead")}
            </button>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {items.length === 0 ? (
          <p className="px-2 py-4 text-center text-sm text-muted-foreground">
            {t("empty")}
          </p>
        ) : (
          items.map((item) => {
            const copy = renderNotificationCopy({
              eventKey: item.eventKey,
              locale,
              payload: item.payload,
            });
            return (
              <DropdownMenuItem
                key={item.id}
                className="flex cursor-pointer flex-col items-start gap-0.5 whitespace-normal"
                onSelect={(event) => {
                  event.preventDefault();
                  openItem(item);
                }}
                data-testid="notification-item"
              >
                <span
                  className={
                    item.readAt
                      ? "text-sm text-muted-foreground"
                      : "text-sm font-medium"
                  }
                >
                  {copy.title}
                </span>
                <span className="text-xs text-muted-foreground">{copy.body}</span>
              </DropdownMenuItem>
            );
          })
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href={routes.profileNotifications()}>{t("viewAll")}</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
