import "server-only";

import {
  ActionResult,
  resultSuccess,
} from "@/lib/errors";
import type { SettingsGridRow } from "@/lib/notifications/preferences";
import { findNotificationEvent } from "@/lib/notifications/registry";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export async function getMyNotificationSettings(): Promise<
  ActionResult<SettingsGridRow[]>
> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("list_my_notification_settings");
    if (error) return mapPostgrestError(error);
    const rows = Array.isArray(data) ? data : [];
    const mapped: SettingsGridRow[] = [];
    for (const raw of rows) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const key = typeof row.event_key === "string" ? row.event_key : null;
      if (!key) continue;
      const event = findNotificationEvent(key);
      mapped.push({
        key,
        copyKey: event?.copyKey ?? key,
        critical: row.critical === true,
        enabled: row.enabled !== false,
        locked: row.locked === true || row.critical === true,
        inApp: row.in_app === true,
        email: row.email === true,
      });
    }
    return resultSuccess(mapped);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
