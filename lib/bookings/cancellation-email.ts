/**
 * Park-cancel guest email helpers (#233).
 * Edge Function: supabase/functions/send-booking-cancellation
 */

export const BOOKING_CANCELLATION_FUNCTION =
  "send-booking-cancellation" as const;

export type BookingCancellationInvokeBody = {
  booking_id: string;
};

export function buildBookingCancellationInvokeBody(input: {
  bookingId: string;
}): BookingCancellationInvokeBody {
  return { booking_id: input.bookingId };
}
