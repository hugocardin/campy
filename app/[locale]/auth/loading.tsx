import { Skeleton } from "@/components/ui/skeleton";
import { getTranslations } from "next-intl/server";

export default async function AuthLoading() {
  const t = await getTranslations("common");
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-12" aria-busy="true">
      <p className="sr-only">{t("loadingAuth")}</p>
      <Skeleton className="h-[28rem] w-full max-w-md rounded-xl" />
    </div>
  );
}
