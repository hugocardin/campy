"use client";

import {
  confirmPayAtParkBookingAction,
  createSeasonalBookingAction,
  simulateBookingPaymentAction,
} from "@/app/actions/bookings";
import { getBookingPaymentSnapshotAction } from "@/app/actions/booking-payment-snapshot";
import { PayAtParkNotice } from "@/components/booking/PayAtParkNotice";
import BookingHoldCountdown from "@/components/booking/BookingHoldCountdown";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { BookingRpcRow } from "@/lib/bookings/rpc-row";
import type { BookStayQuery } from "@/lib/bookings/book-query";
import { holdRemainingMs } from "@/lib/bookings/hold-countdown";
import { formatCampgroundPricePerNight } from "@/lib/campground-price";
import { formatCanadianDateTime } from "@/lib/format-locale";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import type { CampgroundBookingTerms } from "@/lib/owner-plans";
import type { BookingPaymentSnapshot } from "@/data/bookings/get-booking-payment-snapshot";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { Link, useRouter } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";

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
  initialStay?: BookStayQuery;
  maxGuests: number;
  serverNowMs: number;
  simulatedPaymentsEnabled: boolean;
  bookingTerms?: CampgroundBookingTerms | null;
  initialPayment?: BookingPaymentSnapshot | null;
};

