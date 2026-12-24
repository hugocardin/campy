import { requestBookingConfirmationEmail } from "@/lib/bookings/request-confirmation-email";
import { requestOwnerBookingNotification } from "@/lib/bookings/request-park-ops-email";
export type NotifyConfirmedBookingDeps = {
  stampLocale?: () => Promise<void>;
  requestGuest?: typeof requestBookingConfirmationEmail;
  requestOwner?: typeof requestOwnerBookingNotification;
  notifyInApp?: (bookingId: string) => Promise<void>;
};

/**
 * After a booking is confirmed: guest email and owner/admin notify in parallel.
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
  const notifyInApp =
    input.deps?.notifyInApp ??
    (input.deps?.requestOwner || input.deps?.requestGuest
      ? async () => {}
      : async (bookingId: string) => {
          const { notifyNewBookingEvent } = await import(
            "@/lib/notifications/events"
          );
          await notifyNewBookingEvent(bookingId);
        });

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

  const [guestResult, ownerResult, inAppResult] = await Promise.allSettled([
    requestGuest({
      bookingId: input.bookingId,
      locale: input.locale,
    }),
    requestOwner({ bookingId: input.bookingId }),
    notifyInApp(input.bookingId),
  ]);

  if (guestResult.status === "rejected") {
    console.error("[bookings] guest confirmation email threw", {
      bookingId: input.bookingId,
      err: guestResult.reason,
    });
  }
  if (ownerResult.status === "rejected") {
    console.error("[bookings] owner booking notification threw", {
      bookingId: input.bookingId,
      err: ownerResult.reason,
    });
  }
  if (inAppResult.status === "rejected") {
    console.error("[bookings] owner in-app notification threw", {
      bookingId: input.bookingId,
      err: inAppResult.reason,
    });
  }
}
