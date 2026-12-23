"use client";

import { startMessageThreadAction } from "@/app/actions/messages";
import MessageComposer from "@/components/messaging/MessageComposer";
import { translateErrorCode } from "@/lib/errors";
import { Link, useRouter } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { useTranslations } from "next-intl";

type BookingOption = {
  id: string;
  campgroundId: string;
  label: string;
};

type Props = {
  campgroundId: string;
  campgroundName: string;
  bookingId: string | null;
  bookings: BookingOption[];
  /** False when the park is not on the public guest catalog. */
  parkPublic: boolean;
};

export default function MessageComposeClient({
  campgroundId,
  campgroundName,
  bookingId,
  bookings,
  parkPublic,
}: Props) {
  const t = useTranslations("messaging");
  const tErrors = useTranslations("errors");
  const router = useRouter();

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        {bookingId
          ? t("composeBookingHint", { name: campgroundName })
          : t("composeParkHint", { name: campgroundName })}
      </p>

      {bookingId && parkPublic ? (
        <p>
          <Link
            href={routes.profileMessageCompose({ campgroundId })}
            className="text-sm text-link hover:underline"
          >
            {t("composeParkThreadLink")}
          </Link>
        </p>
      ) : null}

      {bookings.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">
            {bookingId ? t("composeOtherBookings") : t("composeBookingPicker")}
          </p>
          <ul className="flex flex-col gap-2">
            {bookings.map((booking) => {
              const selected = booking.id === bookingId;
              return (
                <li key={booking.id}>
                  {selected ? (
                    <span className="text-sm font-medium" aria-current="true">
                      {booking.label}
                      <span className="ml-2 text-muted-foreground">
                        {t("composeSelectedBooking")}
                      </span>
                    </span>
                  ) : (
                    <Link
                      href={routes.profileMessageCompose({
                        campgroundId: booking.campgroundId,
                        bookingId: booking.id,
                      })}
                      className="text-sm text-link hover:underline"
                    >
                      {booking.label}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <MessageComposer
        submitLabel={t("startCta")}
        pendingLabel={t("sending")}
        onSubmit={async (body) => {
          const result = await startMessageThreadAction({
            campgroundId,
            bookingId,
            body,
          });
          if (!result.success) {
            return {
              ok: false,
              error: translateErrorCode(
                result.errorCode,
                tErrors,
                t("sendFailed"),
              ),
            };
          }
          router.push(routes.profileMessageThread(result.data.threadId));
          return { ok: true };
        }}
      />
    </div>
  );
}
