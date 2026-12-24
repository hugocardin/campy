"use client";

import { cancelMyConfirmedBookingAction } from "@/app/actions/booking-cancel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/i18n/navigation";
import { translateErrorCode } from "@/lib/errors";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  bookingId: string;
  campgroundId: string | null;
  siteId: string;
};

export default function GuestCancelBookingDialog({
  bookingId,
  campgroundId,
  siteId,
}: Props) {
  const t = useTranslations("profile.BookingsPage");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function confirmCancel() {
    setError(null);
    startTransition(async () => {
      const result = await cancelMyConfirmedBookingAction({
        bookingId,
        campgroundId,
        siteId,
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
      router.refresh();
    });
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot="guest-cancel-booking"
        >
          {t("cancel.action")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("cancel.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("cancel.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {t("cancel.keep")}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              confirmCancel();
            }}
          >
            {pending ? t("cancel.saving") : t("cancel.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
