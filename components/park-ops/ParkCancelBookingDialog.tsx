"use client";

import { parkCancelConfirmedBookingAction } from "@/app/actions/booking-cancel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useRouter } from "@/i18n/navigation";
import { BOOKING_CANCEL_REASON_MAX } from "@/lib/bookings/cancel-confirmed";
import { translateErrorCode } from "@/lib/errors";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  bookingId: string;
  siteName: string | null;
  canCancel: boolean;
  cancelReason: string | null;
};

export default function ParkCancelBookingDialog({
  campgroundId,
  bookingId,
  siteName,
  canCancel,
  cancelReason,
}: Props) {
  const t = useTranslations("campgrounds.AdminCampgroundBookingsPage");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function closeDialog() {
    if (pending) return;
    setOpen(false);
    setError(null);
    setReason("");
  }

  function submit() {
    const trimmed = reason.trim();
    if (trimmed === "") {
      setError(t("cancel.reasonRequired"));
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await parkCancelConfirmedBookingAction({
        campgroundId,
        bookingId,
        reason: trimmed,
      });
      if (!result.success) {
        setError(
          translateErrorCode(
            result.errorCode,
            tErrors,
            t("cancel.submitError"),
          ),
        );
        return;
      }
      setOpen(false);
      setReason("");
      router.refresh();
    });
  }

  if (!canCancel && !cancelReason) return null;

  return (
    <div className="mt-3 space-y-2" data-slot="cancel-booking-action">
      {cancelReason ? (
        <p className="text-sm text-muted-foreground">
          {t("cancel.storedReason", { reason: cancelReason })}
        </p>
      ) : null}
      {canCancel ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setOpen(true)}
          >
            {t("cancel.action")}
          </Button>
          {open ? (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
              role="dialog"
              aria-modal="true"
              aria-labelledby={`${reasonId}-title`}
            >
              <div className="w-full max-w-lg rounded-lg border bg-background p-6 shadow-lg">
                <h2
                  id={`${reasonId}-title`}
                  className="text-lg font-semibold tracking-tight"
                >
                  {t("cancel.title")}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  {t("cancel.description", {
                    site: siteName ?? t("siteUnavailable"),
                  })}
                </p>
                <div className="mt-4 space-y-1">
                  <Label htmlFor={reasonId}>{t("cancel.reasonLabel")}</Label>
                  <Textarea
                    id={reasonId}
                    value={reason}
                    maxLength={BOOKING_CANCEL_REASON_MAX}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder={t("cancel.reasonPlaceholder")}
                    required
                  />
                </div>
                {error ? (
                  <p className="mt-3 text-sm text-destructive">{error}</p>
                ) : null}
                <div className="mt-4 flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    onClick={closeDialog}
                  >
                    {t("cancel.keep")}
                  </Button>
                  <Button
                    type="button"
                    disabled={pending}
                    onClick={submit}
                    data-slot="park-cancel-confirm"
                  >
                    {pending ? t("cancel.saving") : t("cancel.confirm")}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
