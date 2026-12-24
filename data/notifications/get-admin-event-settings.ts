import "server-only";

import {
  ActionResult,
  resultSuccess,
} from "@/lib/errors";
import { findNotificationEvent } from "@/lib/notifications/registry";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";

export type AdminNotificationEventRow = {
  eventKey: string;
  copyKey: string;
  critical: boolean;
  enabled: boolean;
  defaultInApp: boolean;
  defaultEmail: boolean;
};

export type AdminNotificationAuditRow = {
  id: string;
  eventKey: string;
  actorId: string | null;
  changedAt: string;
  oldCritical: boolean | null;
  newCritical: boolean | null;
  oldEnabled: boolean | null;
  newEnabled: boolean | null;
  oldDefaultInApp: boolean | null;
  newDefaultInApp: boolean | null;
  oldDefaultEmail: boolean | null;
  newDefaultEmail: boolean | null;
};

export async function getAdminNotificationEventSettings(): Promise<
  ActionResult<{
    events: AdminNotificationEventRow[];
    audit: AdminNotificationAuditRow[];
  }>
> {
  try {
    const supabase = await createClient();
    const eventsQuery = await supabase
      .from("notification_event_types")
      .select(
        "event_key, critical, enabled, default_in_app, default_email",
      )
      .order("event_key");
    if (eventsQuery.error) return mapPostgrestError(eventsQuery.error);

    const auditQuery = await supabase
      .from("notification_event_type_audit")
      .select(
        "id, event_key, actor_id, changed_at, old_critical, new_critical, old_enabled, new_enabled, old_default_in_app, new_default_in_app, old_default_email, new_default_email",
      )
      .order("changed_at", { ascending: false })
      .limit(40);
    if (auditQuery.error) return mapPostgrestError(auditQuery.error);

    const events = (eventsQuery.data ?? []).map((row) => {
      const eventKey = String(row.event_key);
      return {
        eventKey,
        copyKey: findNotificationEvent(eventKey)?.copyKey ?? eventKey,
        critical: row.critical === true,
        enabled: row.enabled === true,
        defaultInApp: row.default_in_app === true,
        defaultEmail: row.default_email === true,
      };
    });

    const audit = (auditQuery.data ?? []).map((row) => ({
      id: String(row.id),
      eventKey: String(row.event_key),
      actorId: typeof row.actor_id === "string" ? row.actor_id : null,
      changedAt: String(row.changed_at),
      oldCritical: typeof row.old_critical === "boolean" ? row.old_critical : null,
      newCritical: typeof row.new_critical === "boolean" ? row.new_critical : null,
      oldEnabled: typeof row.old_enabled === "boolean" ? row.old_enabled : null,
      newEnabled: typeof row.new_enabled === "boolean" ? row.new_enabled : null,
      oldDefaultInApp:
        typeof row.old_default_in_app === "boolean"
          ? row.old_default_in_app
          : null,
      newDefaultInApp:
        typeof row.new_default_in_app === "boolean"
          ? row.new_default_in_app
          : null,
      oldDefaultEmail:
        typeof row.old_default_email === "boolean" ? row.old_default_email : null,
      newDefaultEmail:
        typeof row.new_default_email === "boolean" ? row.new_default_email : null,
    }));

    return resultSuccess({ events, audit });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
