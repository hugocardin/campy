"use client";

import { markPayAtParkBookingAction } from "@/app/actions/pay-at-park";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/i18n/navigation";
import { translateErrorCode } from "@/lib/errors";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  bookingId: string;
  canMark: boolean;
  paidAtPark: boolean;
  canMarkNoShow: boolean;
};

export default function ParkPayAtParkActions({
  campgroundId,
  bookingId,
  canMark,
  paidAtPark,
  canMarkNoShow,
}: Props) {
  const t = useTranslations("campgrounds.AdminCampgroundBookingsPage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [confirmNoShow, setConfirmNoShow] = useState(false);
  const [pending, startTransition] = useTransition();
  const showNoShow = canMark && canMarkNoShow && !paidAtPark;

  if (!canMark) {
    return paidAtPark ? (
      <p className="text-xs text-muted-foreground">{t("paidAtParkMarked")}</p>
    ) : null;
  }

  function mark(next: "no_show" | "paid_at_park") {
    setError(null);
    startTransition(async () => {
      const result = await markPayAtParkBookingAction({
        campgroundId,
        bookingId,
        mark: next,
      });
      if (!result.success) {
        setError(translateErrorCode(result.errorCode, tErrors, tc("error"), result.details));
        return;
      }
      setConfirmNoShow(false);
      router.refresh();
    });
  }

  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {showNoShow ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setError(null);
              setConfirmNoShow(true);
            }}
          >
            {t("markNoShow")}
          </Button>
        ) : null}
        {paidAtPark ? (
          <p className="self-center text-xs text-muted-foreground">
            {t("paidAtParkMarked")}
          </p>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => mark("paid_at_park")}
          >
            {t("markPaidAtPark")}
          </Button>
        )}
      </div>
      {confirmNoShow && showNoShow ? (
        <div className="space-y-2 rounded-md border border-border/60 p-2">
          <p className="text-sm font-medium">{t("noShowConfirmTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("noShowConfirmBody")}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={pending}
              onClick={() => mark("no_show")}
            >
              {t("noShowConfirmAction")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setConfirmNoShow(false)}
            >
              {tc("cancel")}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
