"use client";

import {
  cancelPendingBookingHoldAction,
  createBookingAction,
  simulateBookingPaymentAction,
} from "@/app/actions/bookings";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { BookingRpcRow } from "@/lib/bookings/rpc-row";
import {
  bookStayQueryEquals,
  parseBookStayQuery,
  type BookStayQuery,
} from "@/lib/bookings/book-query";
import {
  BOOKING_MAX_NIGHTS,
  CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY,
  estimateStayTotal,
  parseCreateBookingStay,
  type ParseCreateBookingStayReason,
} from "@/lib/bookings/create";
import { formatCampgroundPricePerNight } from "@/lib/campground-price";
import type { GuestPriceCurrency } from "@/lib/campground-price";
import { canadianIntlLocale } from "@/lib/format-locale";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import {
  GUEST_COUNT_MAX,
  GUEST_COUNT_MIN,
  formatGuestCountParam,
  parseGuestCount,
} from "@/lib/guest-count";
import { routes } from "@/lib/routes";
import {
  inclusiveLastNight,
  isIsoDateString,
} from "@/lib/site-availability-blocks";
import {
  pricingRulesHavePerPerson,
  siteEffectiveNightlyPrice,
} from "@/lib/site-effective-price";
import type { PricingRulesObject } from "@/lib/site-pricing-rules";
import { PASSWORD_MANAGER_IGNORE_PROPS } from "@/lib/password-manager-ignore";
import { Link, getPathname, useRouter } from "@/i18n/navigation";
import { Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";

type Props = {
  campgroundId: string;
  campgroundName: string;
  siteId: string;
  siteName: string;
  /** Listed base nightly (`sites.price_per_night_base`). */
  pricePerNight: number;
  /** Optional weekend/season rules — same object booking RPC evaluates. */
  pricingRules?: PricingRulesObject;
  minStayNights: number;
  /** Site capacity (`sites.max_guests`); book rejects guests above this. */
  maxGuests: number;
  currency: GuestPriceCurrency;
  /** Resume pay step after refresh when a live pending hold exists. */
  initialHold?: BookingRpcRow | null;
  /** Stay nights restored from the book URL after auth (D6). */
  initialStay?: BookStayQuery;
  /** App host must set CAMPY_SIMULATED_PAYMENTS=1 for D5 stub pay. */
  simulatedPaymentsEnabled: boolean;
};

type Step = "dates" | "pay" | "confirmed";

function isParseReason(
  value: unknown,
): value is ParseCreateBookingStayReason {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(
      CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY,
      value,
    )
  );
}

