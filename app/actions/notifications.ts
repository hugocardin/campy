"use server";

import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import { findNotificationEvent } from "@/lib/notifications/registry";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { createClient } from "@/lib/supabase/server";
import { listMyNotifications } from "@/data/notifications/list-my-notifications";

export async function pollMyNotificationsAction() {
  return listMyNotifications(12);
}

export async function markNotificationReadAction(input: {
  notificationId: unknown;
}): Promise<ActionResult> {
  try {
    if (typeof input.notificationId !== "string" || !isUuid(input.notificationId)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "notificationId",
      });
    }
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    const { error } = await supabase.rpc("mark_notification_read", {
      p_notification_id: input.notificationId,
    });
    if (error) return mapPostgrestError(error);
    revalidateLocalizedPath(routes.profileNotifications());
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function markAllNotificationsReadAction(): Promise<ActionResult> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    const { error } = await supabase.rpc("mark_all_notifications_read");
    if (error) return mapPostgrestError(error);
    revalidateLocalizedPath(routes.profileNotifications());
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function saveNotificationPreferenceAction(input: {
  eventKey: unknown;
  inApp: unknown;
  email: unknown;
}): Promise<ActionResult> {
  try {
    if (typeof input.eventKey !== "string" || !findNotificationEvent(input.eventKey)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "eventKey",
      });
    }
    if (typeof input.inApp !== "boolean" || typeof input.email !== "boolean") {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "preference",
      });
    }
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return resultError(DbErrorCode.DB_SESSION_EXPIRED);
    const { error } = await supabase.rpc("save_my_notification_preference", {
      p_event_key: input.eventKey,
      p_in_app: input.inApp,
      p_email: input.email,
    });
    if (error) return mapPostgrestError(error);
    revalidateLocalizedPath(routes.profileEdit());
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}

export async function updateNotificationEventSettingsAction(input: {
  eventKey: unknown;
  critical: unknown;
  enabled: unknown;
  defaultInApp: unknown;
  defaultEmail: unknown;
}): Promise<ActionResult> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) return auth;
  try {
    if (typeof input.eventKey !== "string" || !findNotificationEvent(input.eventKey)) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "eventKey",
      });
    }
    if (
      typeof input.critical !== "boolean" ||
      typeof input.enabled !== "boolean" ||
      typeof input.defaultInApp !== "boolean" ||
      typeof input.defaultEmail !== "boolean"
    ) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "settings",
      });
    }
    const supabase = await createClient();
    const { error } = await supabase
      .from("notification_event_types")
      .update({
        critical: input.critical,
        enabled: input.enabled,
        default_in_app: input.defaultInApp,
        default_email: input.defaultEmail,
      })
      .eq("event_key", input.eventKey);
    if (error) return mapPostgrestError(error);
    revalidateLocalizedPath(routes.platformAdmin.notificationEvents());
    revalidateLocalizedPath(routes.profileEdit());
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
