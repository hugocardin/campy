import { BackHeader } from "@/components/layout/back-header";
import { getCampgroundAdminById } from "@/data/campgrounds/get-campgrounds-admin";
import { redirect } from "@/i18n/navigation";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { getLocale, getTranslations } from "next-intl/server";
import AssistantClient from "./AssistantClient";

const PAGE_NAMESPACE = "campgrounds.AdminCampgroundAssistantPage" as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return generatePageMetadata(
    PAGE_NAMESPACE,
    routes.platformAdmin.campgroundAssistant(id),
  );
}

export default async function CampgroundAssistantPage({
  params: paramsPromise,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const params = await paramsPromise;
  const campgroundResult = await getCampgroundAdminById(params.id);
  if (!campgroundResult.success) {
    return redirect({
      href: routes.platformAdmin.campgrounds(),
      locale,
    });
  }

  const campground = campgroundResult.data!;
  return (
    <div className="space-y-6">
      <BackHeader
        heading="h2"
        title={t("pageHeader.title", { name: campground.name })}
        description={t("pageHeader.description", {
          ownerName: campground.owner_full_name,
          ownerEmail: campground.owner_email,
        })}
      />
      <AssistantClient
        key={campground.id}
        campgroundId={campground.id}
        locale={locale}
      />
    </div>
  );
}
