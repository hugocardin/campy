import { DbErrorCode } from "@/lib/errors";
import { routes } from "@/lib/routes";
import { requireParkOps } from "@/lib/supabase/require-park-ops";
import { redirect } from "next/navigation";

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
  const auth = await requireParkOps({ campgroundId: id });
  if (!auth.success) {
    redirect(
      auth.errorCode === DbErrorCode.DB_SESSION_EXPIRED
        ? routes.auth()
        : routes.home(),
    );
  }

  return children;
}