function seededGuestCount(
  stay: BookStayQuery | undefined,
  maxGuests: number,
): number {
  const party =
    stay?.adults != null
      ? stay.adults + (stay.childAges?.length ?? 0)
      : stay?.guests;
  const fallback = Math.min(2, Math.max(1, maxGuests));
  const raw = party ?? fallback;
  return Math.min(Math.max(1, raw), Math.max(1, maxGuests));
}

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
  initialStay,
  maxGuests,
  serverNowMs,
  simulatedPaymentsEnabled,
  bookingTerms = null,
  initialPayment = null,
}: Props) {
  const t = useTranslations("campgrounds.BookSitePage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const seededGuests = seededGuestCount(initialStay, maxGuests);
  const [hold, setHold] = useState<BookingRpcRow | null>(initialHold);
  const [guests, setGuests] = useState(String(seededGuests));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [nowMs, setNowMs] = useState(serverNowMs);
  const [paymentChoice, setPaymentChoice] = useState<
    "online" | "pay_at_park" | null
  >(
    bookingTerms?.paymentMode === "pay_at_park"
      ? "pay_at_park"
      : bookingTerms?.paymentMode === "online"
        ? "online"
        : (initialPayment?.paymentMode ?? null),
  );
  const [paymentSnapshot, setPaymentSnapshot] =
    useState<BookingPaymentSnapshot | null>(initialPayment);
  const expiredHoldIdRef = useRef<string | null>(null);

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
  const holdExpired = holdRemaining === 0;

  useEffect(() => {
    if (!holdExpired || !hold || pending) return;
    if (expiredHoldIdRef.current === hold.id) return;
    expiredHoldIdRef.current = hold.id;
    setError(tErrors("BOOKING_HOLD_EXPIRED"));
    setHold(null);
    router.refresh();
  }, [holdExpired, hold, pending, router, tErrors]);

  const priceLabel =
    formatCampgroundPricePerNight(seasonalRate, locale, currency, {
      fractionDigits: 2,
    }) ?? "";
  const formatSeasonDate = (iso: string) =>
    formatCanadianDateTime(locale, new Date(`${iso}T00:00:00Z`), {
      dateStyle: "medium",
      timeZone: "UTC",
    });

  function seasonalErrorMessage(
    errorCode: string | undefined,
    details: Record<string, unknown> | undefined,
  ): string {
    const reason = typeof details?.reason === "string" ? details.reason : null;
    if (reason === "invalid_guests" || reason === "invalid_party") {
      return t("errors.invalidGuests");
    }
    if (reason === "over_capacity") {
      const liveMax =
        typeof details?.max === "number" && Number.isInteger(details.max)
          ? details.max
          : maxGuests;
      return t("errors.overCapacity", { max: liveMax });
    }
    if (reason === "invalid_pets") return t("errors.invalidPets");
    if (reason === "pets_not_allowed") return t("errors.petsNotAllowed");
    if (reason === "over_pet_capacity") {
      const liveMax =
        typeof details?.max === "number" && Number.isInteger(details.max)
          ? details.max
          : 0;
      return t("errors.overPetCapacity", { max: liveMax });
    }
    if (reason === "season_inactive") return t("errors.seasonInactive");
    if (reason === "season_park_mismatch") return t("errors.seasonParkMismatch");
    if (reason === "site_not_seasonal") return t("errors.siteNotSeasonal");
    if (reason === "missing_rate") return t("errors.missingRate");
    if (reason === "in_past") return t("errors.inPast");
    if (reason === "payment_mode_required") {
      return t("errors.paymentModeRequired");
    }
    return translateErrorCode(errorCode, tErrors, tc("error"), details);
  }

  function createHold() {
    setError(null);
    const trimmed = guests.trim();
    const guestCount = trimmed === "" ? Number.NaN : Number(trimmed);
    if (!Number.isInteger(guestCount) || guestCount < 1) {
      setError(t("errors.invalidGuests"));
      return;
    }
    const partyUnchanged =
      initialStay?.adults != null && guestCount === seededGuests;
    if (bookingTerms?.paymentMode === "both" && paymentChoice == null) {
      setError(t("errors.paymentModeRequired"));
      return;
    }
    startTransition(async () => {
      const result = await createSeasonalBookingAction({
        campgroundId,
        siteId,
        seasonId,
        guests: partyUnchanged ? null : guestCount,
        adults: partyUnchanged ? initialStay?.adults : null,
        childAges: partyUnchanged ? (initialStay?.childAges ?? []) : null,
        pets: initialStay?.pets ?? null,
        paymentMode: paymentChoice,
      });
      if (!result.success) {
        setError(
          withErrorReference(
            seasonalErrorMessage(result.errorCode, result.details),
            result.details,
            (errorId) => tc("errorReference", { errorId }),
          ),
        );
        return;
      }
      setPaymentSnapshot(null);
      const snapshot = await getBookingPaymentSnapshotAction(
        result.data.booking.id,
      );
      if (snapshot.success) setPaymentSnapshot(snapshot.data);
      setHold(result.data.booking);
      setNowMs(result.data.serverNowMs);
    });
  }

  function confirmPayAtPark() {
    if (!hold || holdExpired) return;
    setError(null);
    startTransition(async () => {
      const result = await confirmPayAtParkBookingAction({
        campgroundId,
        siteId,
        bookingId: hold.id,
      });
      if (!result.success) {
        setError(
          withErrorReference(
            seasonalErrorMessage(result.errorCode, result.details),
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

  function pay(success: boolean) {
    if (!hold || holdExpired) return;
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
            seasonalErrorMessage(result.errorCode, result.details),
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
              {bookingTerms?.paymentMode === "both" ? (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-medium">
                    {t("paymentModeChoiceLabel")}
                  </legend>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="seasonal-payment-mode"
                      checked={paymentChoice === "online"}
                      onChange={() => setPaymentChoice("online")}
                    />
                    {t("paymentModeOnline")}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="seasonal-payment-mode"
                      checked={paymentChoice === "pay_at_park"}
                      onChange={() => setPaymentChoice("pay_at_park")}
                    />
                    {t("paymentModePayAtPark")}
                  </label>
                </fieldset>
              ) : null}
              <PayAtParkNotice
                terms={bookingTerms}
                stayTotal={seasonalRate}
                requestedMode={paymentChoice}
                formatMoney={(amount) =>
                  formatCampgroundPricePerNight(amount, locale, currency, {
                    fractionDigits: 2,
                  }) ?? ""
                }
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
              <PayAtParkNotice
                terms={bookingTerms}
                stayTotal={Number(hold.total_price)}
                requestedMode={paymentChoice}
                formatMoney={(amount) =>
                  formatCampgroundPricePerNight(amount, locale, currency, {
                    fractionDigits: 2,
                  }) ?? ""
                }
                depositAmount={paymentSnapshot?.depositAmount}
                amountDueAtPark={paymentSnapshot?.amountDueAtPark}
                paymentMode={paymentSnapshot?.paymentMode}
              />
              <p>
                {paymentSnapshot?.paymentMode === "pay_at_park"
                  ? t("payAmountNow", {
                      total:
                        formatCampgroundPricePerNight(
                          Number(paymentSnapshot.depositAmount ?? 0),
                          locale,
                          currency,
                          { fractionDigits: 2 },
                        ) ?? "",
                    })
                  : t("payAmount", {
                      total:
                        formatCampgroundPricePerNight(
                          Number(hold.total_price),
                          locale,
                          currency,
                          { fractionDigits: 2 },
                        ) ?? "",
                    })}
              </p>
              <p>{t("payStubNotice")}</p>
              <div className="flex flex-wrap gap-2">
                {paymentSnapshot?.paymentMode === "pay_at_park" &&
                (paymentSnapshot.depositAmount ?? 0) === 0 ? (
                  <Button
                    type="button"
                    onClick={confirmPayAtPark}
                    disabled={pending || holdExpired}
                  >
                    {t("confirmPayAtParkCta")}
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      onClick={() => pay(true)}
                      disabled={pending || holdExpired}
                    >
                      {paymentSnapshot?.paymentMode === "pay_at_park"
                        ? t("payDepositSuccessCta")
                        : t("paySuccessCta")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => pay(false)}
                      disabled={pending || holdExpired}
                    >
                      {t("payFailureCta")}
                    </Button>
                  </>
                )}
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
