import GuestCancelBookingDialog from "@/components/booking/GuestCancelBookingDialog";
import MyBookingHoldActions from "@/components/booking/MyBookingHoldActions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { parseGuestPriceCurrency } from "@/lib/campground-price";
import { formatGuestCheckoutPrice } from "@/lib/currency-exchange";
import { loadDisplayCurrencyState } from "@/lib/display-currency";
import {
  canadianIntlLocale,
  formatCanadianDateTime,
} from "@/lib/format-locale";
import {
  isConfirmedBookingCancellable,
  isParkCancelledByPark,
  parkTodayForCancel,
} from "@/lib/bookings/cancel-confirmed";
import {
  bookStayQueryFromMyBooking,
  displayStatusForMyBooking,
  partyPeopleCount,
  type MyBookingDisplayStatus,
  type MyBookingListItem,
} from "@/lib/bookings/my-bookings-list";
import { routes } from "@/lib/routes";
import { inclusiveLastNight, isIsoDateString } from "@/lib/site-availability-blocks";
import { cn } from "@/lib/utils";
import { getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "profile.BookingsPage" as const;

const STATUS_BADGE_CLASS: Record<MyBookingDisplayStatus, string> = {
  pending: "border-warning/40 bg-warning/15 text-warning",
  confirmed: "border-primary-border bg-primary-soft text-primary",
  cancelled: "border-border bg-muted text-muted-foreground",
  refunded: "border-border bg-muted text-muted-foreground",
  expired: "border-destructive/40 bg-destructive/10 text-destructive",
  past: "border-border bg-secondary text-secondary-foreground",
  renewal_hold: "border-warning/40 bg-warning/15 text-warning",
  no_show: "border-border bg-muted text-muted-foreground",
};

const STATUS_COPY = {
  pending: "status.pending",
  confirmed: "status.confirmed",
  cancelled: "status.cancelled",
  refunded: "status.refunded",
  expired: "status.expired",
  past: "status.past",
  renewal_hold: "status.renewal_hold",
  no_show: "status.no_show",
} as const satisfies Record<MyBookingDisplayStatus, string>;

function formatStayDate(locale: string, iso: string): string {
  return isIsoDateString(iso)
    ? formatCanadianDateTime(locale, new Date(`${iso}T00:00:00Z`), {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : iso;
}

function formatBookingAmount(
  amount: number,
  locale: string,
  currency: string | null,
  display: Awaited<ReturnType<typeof loadDisplayCurrencyState>>,
): string | null {
  if (!Number.isFinite(amount)) return null;
  const knownCurrency = parseGuestPriceCurrency(currency);
  if (!knownCurrency) {
    return new Intl.NumberFormat(canadianIntlLocale(locale), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }
  return formatGuestCheckoutPrice(
    amount,
    locale,
    knownCurrency,
    display.currency,
    display.rates,
    { fractionDigits: 2 },
  );
}

type Props = {
  booking: MyBookingListItem;
  locale: string;
  nowMs: number;
  todayUtc: string;
};

export default async function MyBookingCard({
  booking,
  locale,
  nowMs,
  todayUtc,
}: Props) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const displayCurrency = await loadDisplayCurrencyState();
  const displayStatus = displayStatusForMyBooking(booking, nowMs, todayUtc);
  const people = partyPeopleCount(booking);
  const lastNight = inclusiveLastNight(booking.checkOut);
  const listingCurrency = parseGuestPriceCurrency(booking.currency);
  const amount = formatBookingAmount(
    booking.totalPrice,
    locale,
    booking.currency,
    displayCurrency,
  );
  const parkHref =
    booking.campgroundPublic && booking.campgroundId
      ? routes.campgroundDetail(booking.campgroundId)
      : null;
  const checkoutHref =
    booking.campgroundPublic &&
    booking.campgroundId &&
    displayStatus === "pending"
      ? routes.campgroundSiteBook(
          booking.campgroundId,
          booking.siteId,
          bookStayQueryFromMyBooking(booking),
        )
      : null;
  // Stays available after the guest leaves checkout, including inactive parks.
  const messageHref = booking.campgroundId
    ? routes.profileMessageCompose({
        campgroundId: booking.campgroundId,
        bookingId: booking.id,
      })
    : null;
  const showHoldActions = Boolean(
    displayStatus === "pending" && booking.holdExpiresAt && checkoutHref,
  );
  const parkToday = parkTodayForCancel(booking.parkTimezone, new Date(nowMs));
  const showGuestCancel = isConfirmedBookingCancellable(booking, parkToday);
  const parkCancelled = isParkCancelledByPark(booking.cancellation);

  const partyLabel = (() => {
    if (booking.adultCount != null) {
      const children = booking.childAges?.length ?? 0;
      const party = t("partyAdultsChildren", {
        adults: booking.adultCount,
        children,
      });
      if (children === 1 && booking.childAges) {
        return t("partyWithAge", {
          party,
          age: booking.childAges[0],
        });
      }
      if (children > 1 && booking.childAges) {
        return t("partyWithAges", {
          party,
          ages: booking.childAges.join(", "),
        });
      }
      return party;
    }
    if (people != null) {
      return t("partyGuests", { count: people });
    }
    return t("partyUnknown");
  })();

  const petsLabel =
    booking.petCount == null
      ? t("petsUnknown")
      : booking.petCount <= 0
        ? t("petsNone")
        : booking.petFeeTotal != null && booking.petFeeTotal > 0
          ? t("petsWithFee", {
              count: booking.petCount,
              fee:
                formatBookingAmount(
                  booking.petFeeTotal,
                  locale,
                  booking.currency,
                  displayCurrency,
                ) ?? "",
            })
          : t("petsCount", { count: booking.petCount });

  return (
    <Card className="border-border/60 shadow-sm">
      <CardContent className="space-y-4 p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            {parkHref && booking.campgroundName ? (
              <Link
                href={parkHref}
                className="text-lg font-semibold tracking-tight hover:underline"
              >
                {booking.campgroundName}
              </Link>
            ) : (
              <p className="text-lg font-semibold tracking-tight">
                {booking.campgroundName ?? t("parkUnavailable")}
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              {booking.siteName ?? t("siteUnavailable")}
            </p>
          </div>
          <Badge
            className={cn("w-fit shrink-0", STATUS_BADGE_CLASS[displayStatus])}
          >
            {t(STATUS_COPY[displayStatus])}
          </Badge>
        </div>

        <dl className="grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("datesLabel")}
            </dt>
            <dd className="text-sm font-medium">
              {booking.stayType === "seasonal"
                ? t("seasonDatesValue", {
                    start: formatStayDate(locale, booking.checkIn),
                    end: formatStayDate(locale, lastNight),
                  })
                : booking.nights === 1
                  ? t("datesValueOneNight", {
                      checkIn: formatStayDate(locale, booking.checkIn),
                      checkOut: formatStayDate(locale, booking.checkOut),
                    })
                  : t("datesValue", {
                      checkIn: formatStayDate(locale, booking.checkIn),
                      lastNight: formatStayDate(locale, lastNight),
                      checkOut: formatStayDate(locale, booking.checkOut),
                    })}
            </dd>
            <dd className="text-xs text-muted-foreground">
              {booking.stayType === "seasonal"
                ? t("stayTypeSeasonal")
                : t("stayTypeNightly")}
            </dd>
            {booking.stayType === "seasonal" ? null : (
              <dd className="text-xs text-muted-foreground">
                {t("nightsValue", { count: booking.nights })}
              </dd>
            )}
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("partyLabel")}
            </dt>
            <dd className="text-sm font-medium">{partyLabel}</dd>
            <dd className="text-xs text-muted-foreground">{petsLabel}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("amountLabel")}
            </dt>
            <dd className="text-sm font-semibold tracking-tight">
              {amount
                ? listingCurrency
                  ? amount
                  : t("amountWithoutCurrency", { amount })
                : t("amountUnknown")}
            </dd>
            {booking.paymentMode === "pay_at_park" ? (
              <dd className="text-xs text-muted-foreground">
                {(booking.depositAmount ?? 0) > 0
                  ? t("payAtParkSplit", {
                      now:
                        formatBookingAmount(
                          booking.depositAmount ?? 0,
                          locale,
                          booking.currency,
                          displayCurrency,
                        ) ?? "",
                      park:
                        formatBookingAmount(
                          booking.amountDueAtPark ?? 0,
                          locale,
                          booking.currency,
                          displayCurrency,
                        ) ?? "",
                    })
                  : t("payAtParkNoDeposit")}
              </dd>
            ) : null}
            {listingCurrency &&
            listingCurrency !== displayCurrency.currency ? (
              <dd className="text-xs text-muted-foreground">
                {t("paymentInLocalCurrency", {
                  currency: listingCurrency,
                })}
              </dd>
            ) : null}
            {booking.paidAtParkAt ? (
              <dd className="text-xs text-muted-foreground">
                {t("paidAtParkMarked")}
              </dd>
            ) : null}
          </div>
        </dl>

        {parkCancelled ? (
          <div className="space-y-1 rounded-md border border-border/60 bg-muted/40 p-3">
            <p className="text-sm font-medium">{t("cancel.parkCancelled")}</p>
            {booking.cancellation?.reason ? (
              <p className="text-sm text-muted-foreground">
                {t("cancel.parkReason", { reason: booking.cancellation.reason })}
              </p>
            ) : null}
          </div>
        ) : null}

        {showHoldActions && booking.holdExpiresAt && checkoutHref ? (
          <MyBookingHoldActions
            holdExpiresAt={booking.holdExpiresAt}
            checkoutHref={checkoutHref}
            serverNowMs={nowMs}
            countdownLabel={t("holdCountdownLabel")}
            remainingLabel={t("holdCountdownRemaining")}
            expiredLabel={t("holdCountdownExpired")}
            checkoutCta={t("checkoutCta")}
          />
        ) : null}
        {parkHref || messageHref || showGuestCancel ? (
          <div className="flex flex-wrap gap-2">
            {parkHref && !showHoldActions ? (
              <Button asChild variant="outline" size="sm">
                <Link href={parkHref}>{t("viewParkCta")}</Link>
              </Button>
            ) : null}
            {messageHref ? (
              <Button asChild variant="outline" size="sm">
                <Link href={messageHref}>{t("messageBookingCta")}</Link>
              </Button>
            ) : null}
            {showGuestCancel ? (
              <GuestCancelBookingDialog
                bookingId={booking.id}
                campgroundId={booking.campgroundId}
                siteId={booking.siteId}
              />
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
