import ParkOpsShell from "@/components/park-ops/ParkOpsShell";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { redirect } from "@/i18n/navigation";
import { getLocale } from "next-intl/server";

/**
 * Ownership / park-ops gate plus shared park shell for every campground
 * subpage (E1 / #140, #163 slice 4). Create stays outside this layout
 * (`campgrounds/create`).
 */
export default async function CampgroundParkOpsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const locale = await getLocale();
  const auth = await requireParkOps({ campgroundId: id });
  if (!auth.success) {
    return redirect({
      href:
        auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
          ? routes.auth()
          : routes.home(),
      locale,
    });
  }

  const campgroundResult = await getCampgroundAdminById(id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  return (
    <ParkOpsShell campground={campgroundResult.data}>
      {children}
    </ParkOpsShell>
  );
}
