import { Bell, CreditCard, Flag, Leaf, MapPinned, Tags, Tent, Users } from "lucide-react";

import { routes } from "@/lib/routes";
import { useTranslations } from "next-intl";
import { DashboardCard } from "./DashboardCard";

export function DashboardCards() {
  const t_adminDashboard = useTranslations("adminDashboard");
  const t_amenityCategories = useTranslations("amenityCategories");
  const t_amenities = useTranslations("amenities");
  const t_campgrounds = useTranslations("campgrounds");
  const t_flaggedReviews = useTranslations("flaggedReviews");
  const t_siteTypes = useTranslations("siteTypes");
  const t_users = useTranslations("users");
  const t_ownerPlans = useTranslations("ownerPlans");
  const t_notifications = useTranslations("notifications.AdminNotificationEventsPage");

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3 xl:grid-cols-4">
      <DashboardCard
        href={routes.platformAdmin.campgrounds()}
        icon={Tent}
        title={t_campgrounds("plural")}
        description={t_adminDashboard("campgroundDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.users()}
        icon={Users}
        title={t_users("plural")}
        description={t_adminDashboard("usersDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.flaggedReviews()}
        icon={Flag}
        title={t_flaggedReviews("plural")}
        description={t_adminDashboard("flaggedReviewsDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.amenityCategory()}
        icon={Tags}
        title={t_amenityCategories("plural")}
        description={t_adminDashboard("amenityCategoriesDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.amenities()}
        icon={Leaf}
        title={t_amenities("plural")}
        description={t_adminDashboard("amenitiesDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.siteTypes()}
        icon={MapPinned}
        title={t_siteTypes("plural")}
        description={t_adminDashboard("siteTypesDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.ownerPlans()}
        icon={CreditCard}
        title={t_ownerPlans("plural")}
        description={t_adminDashboard("ownerPlansDescription")}
      />

      <DashboardCard
        href={routes.platformAdmin.notificationEvents()}
        icon={Bell}
        title={t_notifications("pageHeader.title")}
        description={t_adminDashboard("notificationEventsDescription")}
      />
    </div>
  );
}
