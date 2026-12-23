import { getUserRoleName } from "@/data/users/get-user-role";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "@/i18n/navigation";

import { BackHeader } from "@/components/layout/back-header";
import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import { routes } from "@/lib/routes";
import { DashboardCards } from "./DashboardCards";
import { ParkMediaSweepCard } from "./ParkMediaSweepCard";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale, getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "adminDashboard.AdminDashboardPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.platformAdmin.root());

export default async function AdminDashboard() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return redirect({
      href: routes.auth(),
      locale,
    });
  }

  const result = await getUserRoleName(user.id);

  if (!result.success || result.data !== USER_ROLE_PLATEFORMADMIN) {
    return redirect({
      href: routes.home(),
      locale,
    });
  }

  return (
    <div className="container mx-auto space-y-8 px-4 py-6 sm:px-6 md:py-10 lg:px-8">
      <BackHeader
        title={t("pageHeader.title")}
        description={t("pageHeader.description")}
      />

      <DashboardCards />
      <ParkMediaSweepCard />
    </div>
  );
}
