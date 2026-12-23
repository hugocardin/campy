import MyBookingCard from "@/components/booking/MyBookingCard";
import { BackHeader } from "@/components/layout/back-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { listMyBookings } from "@/data/bookings/list-my-bookings";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { Link } from "@/i18n/navigation";
import { bookingTodayUtcDate } from "@/lib/bookings/create";
import { readServerNowMs } from "@/lib/bookings/server-now";
import {
  groupMyBookings,
  type MyBookingListGroup,
  type MyBookingListItem,
} from "@/lib/bookings/my-bookings-list";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { CalendarClock } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "profile.BookingsPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.profileBookings());

type ShellKind = "empty" | "unavailable";

/** Explicit keys so greps / i18n lint see each message path. */
const SHELL_COPY = {
  empty: { title: "empty.title", description: "empty.description" },
  unavailable: {
    title: "unavailable.title",
    description: "unavailable.description",
  },
} as const satisfies Record<ShellKind, { title: string; description: string }>;

const GROUP_COPY = {
  hold: { title: "groups.hold.title", description: "groups.hold.description" },
  upcoming: {
    title: "groups.upcoming.title",
    description: "groups.upcoming.description",
  },
  history: {
    title: "groups.history.title",
    description: "groups.history.description",
  },
} as const satisfies Record<
  MyBookingListGroup,
  { title: string; description: string }
>;

const GROUP_ORDER: MyBookingListGroup[] = ["hold", "upcoming", "history"];

function BookingsShell({
  title,
  description,
  browseCta,
}: {
  title: string;
  description: string;
  browseCta: string;
}) {
  return (
    <Card className="border-border/60 shadow-sm">
      <CardContent className="flex flex-col items-center gap-4 px-6 py-16 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <CalendarClock className="h-7 w-7" aria-hidden />
        </div>
        <div className="space-y-2 max-w-md">
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <Button asChild className="mt-2">
          <Link href={routes.home()}>{browseCta}</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function BookingGroup({
  group,
  bookings,
  locale,
  nowMs,
  todayUtc,
  title,
  description,
}: {
  group: MyBookingListGroup;
  bookings: MyBookingListItem[];
  locale: string;
  nowMs: number;
  todayUtc: string;
  title: string;
  description: string;
}) {
  if (bookings.length === 0) return null;

  return (
    <section className="space-y-3" aria-labelledby={`bookings-${group}`}>
      <div className="space-y-1">
        <h2
          id={`bookings-${group}`}
          className="text-lg font-semibold tracking-tight"
        >
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <ul className="space-y-4">
        {bookings.map((booking) => (
          <li key={booking.id}>
            <MyBookingCard
              booking={booking}
              locale={locale}
              nowMs={nowMs}
              todayUtc={todayUtc}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function ProfileBookingsPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const { user } = await requireCurrentProfile();
  const result = await listMyBookings(user.id);
  const nowMs = readServerNowMs();
  const todayUtc = bookingTodayUtcDate(new Date(nowMs));
  const grouped = result.success
    ? groupMyBookings(result.data, nowMs, todayUtc)
    : null;

  return (
    <div className="container mx-auto py-8 px-4 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
        backTo={routes.profile()}
      />

      {!result.success ? (
        <BookingsShell
          title={t(SHELL_COPY.unavailable.title)}
          description={t(SHELL_COPY.unavailable.description)}
          browseCta={t("browseCta")}
        />
      ) : result.data.length === 0 ? (
        <BookingsShell
          title={t(SHELL_COPY.empty.title)}
          description={t(SHELL_COPY.empty.description)}
          browseCta={t("browseCta")}
        />
      ) : grouped ? (
        <div className="space-y-8">
          {GROUP_ORDER.map((group) => {
            const copy = GROUP_COPY[group];
            return (
              <BookingGroup
                key={group}
                group={group}
                bookings={grouped[group]}
                locale={locale}
                nowMs={nowMs}
                todayUtc={todayUtc}
                title={t(copy.title)}
                description={t(copy.description)}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
