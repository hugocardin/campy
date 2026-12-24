"use client";

import { updateNotificationEventSettingsAction } from "@/app/actions/notifications";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type {
  AdminNotificationAuditRow,
  AdminNotificationEventRow,
} from "@/data/notifications/get-admin-event-settings";
import { useRouter } from "@/i18n/navigation";
import { formatCanadianDateTime } from "@/lib/format-locale";
import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  events: AdminNotificationEventRow[];
  audit: AdminNotificationAuditRow[];
};

export default function NotificationEventsClient({ events, audit }: Props) {
  const t = useTranslations("notifications.AdminNotificationEventsPage");
  const tEvents = useTranslations("notifications");
  const locale = useLocale();
  const router = useRouter();
  const [rows, setRows] = useState(events);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const save = (row: AdminNotificationEventRow) => {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await updateNotificationEventSettingsAction({
        eventKey: row.eventKey,
        critical: row.critical,
        enabled: row.enabled,
        defaultInApp: row.defaultInApp,
        defaultEmail: row.defaultEmail,
      });
      if (!result.success) {
        setError(t("saveError"));
        return;
      }
      setMessage(t("saved"));
      router.refresh();
    });
  };

  const flag = (value: boolean | null) =>
    value === true ? t("auditOn") : t("auditOff");

  const auditChanges = (row: AdminNotificationAuditRow) => {
    const parts: string[] = [];
    const fields = [
      ["critical", row.oldCritical, row.newCritical],
      ["enabled", row.oldEnabled, row.newEnabled],
      ["defaultInApp", row.oldDefaultInApp, row.newDefaultInApp],
      ["defaultEmail", row.oldDefaultEmail, row.newDefaultEmail],
    ] as const;
    for (const [field, before, after] of fields) {
      if (before === after) continue;
      parts.push(
        t("auditChange", {
          field: t(field),
          from: flag(before),
          to: flag(after),
        }),
      );
    }
    return parts.join(", ");
  };

  const patch = (
    eventKey: string,
    field: keyof AdminNotificationEventRow,
    value: boolean,
  ) => {
    setRows((current) =>
      current.map((row) =>
        row.eventKey === eventKey ? { ...row, [field]: value } : row,
      ),
    );
  };

  return (
    <div className="space-y-8">
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
      <div className="space-y-4">
        {rows.map((row) => (
          <div
            key={row.eventKey}
            className="space-y-3 rounded-lg border border-border p-4"
            data-testid={`admin-event-${row.eventKey}`}
          >
            <div className="font-medium">
              {tEvents(`events.${row.copyKey}.label`)}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {(
                [
                  ["critical", "critical"],
                  ["enabled", "enabled"],
                  ["defaultInApp", "defaultInApp"],
                  ["defaultEmail", "defaultEmail"],
                ] as const
              ).map(([field, labelKey]) => (
                <div key={field} className="flex items-center gap-2">
                  <Checkbox
                    id={`${row.eventKey}-${field}`}
                    checked={row[field]}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                      patch(row.eventKey, field, checked === true)
                    }
                  />
                  <Label htmlFor={`${row.eventKey}-${field}`} className="font-normal">
                    {t(labelKey)}
                  </Label>
                </div>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() => save(row)}
            >
              {t("save")}
            </Button>
          </div>
        ))}
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">{t("auditTitle")}</h2>
        {audit.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("auditEmpty")}</p>
        ) : (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {audit.map((row) => (
              <li key={row.id}>
                {t("auditLine", {
                  when: formatCanadianDateTime(locale, new Date(row.changedAt), {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZone: "UTC",
                    timeZoneName: "short",
                  }),
                  event:
                    tEvents(
                      `events.${
                        events.find((event) => event.eventKey === row.eventKey)
                          ?.copyKey ?? row.eventKey
                      }.label`,
                    ),
                  changes: auditChanges(row),
                })}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
