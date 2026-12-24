"use client";

import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/app/actions/notifications";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { MyNotification } from "@/data/notifications/list-my-notifications";
import { useRouter } from "@/i18n/navigation";
import { renderNotificationCopy } from "@/lib/notifications/render";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  notifications: MyNotification[];
};

export default function NotificationsListClient({ notifications }: Props) {
  const t = useTranslations("notifications");
  const locale = useLocale();
  const router = useRouter();
  const [items, setItems] = useState(notifications);
  const [, startTransition] = useTransition();
  const unread = items.filter((item) => !item.readAt).length;

  const openItem = (item: MyNotification) => {
    startTransition(async () => {
      if (!item.readAt) {
        const result = await markNotificationReadAction({
          notificationId: item.id,
        });
        if (!result.success) return;
      }
      router.push(item.href);
    });
  };

  const markAll = () => {
    startTransition(async () => {
      const result = await markAllNotificationsReadAction();
      if (!result.success) return;
      setItems((current) =>
        current.map((item) => ({
          ...item,
          readAt: item.readAt ?? new Date().toISOString(),
        })),
      );
    });
  };

  return (
    <div className="space-y-4">
      {unread > 0 ? (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={markAll}
            data-testid="notification-mark-all"
          >
            {t("markAllRead")}
          </Button>
        </div>
      ) : null}
      {items.length === 0 ? (
        <Card>
          <CardContent className="px-6 py-12 text-center text-sm text-muted-foreground">
            {t("empty")}
          </CardContent>
        </Card>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const copy = renderNotificationCopy({
              eventKey: item.eventKey,
              locale,
              payload: item.payload,
            });
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="w-full rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-muted/40"
                  onClick={() => openItem(item)}
                  data-testid="notification-item"
                >
                  <div
                    className={
                      item.readAt ? "text-sm text-muted-foreground" : "text-sm font-medium"
                    }
                  >
                    {copy.title}
                  </div>
                  <div className="text-xs text-muted-foreground">{copy.body}</div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
