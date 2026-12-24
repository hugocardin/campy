export const NOTIFICATION_EMAIL_FUNCTION = "send-notification-email" as const;

export function buildNotificationEmailInvokeBody(input: {
  eventKey: string;
  bookingId: string;
  recipientUserId: string;
}): {
  event_key: string;
  booking_id: string;
  recipient_user_id: string;
} {
  return {
    event_key: input.eventKey,
    booking_id: input.bookingId,
    recipient_user_id: input.recipientUserId,
  };
}
