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
};

export default function ParkPayAtParkActions({
  campgroundId,
  bookingId,
  canMark,
  paidAtPark,
}: Props) {
  const t = useTranslations("campgrounds.AdminCampgroundBookingsPage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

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
      router.refresh();
    });
  }

  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => mark("no_show")}
        >
          {t("markNoShow")}
        </Button>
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
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
