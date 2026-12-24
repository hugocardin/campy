import "server-only";

import { requestBookingCancellationEmail } from "@/lib/bookings/request-cancellation-email";
import { isUuid } from "@/lib/is-uuid";
import {
  emitInAppNotifications,
  listParkOpsRecipientIds,
  loadBookingNotifyContext,
  notificationEmailAllowed,
} from "@/lib/notifications/deliver";
import { requestNotificationEmail } from "@/lib/notifications/request-email";
import { routes } from "@/lib/routes";

async function parkCancelReason(bookingId: string): Promise<string | null> {
  try {
    const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
    const admin = getSupabaseAdmin();
    const { data } = await admin
      .from("booking_cancellations")
      .select("reason, actor_role")
      .eq("booking_id", bookingId)
      .maybeSingle();
    if (!data || data.actor_role === "guest") return null;
    return typeof data.reason === "string" && data.reason.trim()
      ? data.reason.trim()
      : null;
  } catch (err) {
    console.error("[notifications] cancel reason load failed", { bookingId, err });
    return null;
  }
}

/** Park cancelled a confirmed booking: guest in-app + existing cancellation email. */
export async function notifyParkCancelledBookingEvent(
  bookingId: string,
): Promise<void> {
  const ctx = await loadBookingNotifyContext(bookingId);
  if (!ctx?.guestUserId) return;
  const reason = (await parkCancelReason(bookingId)) ?? "";
  await emitInAppNotifications({
    eventKey: "park_cancelled_booking",
    dedupeKey: bookingId,
    payload: {
      parkName: ctx.parkName,
      siteName: ctx.siteName,
      reason,
    },
    recipients: [
      { userId: ctx.guestUserId, href: routes.profileBookings() },
    ],
  });
  await requestBookingCancellationEmail({ bookingId });
}

/** Guest cancelled: notify park owner and campground admins. */
export async function notifyGuestCancelledBookingEvent(
  bookingId: string,
): Promise<void> {
  const ctx = await loadBookingNotifyContext(bookingId);
  if (!ctx?.campgroundId) return;
  const recipientIds = await listParkOpsRecipientIds(ctx.campgroundId);
  const href = routes.platformAdmin.campgroundBookings(ctx.campgroundId);
  await emitInAppNotifications({
    eventKey: "guest_cancelled_booking",
    dedupeKey: bookingId,
    payload: {
      parkName: ctx.parkName,
      siteName: ctx.siteName,
      guestName: ctx.guestName ?? "",
    },
    recipients: recipientIds.map((userId) => ({ userId, href })),
  });
  for (const userId of recipientIds) {
    if (!(await notificationEmailAllowed(userId, "guest_cancelled_booking"))) {
      continue;
    }
    await requestNotificationEmail({
      eventKey: "guest_cancelled_booking",
      bookingId,
      recipientUserId: userId,
    });
  }
}

/** New confirmed booking: in-app for park ops. Email stays on send-park-ops-email. */
export async function notifyNewBookingEvent(bookingId: string): Promise<void> {
  const ctx = await loadBookingNotifyContext(bookingId);
  if (!ctx?.campgroundId) return;
  const recipientIds = await listParkOpsRecipientIds(ctx.campgroundId);
  const href = routes.platformAdmin.campgroundBookings(ctx.campgroundId);
  await emitInAppNotifications({
    eventKey: "new_booking",
    dedupeKey: bookingId,
    payload: {
      parkName: ctx.parkName,
      siteName: ctx.siteName,
      guestName: ctx.guestName ?? "",
    },
    recipients: recipientIds.map((userId) => ({ userId, href })),
  });
}

