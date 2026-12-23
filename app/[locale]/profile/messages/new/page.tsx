import MessageComposeClient from "@/components/messaging/MessageComposeClient";
import { BackHeader } from "@/components/layout/back-header";
import { listMyBookings } from "@/data/bookings/list-my-bookings";
import { getCampgroundById } from "@/data/campgrounds/get-campground";
import { requireCurrentProfile } from "@/data/profile/require-current-profile";
import { generatePageMetadata } from "@/lib/page-metadata";
import { isUuid } from "@/lib/is-uuid";
import { routes } from "@/lib/routes";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

const PAGE_NAMESPACE = "messaging.GuestComposePage" as const;

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function firstParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.profileMessages());

export default async function ProfileMessageComposePage({
  searchParams,
}: PageProps) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const { user } = await requireCurrentProfile();
  const query = await searchParams;
  const campgroundId = firstParam(query.campgroundId);
  const bookingIdRaw = firstParam(query.bookingId);

  if (!campgroundId || !isUuid(campgroundId)) {
    notFound();
  }
  if (bookingIdRaw && !isUuid(bookingIdRaw)) {
    notFound();
  }
  const bookingId = bookingIdRaw && isUuid(bookingIdRaw) ? bookingIdRaw : null;

  const campground = await getCampgroundById(campgroundId);
  const bookingsResult = await listMyBookings(user.id);

  let resolvedCampgroundId = campgroundId;
  let campgroundName = campground.success ? campground.data.name : null;

  const bookingOptions =
    bookingsResult.success
      ? bookingsResult.data
          .filter((row) => row.campgroundId && row.campgroundName)
          .map((row) => ({
            id: row.id,
            campgroundId: row.campgroundId as string,
            label: `${row.campgroundName} · ${row.checkIn}`,
          }))
      : [];

  if (bookingId) {
    const match = bookingsResult.success
      ? bookingsResult.data.find((row) => row.id === bookingId)
      : undefined;
    if (!match || match.campgroundId !== campgroundId) {
      notFound();
    }
    if (!campgroundName) {
      campgroundName = match.campgroundName;
      resolvedCampgroundId = match.campgroundId ?? campgroundId;
    }
  }

  if (!campgroundName) {
    notFound();
  }

  return (
    <div className="container mx-auto px-4 py-8 sm:px-6 lg:px-8">
      <BackHeader
        title={t("pageHeader.title", { name: campgroundName })}
        description={t("pageHeader.description")}
        backTo={routes.profileMessages()}
      />
      <MessageComposeClient
        campgroundId={resolvedCampgroundId}
        campgroundName={campgroundName}
        bookingId={bookingId}
        bookings={bookingOptions.filter(
          (row) => row.campgroundId === resolvedCampgroundId,
        )}
        parkPublic={campground.success}
      />
    </div>
  );
}
