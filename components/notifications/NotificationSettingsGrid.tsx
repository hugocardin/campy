"use client";

import { saveNotificationPreferenceAction } from "@/app/actions/notifications";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { SettingsGridRow } from "@/lib/notifications/preferences";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  rows: SettingsGridRow[];
};

export default function NotificationSettingsGrid({ rows }: Props) {
  const t = useTranslations("notifications");
  const [items, setItems] = useState(rows);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const save = (key: string, inApp: boolean, email: boolean) => {
    const previous = items.find((row) => row.key === key);
    setError(null);
    setItems((current) =>
      current.map((row) =>
        row.key === key ? { ...row, inApp, email } : row,
      ),
    );
    startTransition(async () => {
      const result = await saveNotificationPreferenceAction({
        eventKey: key,
        inApp,
        email,
      });
      if (!result.success) {
        if (previous) {
          setItems((current) =>
            current.map((row) =>
              row.key === key
                ? { ...row, inApp: previous.inApp, email: previous.email }
                : row,
            ),
          );
        }
        setError(t("settingsSaveError"));
      }
    });
  };

  if (items.length === 0) return null;

  return (
    <fieldset className="space-y-3" data-testid="notification-settings-grid">
      <legend className="text-sm font-medium leading-none">
        {t("settingsGridTitle")}
      </legend>
      <p className="text-xs text-muted-foreground">{t("settingsIntro")}</p>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[28rem] text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="px-3 py-2 font-medium">{t("eventColumn")}</th>
              <th className="px-3 py-2 font-medium">{t("inAppColumn")}</th>
              <th className="px-3 py-2 font-medium">{t("emailColumn")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => {
              const locked = row.locked;
              return (
                <tr key={row.key} className="border-t border-border">
                  <td className="px-3 py-3 align-top">
                    <div className="font-medium">
                      {t(`events.${row.copyKey}.label`)}
                    </div>
                    {locked ? (
                      <p
                        className="mt-1 text-xs text-muted-foreground"
                        data-testid={`notification-locked-${row.key}`}
                      >
                        {t("criticalLockedNote")}
                      </p>
                    ) : null}
                    {!row.enabled ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("eventDisabledNote")}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-3 py-3 align-top">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id={`${row.key}-in-app`}
                        checked={locked ? true : row.inApp}
                        disabled={locked || pending}
                        onCheckedChange={(checked) =>
                          save(row.key, checked === true, row.email)
                        }
                        data-testid={`notification-in-app-${row.key}`}
                      />
                      <Label
                        htmlFor={`${row.key}-in-app`}
                        className="font-normal"
                      >
                        {t("inAppColumn")}
                      </Label>
                    </div>
                  </td>
                  <td className="px-3 py-3 align-top">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id={`${row.key}-email`}
                        checked={locked ? true : row.email}
                        disabled={locked || pending}
                        onCheckedChange={(checked) =>
                          save(row.key, row.inApp, checked === true)
                        }
                        data-testid={`notification-email-${row.key}`}
                      />
                      <Label
                        htmlFor={`${row.key}-email`}
                        className="font-normal"
                      >
                        {t("emailColumn")}
                      </Label>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </fieldset>
  );
}
