"use client";

import {
  createSeasonalBookingAction,
  simulateBookingPaymentAction,
} from "@/app/actions/bookings";
import BookingHoldCountdown from "@/components/booking/BookingHoldCountdown";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { BookingRpcRow } from "@/lib/bookings/rpc-row";
import { holdRemainingMs } from "@/lib/bookings/hold-countdown";
import { formatCampgroundPricePerNight } from "@/lib/campground-price";
import { formatCanadianDateTime } from "@/lib/format-locale";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { Link, useRouter } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";

type Props = {
  campgroundId: string;
  siteId: string;
  siteName: string;
  seasonId: string;
  seasonName: string;
  startDate: string;
  endDate: string;
  seasonalRate: number;
  currency: GuestPriceCurrency;
  initialHold: BookingRpcRow | null;
  serverNowMs: number;
  simulatedPaymentsEnabled: boolean;
};

export default function SeasonalBookClient({
  campgroundId,
  siteId,
  siteName,
  seasonId,
  seasonName,
  startDate,
  endDate,
  seasonalRate,
  currency,
  initialHold,
  serverNowMs,
  simulatedPaymentsEnabled,
}: Props) {
  const t = useTranslations("campgrounds.BookSitePage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const [hold, setHold] = useState<BookingRpcRow | null>(initialHold);
  const [guests, setGuests] = useState("2");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [nowMs, setNowMs] = useState(serverNowMs);

  useEffect(() => {
    const anchor = { serverMs: serverNowMs, clientMs: Date.now() };
    const tick = () => {
      setNowMs(anchor.serverMs + (Date.now() - anchor.clientMs));
    };
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [serverNowMs]);

  const holdRemaining = hold?.hold_expires_at
    ? holdRemainingMs(hold.hold_expires_at, nowMs)
    : null;

  const priceLabel =
    formatCampgroundPricePerNight(seasonalRate, locale, currency, {
      fractionDigits: 2,
    }) ?? "";
  const formatSeasonDate = (iso: string) =>
    formatCanadianDateTime(locale, new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  function createHold() {
    setError(null);
    const guestCount = Number(guests);
    startTransition(async () => {
      const result = await createSeasonalBookingAction({
        campgroundId,
        siteId,
        seasonId,
        guests: Number.isInteger(guestCount) ? guestCount : null,
      });
      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              tErrors,
              tc("error"),
              result.details,
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }
      setHold(result.data.booking);
      setNowMs(result.data.serverNowMs);
    });
  }

  function pay(success: boolean) {
    if (!hold) return;
    setError(null);
    startTransition(async () => {
      const result = await simulateBookingPaymentAction({
        campgroundId,
        siteId,
        bookingId: hold.id,
        success,
      });
      if (!result.success) {
        setError(
          withErrorReference(
            translateErrorCode(
              result.errorCode,
              tErrors,
              tc("error"),
              result.details,
            ),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }
      router.push(routes.profileBookings());
      router.refresh();
    });
  }

  if (!simulatedPaymentsEnabled) {
    return (
      <p className="text-sm text-muted-foreground">{t("bookSiteUnavailable")}</p>
    );
  }

  return (
    <div className="mx-auto grid max-w-xl gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("seasonalTitle", { site: siteName })}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>{t("seasonalSeason", { name: seasonName })}</p>
          <p>
            {t("seasonalDates", {
              start: formatSeasonDate(startDate),
              end: formatSeasonDate(endDate),
            })}
          </p>
          <p className="font-medium">{t("seasonalRate", { price: priceLabel })}</p>
          {!hold ? (
            <div className="space-y-2">
              <Label htmlFor="seasonal-guests">{t("seasonalGuests")}</Label>
              <Input
                id="seasonal-guests"
                inputMode="numeric"
                value={guests}
                onChange={(event) => setGuests(event.target.value)}
              />
              <Button type="button" onClick={createHold} disabled={pending}>
                {t("seasonalHoldCta")}
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <BookingHoldCountdown
                remainingMs={holdRemaining}
                label={t("holdCountdownLabel")}
                remainingLabel={t("holdCountdownRemaining")}
                expiredLabel={t("holdCountdownExpired")}
              />
              <p>{t("payStubNotice")}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => pay(true)} disabled={pending}>
                  {t("paySuccessCta")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => pay(false)}
                  disabled={pending}
                >
                  {t("payFailureCta")}
                </Button>
              </div>
            </div>
          )}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <Button asChild variant="ghost" size="sm">
            <Link
              href={routes.campgroundDetail(campgroundId, {
                stayType: "seasonal",
                seasonId,
              })}
            >
              {t("seasonalBack")}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