export default function BookSiteClient({
  campgroundId,
  campgroundName,
  siteId,
  siteName,
  pricePerNight,
  pricingRules,
  minStayNights,
  maxGuests,
  currency,
  initialHold = null,
  initialStay = {},
  simulatedPaymentsEnabled,
}: Props) {
  const t = useTranslations("campgrounds.BookSitePage");
  const tErrors = useTranslations("errors");
  const tc = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();

  const [isPending, startTransition] = useTransition();
  const [banner, setBanner] = useState<{
    kind: "error" | "notice";
    content: ReactNode;
  } | null>(null);
  // Live pending hold wins over URL stay so pay resume is consistent; the
  // effect below rewrites the URL to the hold nights when they differ.
  const seededCheckIn = initialHold?.check_in ?? initialStay.checkIn ?? "";
  const seededLastNight = initialHold
    ? inclusiveLastNight(initialHold.check_out)
    : (initialStay.lastNight ?? "");
  const seededGuests =
    initialHold?.guest_count != null
      ? initialHold.guest_count
      : initialStay.guests;
  // Seed the ref from the *URL* stay (not hold) so a mismatched deep link is
  // rewritten to the held nights on mount; location.search makes a no-op when equal.
  const urlStay: BookStayQuery = {
    ...(isIsoDateString(initialStay.checkIn ?? "")
      ? { checkIn: initialStay.checkIn }
      : {}),
    ...(isIsoDateString(initialStay.lastNight ?? "")
      ? { lastNight: initialStay.lastNight }
      : {}),
    ...(initialStay.guests != null ? { guests: initialStay.guests } : {}),
  };

  const [checkIn, setCheckIn] = useState(seededCheckIn);
  const [lastNight, setLastNight] = useState(seededLastNight);
  const [guestsDraft, setGuestsDraft] = useState(
    formatGuestCountParam(seededGuests) ?? "",
  );
  const guestsRequired = pricingRulesHavePerPerson(pricingRules ?? {});
  const [step, setStep] = useState<Step>(
    initialHold && simulatedPaymentsEnabled ? "pay" : "dates",
  );
  const [hold, setHold] = useState<BookingRpcRow | null>(
    simulatedPaymentsEnabled ? initialHold : null,
  );
  const lastBookHrefRef = useRef(
    routes.campgroundSiteBook(campgroundId, siteId, urlStay),
  );

  const guests = parseGuestCount(guestsDraft);

  // Keep stay nights + guests on the book URL so auth / refresh restores them
  // (D6 / A23). history.replaceState(null, …) avoids an RSC refetch; pass null
  // so Next's patched replaceState syncs canonicalUrl (state with __NA
  // early-returns).
  useEffect(() => {
    const nextStay: BookStayQuery = {
      ...(isIsoDateString(checkIn) ? { checkIn } : {}),
      ...(isIsoDateString(lastNight) ? { lastNight } : {}),
      ...(guests != null ? { guests } : {}),
    };
    const href = routes.campgroundSiteBook(campgroundId, siteId, nextStay);
    if (lastBookHrefRef.current === href) {
      return;
    }
    if (
      typeof window !== "undefined" &&
      bookStayQueryEquals(
        parseBookStayQuery(new URLSearchParams(window.location.search)),
        nextStay,
      )
    ) {
      lastBookHrefRef.current = href;
      return;
    }
    lastBookHrefRef.current = href;
    const localizedPath = getPathname({ href, locale });
    window.history.replaceState(null, "", localizedPath);
  }, [campgroundId, siteId, checkIn, lastNight, guests, locale]);

  const clearBanner = () => setBanner(null);
  const showError = (content: ReactNode) =>
    setBanner({ kind: "error", content });
  const showHoldGoneNotice = () =>
    setBanner({
      kind: "notice",
      content: t.rich("holdNoLongerActive", {
        link: (chunks) => (
          <Link
            href={routes.profileBookings()}
            className="underline underline-offset-2"
          >
            {chunks}
          </Link>
        ),
      }),
    });

  // Live region lives outside step cards so content updates announce after pay→dates.
  const bannerNode = (
    <div
      className={
        banner?.kind === "notice"
          ? "text-sm text-muted-foreground"
          : banner?.kind === "error"
            ? "text-sm text-destructive"
            : "sr-only"
      }
      aria-live={banner?.kind === "error" ? "assertive" : "polite"}
      aria-atomic="true"
    >
      {banner?.content ?? null}
    </div>
  );

  const preview = useMemo(
    () =>
      parseCreateBookingStay(
        { checkIn, lastNight },
        { minStayNights },
      ),
    [checkIn, lastNight, minStayNights],
  );

  const estimate =
    preview.ok
      ? estimateStayTotal(
          pricePerNight,
          pricingRules ?? {},
          preview.checkIn,
          preview.checkOut,
          guests,
        )
      : null;

  const averageNightly =
    preview.ok
      ? siteEffectiveNightlyPrice(
          pricePerNight,
          pricingRules ?? {},
          preview.checkIn,
          preview.checkOut,
          guests,
        )
      : null;
  const showAverage =
    averageNightly != null &&
    Math.round(averageNightly * 100) !== Math.round(pricePerNight * 100);

  const messageForReason = (reason: ParseCreateBookingStayReason) => {
    const key = CREATE_BOOKING_PARSE_REASON_MESSAGE_KEY[reason];
    if (reason === "too_long") {
      return t(key, { max: BOOKING_MAX_NIGHTS });
    }
    if (reason === "below_min_stay") {
      return t(key, { min: minStayNights });
    }
    return t(key);
  };

  const showActionError = (
    errorCode: Parameters<typeof translateErrorCode>[0],
    details?: Record<string, unknown>,
  ) => {
    if (details?.reason === "guests_required") {
      showError(t("errors.guestsRequired"));
      return;
    }
    if (details?.reason === "invalid_guests") {
      showError(
        t("errors.invalidGuests", {
          min: GUEST_COUNT_MIN,
          max: Math.min(GUEST_COUNT_MAX, maxGuests),
        }),
      );
      return;
    }
    if (details?.reason === "over_capacity") {
      const liveMax =
        typeof details.max === "number" && Number.isInteger(details.max)
          ? details.max
          : maxGuests;
      showError(t("errors.overCapacity", { max: liveMax }));
      return;
    }
    if (details && isParseReason(details.reason)) {
      showError(messageForReason(details.reason));
      return;
    }
    showError(
      withErrorReference(
        translateErrorCode(errorCode, tErrors, tc("error"), details),
        details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  };

  const resetToDates = (
    row?: BookingRpcRow | null,
    opts?: { clearDates?: boolean },
  ) => {
    if (opts?.clearDates) {
      setCheckIn("");
      setLastNight("");
    } else if (row) {
      setCheckIn(row.check_in);
      setLastNight(inclusiveLastNight(row.check_out));
    }
    setHold(null);
    setStep("dates");
  };

  const onHold = () => {
    clearBanner();
    if (!simulatedPaymentsEnabled) {
      showError(t("paymentsUnavailable"));
      return;
    }
    if (!preview.ok) {
      showError(messageForReason(preview.reason));
      return;
    }
    if (guestsRequired && guests == null) {
      showError(t("errors.guestsRequired"));
      return;
    }
    if (guests != null && guests > maxGuests) {
      showError(t("errors.overCapacity", { max: maxGuests }));
      return;
    }
    startTransition(async () => {
      const result = await createBookingAction({
        campgroundId,
        siteId,
        checkIn,
        lastNight,
        guests,
      });
      if (!result.success) {
        showActionError(result.errorCode, result.details);
        return;
      }
      setHold(result.data);
      setStep("pay");
    });
  };

  const onPay = (success: boolean) => {
    if (!hold) return;
    clearBanner();
    startTransition(async () => {
      const currentHold = hold;
      const result = await simulateBookingPaymentAction({
        campgroundId,
        siteId,
        bookingId: currentHold.id,
        success,
      });
      if (!result.success) {
        const reason =
          result.details && typeof result.details.reason === "string"
            ? result.details.reason
            : null;
        if (
          result.errorCode === "BOOKING_PAYMENT_FAILED" ||
          result.errorCode === "BOOKING_HOLD_EXPIRED"
        ) {
          showActionError(result.errorCode, result.details);
          resetToDates(currentHold);
          router.refresh();
          return;
        }
        if (result.errorCode === "DB_NOT_FOUND" || reason === "not_pending") {
          // May already be confirmed elsewhere — clear dates so we don't invite a re-hold.
          showHoldGoneNotice();
          resetToDates(null, { clearDates: true });
          router.refresh();
          return;
        }
        showActionError(result.errorCode, result.details);
        return;
      }
      setHold(result.data);
      setStep("confirmed");
      router.refresh();
    });
  };

  const onChangeDates = () => {
    if (!hold) return;
    clearBanner();
    startTransition(async () => {
      const currentHold = hold;
      const result = await cancelPendingBookingHoldAction({
        campgroundId,
        siteId,
        bookingId: currentHold.id,
      });
      if (!result.success) {
        const reason =
          result.details && typeof result.details.reason === "string"
            ? result.details.reason
            : null;
        // Hold already gone (other tab / sweep / confirmed) — leave pay step.
        if (result.errorCode === "BOOKING_HOLD_EXPIRED") {
          // Cancel committed; treat like success for Change dates.
          resetToDates(currentHold);
          router.refresh();
          return;
        }
        if (result.errorCode === "DB_NOT_FOUND" || reason === "not_pending") {
          showHoldGoneNotice();
          resetToDates(null, { clearDates: true });
          router.refresh();
          return;
        }
        showActionError(result.errorCode, result.details);
        return;
      }
      resetToDates(result.data);
      router.refresh();
    });
  };

  const formatMoney = (amount: number) =>
    formatCampgroundPricePerNight(amount, locale, currency, {
      fractionDigits: 2,
    }) ?? "";

  return (
    <div className="space-y-6 max-w-xl">
      <Card>
        <CardHeader>
          <CardTitle>{t("summaryTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>
            <span className="text-muted-foreground">{t("campgroundLabel")}: </span>
            {campgroundName}
          </p>
          <p>
            <span className="text-muted-foreground">{t("siteLabel")}: </span>
            {siteName}
          </p>
          <p>
            <span className="text-muted-foreground">
              {t("pricePerNightLabel")}:{" "}
            </span>
            {formatMoney(pricePerNight)}
          </p>
          {showAverage && averageNightly != null ? (
            <p>
              <span className="text-muted-foreground">
                {t("averagePerNightLabel")}:{" "}
              </span>
              {formatMoney(averageNightly)}
            </p>
          ) : null}
          <p>
            <span className="text-muted-foreground">{t("minStayLabel")}: </span>
            {t("minStayValue", { count: minStayNights })}
          </p>
        </CardContent>
      </Card>

      {bannerNode}

      {step === "dates" ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("datesTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("datesDescription")}
            </p>
            {!simulatedPaymentsEnabled ? (
              <p className="text-sm rounded-md border border-dashed border-muted-foreground/40 bg-muted/40 px-3 py-2">
                {t("paymentsUnavailable")}
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="check_in">{t("checkInLabel")}</Label>
                <Input
                  id="check_in"
                  type="date"
                  value={checkIn}
                  onChange={(e) => setCheckIn(e.target.value)}
                  disabled={isPending || !simulatedPaymentsEnabled}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="last_night">{t("lastNightLabel")}</Label>
                <Input
                  id="last_night"
                  type="date"
                  value={lastNight}
                  min={checkIn || undefined}
                  onChange={(e) => setLastNight(e.target.value)}
                  disabled={isPending || !simulatedPaymentsEnabled}
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="guests">
                  {guestsRequired ? t("guestsLabelRequired") : t("guestsLabel")}
                </Label>
                <Input
                  id="guests"
                  type="number"
                  inputMode="numeric"
                  min={GUEST_COUNT_MIN}
                  max={Math.min(GUEST_COUNT_MAX, maxGuests)}
                  step={1}
                  className="w-28"
                  placeholder={t("guestsPlaceholder")}
                  value={guestsDraft}
                  onChange={(e) => setGuestsDraft(e.target.value)}
                  disabled={isPending || !simulatedPaymentsEnabled}
                  required={guestsRequired}
                  aria-required={guestsRequired}
                  autoComplete="off"
                  {...PASSWORD_MANAGER_IGNORE_PROPS}
                />
                <p className="text-xs text-muted-foreground">
                  {t(guestsRequired ? "guestsHintRequired" : "guestsHint", {
                    min: GUEST_COUNT_MIN,
                    max: Math.min(GUEST_COUNT_MAX, maxGuests),
                    siteMax: maxGuests,
                  })}
                </p>
              </div>
            </div>
            {preview.ok && estimate != null ? (
              <p className="text-sm">
                {t("estimate", {
                  nights: preview.nights,
                  total: formatMoney(estimate),
                })}
              </p>
            ) : null}
            <Button
              onClick={onHold}
              disabled={
                isPending ||
                !preview.ok ||
                !simulatedPaymentsEnabled ||
                (guestsRequired && guests == null) ||
                (guests != null && guests > maxGuests)
              }
            >
              {isPending ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
                  {t("holding")}
                </>
              ) : (
                t("holdCta")
              )}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {step === "pay" && hold ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("payTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm rounded-md border border-dashed border-muted-foreground/40 bg-muted/40 px-3 py-2">
              {t("payStubNotice")}
            </p>
            <p className="text-sm">
              {t("payAmount", { total: formatMoney(Number(hold.total_price)) })}
            </p>
            {hold.hold_expires_at ? (
              <p className="text-xs text-muted-foreground">
                {t("holdExpires", {
                  when: new Date(hold.hold_expires_at).toLocaleString(
                    canadianIntlLocale(locale),
                  ),
                })}
              </p>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button onClick={() => onPay(true)} disabled={isPending}>
                {isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
                ) : null}
                {t("paySuccessCta")}
              </Button>
              <Button
                variant="outline"
                onClick={() => onPay(false)}
                disabled={isPending}
              >
                {t("payFailureCta")}
              </Button>
              <Button
                variant="ghost"
                onClick={onChangeDates}
                disabled={isPending}
              >
                {isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />
                ) : null}
                {t("changeDatesCta")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === "confirmed" && hold ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("confirmedTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("confirmedDescription")}
            </p>
            <p className="text-sm">
              {t("confirmedTotal", {
                total: formatMoney(Number(hold.total_price)),
              })}
            </p>
            <Button asChild>
              <Link href={routes.profileBookings()}>{t("myBookingsCta")}</Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
