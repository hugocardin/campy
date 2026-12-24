import GuestAssistantClient from "./GuestAssistantClient";
import { redirect } from "@/i18n/navigation";
import { generatePageMetadata } from "@/lib/page-metadata";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { getLocale, getTranslations } from "next-intl/server";

const PAGE_NAMESPACE = "campgrounds.GuestAssistantPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.assistant());

export default async function GuestAssistantPage() {
  const t = await getTranslations(PAGE_NAMESPACE);
  const locale = await getLocale();
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return redirect({
      href: routes.auth({ redirect: routes.assistant() }),
      locale,
    });
  }

  return (
    <div className="container mx-auto space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("pageHeader.title")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("pageHeader.description")}
        </p>
      </div>
      <GuestAssistantClient locale={locale} />
    </div>
  );
}
