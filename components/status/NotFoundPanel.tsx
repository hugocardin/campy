import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { MapPinned } from "lucide-react";
import { getTranslations } from "next-intl/server";

export default async function NotFoundPanel() {
  const t = await getTranslations("common");

  return (
    <div className="min-h-[70vh] flex flex-col items-center justify-center px-4 text-center">
      <MapPinned className="h-16 w-16 text-muted-foreground mb-6" />
      <h1 className="text-3xl font-bold tracking-tight mb-4">
        {t("notFoundTitle")}
      </h1>
      <p className="text-lg text-muted-foreground max-w-md mb-8">
        {t("notFoundDescription")}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button asChild>
          <Link href={routes.home()}>{t("notFoundBackSearch")}</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href={routes.home()}>{t("notFoundBackHome")}</Link>
        </Button>
      </div>
    </div>
  );
}
