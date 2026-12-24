import MoveBookingSiteDialog from "@/components/park-ops/MoveBookingSiteDialog";
import ParkCancelBookingDialog from "@/components/park-ops/ParkCancelBookingDialog";
import ParkPayAtParkActions from "@/components/park-ops/ParkPayAtParkActions";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  parkOpsCardClass,
  parkOpsCardListClass,
  parkOpsEmptyClass,
  parkOpsTableWrapClass,
} from "@/components/park-ops/park-ops-list";
import { Link } from "@/i18n/navigation";
import {
  formatCampgroundPricePerNight,
  parseGuestPriceCurrency,
} from "@/lib/campground-price";
import {
  canadianIntlLocale,
  formatCanadianDateTime,
} from "@/lib/format-locale";
import {
  PARK_OPS_ARRIVAL_FILTERS,
  PARK_OPS_BOOKING_QUERY_ARRIVALS,
  PARK_OPS_BOOKING_QUERY_SECTION,
  PARK_OPS_BOOKING_SECTIONS,
  badgeStatusForParkOpsBooking,
  filterParkOpsArrivals,
  groupParkOpsBookings,
  partyPeopleCount,
  type ParkOpsArrivalFilter,
  type ParkOpsBookingDisplayStatus,
  type ParkOpsBookingListItem,
  type ParkOpsBookingSection,
} from "@/lib/park-ops-bookings";
import { isConfirmedBookingCancellable } from "@/lib/bookings/cancel-confirmed";
import {
  isParkOpsBookingMovable,
  type BookingSiteMoveHistoryItem,
} from "@/lib/park-ops-booking-move";
import { routes } from "@/lib/routes";
import { inclusiveLastNight, isIsoDateString } from "@/lib/site-availability-blocks";
import { cn } from "@/lib/utils";
import { getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundBookingsPage" as const;

const STATUS_BADGE_CLASS: Record<ParkOpsBookingDisplayStatus, string> = {
  pending: "border-warning/40 bg-warning/15 text-warning",
  confirmed: "border-primary-border bg-primary-soft text-primary",
  staying: "border-primary-border bg-primary-soft text-primary",
  cancelled: "border-border bg-muted text-muted-foreground",
  refunded: "border-border bg-muted text-muted-foreground",
  expired: "border-destructive/40 bg-destructive/10 text-destructive",
  past: "border-border bg-secondary text-secondary-foreground",
  renewal_hold: "border-warning/40 bg-warning/15 text-warning",
  no_show: "border-border bg-muted text-muted-foreground",
};

function formatStayDate(locale: string, iso: string): string {
  return isIsoDateString(iso)
    ? formatCanadianDateTime(locale, new Date(`${iso}T00:00:00Z`), {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : iso;
}

function formatAmount(
  amount: number,
  locale: string,
  currency: string | null,
): string | null {
  if (!Number.isFinite(amount)) return null;
  const knownCurrency = parseGuestPriceCurrency(currency);
  if (!knownCurrency) {
    return new Intl.NumberFormat(canadianIntlLocale(locale), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  }
  return formatCampgroundPricePerNight(amount, locale, knownCurrency, {
    fractionDigits: 2,
  });
}

function bookingsHref(
  campgroundId: string,
  query?: { section?: ParkOpsBookingSection; arrivals?: ParkOpsArrivalFilter },
): string {
  const path = routes.platformAdmin.campgroundBookings(campgroundId);
  const params = new URLSearchParams();
  if (query?.arrivals) {
    params.set(PARK_OPS_BOOKING_QUERY_ARRIVALS, query.arrivals);
  } else if (query?.section) {
    params.set(PARK_OPS_BOOKING_QUERY_SECTION, query.section);
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

type Copy = Awaited<ReturnType<typeof getTranslations>>;

function partyLabel(
  t: Copy,
  booking: ParkOpsBookingListItem,
): string {
  if (booking.adultCount != null) {
    const children = booking.childAges?.length ?? 0;
    const party = t("partyAdultsChildren", {
      adults: booking.adultCount,
      children,
    });
    if (children === 1 && booking.childAges) {
      return t("partyWithAge", { party, age: booking.childAges[0] });
    }
    if (children > 1 && booking.childAges) {
      return t("partyWithAges", {
        party,
        ages: booking.childAges.join(", "),
      });
    }
    return party;
  }
  const people = partyPeopleCount(booking);
  if (people != null) return t("partyGuests", { count: people });
  return t("partyUnknown");
}

function petsLabel(
  t: Copy,
  booking: ParkOpsBookingListItem,
  locale: string,
  currency: string | null,
): string {
  if (booking.petCount == null) return t("petsUnknown");
  if (booking.petCount <= 0) return t("petsNone");
  if (booking.petFeeTotal != null && booking.petFeeTotal > 0) {
    return t("petsWithFee", {
      count: booking.petCount,
      fee: formatAmount(booking.petFeeTotal, locale, currency) ?? "",
    });
  }
  return t("petsCount", { count: booking.petCount });
}

function guestLabel(t: Copy, booking: ParkOpsBookingListItem): string {
  if (booking.guestDeleted) return t("guestDeleted");
  return booking.guestFullName ?? t("guestNameUnknown");
}

function amountLabel(
  t: Copy,
  booking: ParkOpsBookingListItem,
  locale: string,
  currency: string | null,
): string {
  const total = formatAmount(booking.totalPrice, locale, currency);
  if (!total) return t("amountUnknown");
  const parts = [total];
  if (booking.childFeeTotal != null && booking.childFeeTotal > 0) {
    parts.push(
      t("childFeeAmount", {
        amount: formatAmount(booking.childFeeTotal, locale, currency) ?? "",
      }),
    );
  }
  if (booking.petFeeTotal != null && booking.petFeeTotal > 0) {
    parts.push(
      t("petFeeAmount", {
        amount: formatAmount(booking.petFeeTotal, locale, currency) ?? "",
      }),
    );
  }
  return parts.join(" · ");
}

function createdLabel(
  t: Copy,
  locale: string,
  createdAt: string | null,
  timeZone: string,
): string {
  if (!createdAt) return t("createdUnknown");
  const ms = Date.parse(createdAt);
  if (!Number.isFinite(ms)) return t("createdUnknown");
  return formatCanadianDateTime(locale, new Date(ms), {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
}

function BookingCards({
  campgroundId,
  bookings,
  locale,
  currency,
  nowMs,
  today,
  timeZone,
  arrivalsView,
  movesByBooking,
  t,
}: {
  campgroundId: string;
  bookings: ParkOpsBookingListItem[];
  locale: string;
  currency: string | null;
  nowMs: number;
  today: string;
  timeZone: string;
  arrivalsView: boolean;
  movesByBooking: Map<string, BookingSiteMoveHistoryItem[]>;
  t: Copy;
}) {
  if (bookings.length === 0) {
    return <p className={parkOpsEmptyClass}>{t("emptySection")}</p>;
  }

  return (
    <>
      <ul className={parkOpsCardListClass}>
        {bookings.map((booking) => {
          const displayStatus = badgeStatusForParkOpsBooking(
            booking,
            nowMs,
            today,
            arrivalsView,
          );
          const lastNight = inclusiveLastNight(booking.checkOut);
          return (
            <li key={booking.id} className={parkOpsCardClass}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {booking.siteName ?? t("siteUnavailable")}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {guestLabel(t, booking)}
                  </p>
                  {booking.guestEmail ? (
                    <p className="text-sm text-muted-foreground">
                      {booking.guestEmail}
                    </p>
                  ) : null}
                </div>
                <Badge
                  className={cn(
                    "w-fit shrink-0",
                    STATUS_BADGE_CLASS[displayStatus],
                  )}
                >
                  {t(`status.${displayStatus}`)}
                </Badge>
              </div>
              <dl className="mt-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">{t("datesLabel")}</dt>
                  <dd>
                    {booking.nights === 1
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
                    {t("nightsValue", { count: booking.nights })}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("partyLabel")}</dt>
                  <dd>{partyLabel(t, booking)}</dd>
                  <dd className="text-xs text-muted-foreground">
                    {petsLabel(t, booking, locale, currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("amountLabel")}</dt>
                  <dd className="font-medium">
                    {amountLabel(t, booking, locale, currency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("createdLabel")}</dt>
                  <dd>{createdLabel(t, locale, booking.createdAt, timeZone)}</dd>
                </div>
              </dl>
              {isParkOpsBookingMovable(booking, nowMs, today) ||
              (movesByBooking.get(booking.id) ?? []).length > 0 ? (
                <MoveBookingSiteDialog
                  campgroundId={campgroundId}
                  bookingId={booking.id}
                  currentSiteName={booking.siteName}
                  originalTotal={booking.totalPrice}
                  currency={currency}
                  locale={locale}
                  timeZone={timeZone}
                  history={movesByBooking.get(booking.id) ?? []}
                  canMove={isParkOpsBookingMovable(booking, nowMs, today)}
                />
              ) : null}
              <ParkCancelBookingDialog
                campgroundId={campgroundId}
                bookingId={booking.id}
                siteName={booking.siteName}
                canCancel={isConfirmedBookingCancellable(booking, today)}
                cancelReason={
                  booking.cancellation?.actorRole !== "guest"
                    ? (booking.cancellation?.reason ?? null)
                    : null
                }
              />
              {booking.paymentMode === "pay_at_park" ? (
                <p className="text-xs text-muted-foreground">
                  {t("payAtParkDue", {
                    amount:
                      formatAmount(
                        booking.amountDueAtPark ?? 0,
                        locale,
                        currency,
                      ) ?? "",
                  })}
                </p>
              ) : null}
              <ParkPayAtParkActions
                campgroundId={campgroundId}
                bookingId={booking.id}
                canMark={
                  booking.paymentMode === "pay_at_park" &&
                  booking.status === "confirmed"
                }
                paidAtPark={booking.paidAtParkAt != null}
                canMarkNoShow={booking.checkIn <= today}
              />
            </li>
          );
        })}
      </ul>

      <div className={parkOpsTableWrapClass}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("siteLabel")}</TableHead>
              <TableHead>{t("datesLabel")}</TableHead>
              <TableHead>{t("guestLabel")}</TableHead>
              <TableHead>{t("partyLabel")}</TableHead>
              <TableHead>{t("statusLabel")}</TableHead>
              <TableHead>{t("amountLabel")}</TableHead>
              <TableHead>{t("createdLabel")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {bookings.map((booking) => {
              const displayStatus = badgeStatusForParkOpsBooking(
                booking,
                nowMs,
                today,
                arrivalsView,
              );
              const lastNight = inclusiveLastNight(booking.checkOut);
              return (
                <TableRow key={booking.id}>
                  <TableCell className="font-medium">
                    {booking.siteName ?? t("siteUnavailable")}
                  </TableCell>
                  <TableCell>
                    <div>
                      {booking.nights === 1
                        ? t("datesValueOneNight", {
                            checkIn: formatStayDate(locale, booking.checkIn),
                            checkOut: formatStayDate(locale, booking.checkOut),
                          })
                        : t("datesValue", {
                            checkIn: formatStayDate(locale, booking.checkIn),
                            lastNight: formatStayDate(locale, lastNight),
                            checkOut: formatStayDate(locale, booking.checkOut),
                          })}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t("nightsValue", { count: booking.nights })}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div>{guestLabel(t, booking)}</div>
                    {booking.guestEmail ? (
                      <div className="text-xs text-muted-foreground">
                        {booking.guestEmail}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    <div>{partyLabel(t, booking)}</div>
                    <div className="text-xs text-muted-foreground">
                      {petsLabel(t, booking, locale, currency)}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge
                      className={cn(
                        "w-fit",
                        STATUS_BADGE_CLASS[displayStatus],
                      )}
                    >
                      {t(`status.${displayStatus}`)}
                    </Badge>
                    {isParkOpsBookingMovable(booking, nowMs, today) ||
                    (movesByBooking.get(booking.id) ?? []).length > 0 ? (
                      <MoveBookingSiteDialog
                        campgroundId={campgroundId}
                        bookingId={booking.id}
                        currentSiteName={booking.siteName}
                        originalTotal={booking.totalPrice}
                        currency={currency}
                        locale={locale}
                        timeZone={timeZone}
                        history={movesByBooking.get(booking.id) ?? []}
                        canMove={isParkOpsBookingMovable(booking, nowMs, today)}
                      />
                    ) : null}
                    <ParkCancelBookingDialog
                      campgroundId={campgroundId}
                      bookingId={booking.id}
                      siteName={booking.siteName}
                      canCancel={isConfirmedBookingCancellable(booking, today)}
                      cancelReason={
                        booking.cancellation?.actorRole !== "guest"
                          ? (booking.cancellation?.reason ?? null)
                          : null
                      }
                    />
                    <ParkPayAtParkActions
                      campgroundId={campgroundId}
                      bookingId={booking.id}
                      canMark={
                        booking.paymentMode === "pay_at_park" &&
                        booking.status === "confirmed"
                      }
                      paidAtPark={booking.paidAtParkAt != null}
                      canMarkNoShow={booking.checkIn <= today}
                    />
                  </TableCell>
                  <TableCell>
                    {amountLabel(t, booking, locale, currency)}
                    {booking.paymentMode === "pay_at_park" ? (
                      <div className="text-xs text-muted-foreground">
                        {t("payAtParkDue", {
                          amount:
                            formatAmount(
                              booking.amountDueAtPark ?? 0,
                              locale,
                              currency,
                            ) ?? "",
                        })}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {createdLabel(t, locale, booking.createdAt, timeZone)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

type Props = {
  campgroundId: string;
  currency: string | null;
  locale: string;
  bookings: ParkOpsBookingListItem[];
  nowMs: number;
  today: string;
  timeZone: string;
  section: ParkOpsBookingSection | null;
  arrivals: ParkOpsArrivalFilter | null;
  moves: BookingSiteMoveHistoryItem[];
};

export default async function ParkBookingsReadout({
  campgroundId,
  currency,
  locale,
  bookings,
  nowMs,
  today,
  timeZone,
  section,
  arrivals,
  moves,
}: Props) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const grouped = groupParkOpsBookings(bookings, nowMs, today);
  const movesByBooking = new Map<string, BookingSiteMoveHistoryItem[]>();
  for (const move of moves) {
    const list = movesByBooking.get(move.bookingId) ?? [];
    list.push(move);
    movesByBooking.set(move.bookingId, list);
  }
  const arrivalRows = arrivals
    ? filterParkOpsArrivals(bookings, nowMs, today, arrivals)
    : null;

  const chipClass = (active: boolean) =>
    cn(
      "shrink-0 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
      active
        ? "bg-primary text-primary-foreground"
        : "border border-border bg-card text-muted-foreground hover:bg-secondary hover:text-secondary-foreground",
    );

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <p className="text-sm font-medium">{t("arrivalsTitle")}</p>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={t("arrivalsTitle")}
        >
          <Link
            href={bookingsHref(campgroundId)}
            aria-current={!arrivals && !section ? "page" : undefined}
            className={chipClass(!arrivals && !section)}
          >
            {t("filterAll")}
          </Link>
          {PARK_OPS_ARRIVAL_FILTERS.map((filter) => (
            <Link
              key={filter}
              href={bookingsHref(campgroundId, { arrivals: filter })}
              aria-current={arrivals === filter ? "page" : undefined}
              className={chipClass(arrivals === filter)}
            >
              {t(`arrivals.${filter}`)}
            </Link>
          ))}
        </div>
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={t("sectionsTitle")}
        >
          {PARK_OPS_BOOKING_SECTIONS.map((id) => (
            <Link
              key={id}
              href={bookingsHref(campgroundId, { section: id })}
              aria-current={!arrivals && section === id ? "page" : undefined}
              className={chipClass(!arrivals && section === id)}
            >
              {t(`sections.${id}.title`)}
            </Link>
          ))}
        </div>
      </div>

      {bookings.length === 0 ? (
        <p className={parkOpsEmptyClass}>{t("emptyPark")}</p>
      ) : arrivalRows ? (
        <section className="space-y-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight">
              {t(`arrivals.${arrivals}`)}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t(`arrivalsHint.${arrivals}`)}
            </p>
          </div>
          <BookingCards
            campgroundId={campgroundId}
            bookings={arrivalRows}
            locale={locale}
            currency={currency}
            nowMs={nowMs}
            today={today}
            timeZone={timeZone}
            arrivalsView
            movesByBooking={movesByBooking}
            t={t}
          />
        </section>
      ) : section ? (
        <section className="space-y-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight">
              {t(`sections.${section}.title`)}
            </h3>
            <p className="text-sm text-muted-foreground">
              {t(`sections.${section}.description`)}
            </p>
          </div>
          <BookingCards
            campgroundId={campgroundId}
            bookings={grouped[section]}
            locale={locale}
            currency={currency}
            nowMs={nowMs}
            today={today}
            timeZone={timeZone}
            arrivalsView={false}
            movesByBooking={movesByBooking}
            t={t}
          />
        </section>
      ) : (
        PARK_OPS_BOOKING_SECTIONS.map((id) => (
          <section key={id} className="space-y-3">
            <div>
              <h3 className="text-lg font-semibold tracking-tight">
                {t(`sections.${id}.title`)}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t(`sections.${id}.description`)}
              </p>
            </div>
            <BookingCards
              campgroundId={campgroundId}
              bookings={grouped[id]}
              locale={locale}
              currency={currency}
              nowMs={nowMs}
              today={today}
              timeZone={timeZone}
              arrivalsView={false}
              movesByBooking={movesByBooking}
              t={t}
            />
          </section>
        ))
      )}
    </div>
  );
}
