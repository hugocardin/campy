import { requestBookingCancellationEmail } from "@/lib/bookings/request-cancellation-email";

export type NotifyParkCancelledBookingDeps = {
  requestGuest?: typeof requestBookingCancellationEmail;
};

/**
 * After the park cancels: email the guest. Never throws — cancellation must
 * succeed even if mail fails.
 */
export async function notifyParkCancelledBooking(input: {
  bookingId: string;
  deps?: NotifyParkCancelledBookingDeps;
}): Promise<void> {
  const requestGuest =
    input.deps?.requestGuest ?? requestBookingCancellationEmail;
  try {
    await requestGuest({ bookingId: input.bookingId });
  } catch (err) {
    console.error("[bookings] park-cancel guest email threw", {
      bookingId: input.bookingId,
      err,
    });
  }
}
