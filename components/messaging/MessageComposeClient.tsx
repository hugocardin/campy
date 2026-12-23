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
};

export default function MessageComposeClient({
  campgroundId,
  campgroundName,
  bookingId,
  bookings,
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

      {bookings.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t("composeBookingPicker")}</p>
          <ul className="flex flex-col gap-2">
            {bookings.map((booking) => (
              <li key={booking.id}>
                <Link
                  href={routes.profileMessageCompose({
                    campgroundId: booking.campgroundId,
                    bookingId: booking.id,
                  })}
                  className="text-sm text-link hover:underline"
                >
                  {booking.label}
                </Link>
              </li>
            ))}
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
