import { requestBookingConfirmationEmail } from "@/lib/bookings/request-confirmation-email";
import { requestOwnerBookingNotification } from "@/lib/bookings/request-park-ops-email";

export type NotifyConfirmedBookingDeps = {
  stampLocale?: () => Promise<void>;
  requestGuest?: typeof requestBookingConfirmationEmail;
  requestOwner?: typeof requestOwnerBookingNotification;
};

/**
 * After a booking is confirmed: guest email, then owner/admin notify.
 * Never throws — confirmation must succeed even if mail fails.
 */
export async function notifyConfirmedBooking(input: {
  bookingId: string;
  locale?: string | null;
  deps?: NotifyConfirmedBookingDeps;
}): Promise<void> {
  const stampLocale = input.deps?.stampLocale;
  const requestGuest =
    input.deps?.requestGuest ?? requestBookingConfirmationEmail;
  const requestOwner =
    input.deps?.requestOwner ?? requestOwnerBookingNotification;

  if (stampLocale) {
    try {
      await stampLocale();
    } catch (err) {
      console.warn("[bookings] confirmation_locale stamp threw", {
        bookingId: input.bookingId,
        err,
      });
    }
  }

  try {
    await requestGuest({
      bookingId: input.bookingId,
      locale: input.locale,
    });
  } catch (err) {
    console.error("[bookings] guest confirmation email threw", {
      bookingId: input.bookingId,
      err,
    });
  }

  try {
    await requestOwner({ bookingId: input.bookingId });
  } catch (err) {
    console.error("[bookings] owner booking notification threw", {
      bookingId: input.bookingId,
      err,
    });
  }
}
