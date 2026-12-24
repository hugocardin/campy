import {
  NOTIFICATION_EMAIL_FUNCTION,
  buildNotificationEmailInvokeBody,
} from "@/lib/notifications/notification-email";

/**
 * Ask the Edge Function to send one event email. Never throws.
 */
export async function requestNotificationEmail(input: {
  eventKey: string;
  bookingId: string;
  recipientUserId: string;
}): Promise<void> {
  try {
    const { getSupabaseAdmin } = await import("@/lib/supabase/admin_server");
    const admin = getSupabaseAdmin();
    const invokeSecret =
      process.env.BOOKING_CONFIRMATION_INVOKE_SECRET?.trim() || "";
    const { error } = await admin.functions.invoke(NOTIFICATION_EMAIL_FUNCTION, {
      body: buildNotificationEmailInvokeBody(input),
      headers: invokeSecret
        ? { "x-campy-booking-email-secret": invokeSecret }
        : undefined,
    });
    if (error) {
      console.error("[notifications] event email invoke failed", {
        eventKey: input.eventKey,
        bookingId: input.bookingId,
        recipientUserId: input.recipientUserId,
        message: error.message,
      });
    }
  } catch (err) {
    console.error("[notifications] event email threw", {
      eventKey: input.eventKey,
      bookingId: input.bookingId,
      err,
    });
  }
}
