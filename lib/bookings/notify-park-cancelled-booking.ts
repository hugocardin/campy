import { requestBookingCancellationEmail } from "@/lib/bookings/request-cancellation-email";

export type NotifyParkCancelledBookingDeps = {
  requestGuest?: typeof requestBookingCancellationEmail;
  notifyInApp?: (bookingId: string) => Promise<void>;
};

/**
 * After the park cancels: in-app notification plus the guest email.
 * Never throws — cancellation must succeed even if notify fails.
 * Critical event: both channels send unless a platform admin disables it.
 */
export async function notifyParkCancelledBooking(input: {
  bookingId: string;
  deps?: NotifyParkCancelledBookingDeps;
}): Promise<void> {
  const notifyInApp =
    input.deps?.notifyInApp ??
    (input.deps?.requestGuest
      ? async () => {}
      : async (bookingId: string) => {
          const { notifyParkCancelledBookingEvent } = await import(
            "@/lib/notifications/events"
          );
          await notifyParkCancelledBookingEvent(bookingId);
        });
  const requestGuest =
    input.deps?.requestGuest ?? requestBookingCancellationEmail;
  try {
    if (input.deps?.requestGuest) {
      await requestGuest({ bookingId: input.bookingId });
    } else {
      await notifyInApp(input.bookingId);
    }
  } catch (err) {
    console.error("[bookings] park-cancel guest notify threw", {
      bookingId: input.bookingId,
      err,
    });
  }
}
