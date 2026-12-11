import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { redirect } from "@/i18n/navigation";
import { getLocale } from "next-intl/server";

/**
 * Ownership / park-ops gate for every campground subpage (E1 / #140).
 * Create stays outside this layout (`campgrounds/create`).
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

  return children;
}
