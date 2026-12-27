import "server-only";

import { isUuid } from "@/lib/is-uuid";
import { localeFromNotificationPreferences } from "@/lib/notifications/locale";
import type { NotificationPayload } from "@/lib/notifications/render";

export type NotificationRecipient = {
  userId: string;
  href: string;
};

async function adminClient() {
  const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
  return getSupabaseAdmin();
}

function isMissingNotificationsSchema(error: {
  code?: string;
  message?: string;
  details?: string | null;
}): boolean {
  const text = `${error.message ?? ""} ${error.details ?? ""} ${error.code ?? ""}`;
  return (
    /notification_event_types|user_notification_preferences|notifications|emit_in_app_notification|notification_channel_enabled/i.test(
      text,
    ) &&
    (error.code === "PGRST202" ||
      error.code === "PGRST205" ||
      error.code === "42P01" ||
      error.code === "42883" ||
      /could not find/i.test(text) ||
      /does not exist/i.test(text))
  );
}

/** True when the email channel should send. Missing schema → previous default (send). */
export async function notificationEmailAllowed(
  userId: string,
  eventKey: string,
): Promise<boolean> {
  if (!isUuid(userId)) return false;
  try {
    const admin = await adminClient();
    const { data, error } = await admin.rpc("notification_channel_enabled", {
      p_user_id: userId,
      p_event_key: eventKey,
      p_channel: "email",
    });
    if (error) {
      if (isMissingNotificationsSchema(error)) return true;
      console.error("[notifications] email channel check failed", {
        userId,
        eventKey,
        error,
      });
      return true;
    }
    return data === true;
  } catch (err) {
    console.error("[notifications] email channel check threw", {
      userId,
      eventKey,
      err,
    });
    return true;
  }
}

export async function emitInAppNotifications(input: {
  eventKey: string;
  dedupeKey: string;
  payload: NotificationPayload;
  recipients: NotificationRecipient[];
}): Promise<void> {
  if (input.recipients.length === 0) return;
  try {
    const admin = await adminClient();
    for (const recipient of input.recipients) {
      if (!isUuid(recipient.userId)) continue;
      const { error } = await admin.rpc("emit_in_app_notification", {
        p_recipient_user_id: recipient.userId,
        p_event_key: input.eventKey,
        p_dedupe_key: input.dedupeKey,
        p_href: recipient.href,
        p_payload: input.payload,
      });
      if (error) {
        if (isMissingNotificationsSchema(error)) return;
        console.error("[notifications] in-app emit failed", {
          eventKey: input.eventKey,
          recipient: recipient.userId,
          error,
        });
      }
    }
  } catch (err) {
    console.error("[notifications] in-app emit threw", {
      eventKey: input.eventKey,
      err,
    });
  }
}

export async function loadRecipientLocale(userId: string): Promise<string> {
  try {
    const admin = await adminClient();
    const withPreferred = await admin
      .from("profiles")
      .select("notification_preferences, preferred_locale")
      .eq("id", userId)
      .maybeSingle();
    if (!withPreferred.error) {
      const row = withPreferred.data as {
        notification_preferences?: unknown;
        preferred_locale?: string | null;
      } | null;
      return localeFromNotificationPreferences(row?.notification_preferences, {
        preferredLocale: row?.preferred_locale,
      });
    }
    const { data } = await admin
      .from("profiles")
      .select("notification_preferences")
      .eq("id", userId)
      .maybeSingle();
    return localeFromNotificationPreferences(data?.notification_preferences);
  } catch {
    return "en";
  }
}

type ParkOpsPerson = { id: string };

export async function listParkOpsRecipientIds(
  campgroundId: string,
): Promise<string[]> {
  const admin = await adminClient();
  const { data: park, error: parkError } = await admin
    .from("campgrounds")
    .select("owner_id")
    .eq("id", campgroundId)
    .maybeSingle();
  if (parkError) {
    console.error("[notifications] park load failed", { campgroundId, parkError });
    return [];
  }

  const ids = new Set<string>();
  if (typeof park?.owner_id === "string" && isUuid(park.owner_id)) {
    ids.add(park.owner_id);
  }

  const { data: roles, error: roleError } = await admin
    .from("user_roles")
    .select("id, code")
    .in("code", ["admin", "platform_admin"]);
  if (roleError) {
    console.error("[notifications] role load failed", roleError);
    return [...ids];
  }
  const roleIds = (roles ?? [])
    .map((row) => (row as { id?: unknown }).id)
    .filter((id): id is number => typeof id === "number");
  if (roleIds.length === 0) return [...ids];

  const { data: admins, error: adminError } = await admin
    .from("profiles")
    .select("id")
    .in("role_id", roleIds)
    .is("deleted_at", null);
  if (adminError) {
    console.error("[notifications] admin load failed", adminError);
    return [...ids];
  }
  for (const row of (admins ?? []) as ParkOpsPerson[]) {
    if (typeof row.id === "string" && isUuid(row.id)) ids.add(row.id);
  }
  return [...ids];
}

export async function loadBookingNotifyContext(bookingId: string): Promise<{
  bookingId: string;
  guestUserId: string | null;
  campgroundId: string | null;
  parkName: string;
  siteName: string;
  guestName: string | null;
} | null> {
  if (!isUuid(bookingId)) return null;
  const admin = await adminClient();
  const { data, error } = await admin
    .from("bookings")
    .select(
      `
      id,
      user_id,
      profiles ( full_name, deleted_at ),
      sites (
        name,
        campground_id,
        campgrounds ( id, name )
      )
    `,
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (error || !data) {
    if (error) {
      console.error("[notifications] booking load failed", { bookingId, error });
    }
    return null;
  }
  const row = data as unknown as {
    id: string;
    user_id: string | null;
    profiles: { full_name: string | null; deleted_at: string | null } | null;
    sites: {
      name: string | null;
      campground_id: string | null;
      campgrounds: { id: string; name: string | null } | null;
    } | null;
  };
  const guestDeleted = Boolean(row.profiles?.deleted_at);
  return {
    bookingId: row.id,
    guestUserId:
      typeof row.user_id === "string" && isUuid(row.user_id) ? row.user_id : null,
    campgroundId:
      row.sites?.campgrounds?.id ?? row.sites?.campground_id ?? null,
    parkName: row.sites?.campgrounds?.name?.trim() || "",
    siteName: row.sites?.name?.trim() || "",
    guestName: guestDeleted ? null : row.profiles?.full_name?.trim() || null,
  };
}