/** Site move: guest in-app + email, always, unless the event is disabled. */
export async function notifyBookingMovedSiteEvent(input: {
  bookingId: string;
  fromSiteName?: string | null;
  toSiteName?: string | null;
}): Promise<void> {
  const ctx = await loadBookingNotifyContext(input.bookingId);
  if (!ctx?.guestUserId) return;
  let fromSite = input.fromSiteName?.trim() || "";
  let toSite = input.toSiteName?.trim() || ctx.siteName;
  let moveId = "";
  try {
    const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
    const admin = getSupabaseAdmin();
    const { data } = await admin
      .from("booking_site_moves")
      .select("id, from_site_id, to_site_id")
      .eq("booking_id", input.bookingId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (typeof data?.id === "string" && isUuid(data.id)) {
      moveId = data.id;
    }
    if (!fromSite || !toSite) {
      const ids = [data?.from_site_id, data?.to_site_id].filter(
        (id): id is string => typeof id === "string" && isUuid(id),
      );
      if (ids.length > 0) {
        const { data: sites } = await admin
          .from("sites")
          .select("id, name")
          .in("id", ids);
        const names = new Map(
          (sites ?? []).map((site) => [
            (site as { id: string }).id,
            (site as { name: string | null }).name?.trim() || "",
          ]),
        );
        if (!fromSite && typeof data?.from_site_id === "string") {
          fromSite = names.get(data.from_site_id) || "";
        }
        if (!input.toSiteName && typeof data?.to_site_id === "string") {
          toSite = names.get(data.to_site_id) || toSite;
        }
      }
    }
  } catch (err) {
    console.error("[notifications] site move lookup failed", {
      bookingId: input.bookingId,
      err,
    });
  }

  const dedupeKey = moveId || `${input.bookingId}:${toSite}`.slice(0, 200);

  await emitInAppNotifications({
    eventKey: "booking_moved_site",
    dedupeKey,
    payload: {
      parkName: ctx.parkName,
      fromSite,
      toSite,
    },
    recipients: [
      { userId: ctx.guestUserId, href: routes.profileBookings() },
    ],
  });

  if (await notificationEmailAllowed(ctx.guestUserId, "booking_moved_site")) {
    await requestNotificationEmail({
      eventKey: "booking_moved_site",
      bookingId: input.bookingId,
      recipientUserId: ctx.guestUserId,
    });
  }
}

export async function notifyNewMessageEvent(input: {
  messageId: string;
  threadId: string;
  senderUserId: string;
}): Promise<void> {
  if (!isUuid(input.messageId) || !isUuid(input.threadId)) return;
  try {
    const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from("message_threads")
      .select("id, guest_user_id, campground_id, campgrounds ( name, owner_id )")
      .eq("id", input.threadId)
      .maybeSingle();
    if (error || !data) {
      if (error) {
        console.error("[notifications] thread load failed", {
          threadId: input.threadId,
          error,
        });
      }
      return;
    }
    const thread = data as unknown as {
      id: string;
      guest_user_id: string;
      campground_id: string;
      campgrounds: { name: string | null; owner_id: string | null } | null;
    };
    const parkName = thread.campgrounds?.name?.trim() || "";
    const senderIsGuest = input.senderUserId === thread.guest_user_id;
    const recipients: { userId: string; href: string }[] = [];
    if (senderIsGuest) {
      const ids = await listParkOpsRecipientIds(thread.campground_id);
      for (const userId of ids) {
        if (userId === input.senderUserId) continue;
        recipients.push({
          userId,
          href: routes.platformAdmin.campgroundMessageThread(
            thread.campground_id,
            thread.id,
          ),
        });
      }
    } else if (thread.guest_user_id !== input.senderUserId) {
      recipients.push({
        userId: thread.guest_user_id,
        href: routes.profileMessageThread(thread.id),
      });
    }
    await emitInAppNotifications({
      eventKey: "new_message",
      dedupeKey: input.messageId,
      payload: { parkName },
      recipients,
    });
  } catch (err) {
    console.error("[notifications] new message notify threw", {
      messageId: input.messageId,
      err,
    });
  }
}
