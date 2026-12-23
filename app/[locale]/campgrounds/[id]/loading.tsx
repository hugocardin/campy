import { Skeleton } from "@/components/ui/skeleton";
import { getTranslations } from "next-intl/server";

export default async function CampgroundDetailLoading() {
  const t = await getTranslations("campgrounds.CampgroundDetailsPage");

  return (
    <div className="container mx-auto px-4 py-6 sm:px-6 lg:px-8" aria-busy="true">
      <p className="sr-only">{t("loadingLabel")}</p>
      <Skeleton className="mb-4 h-8 w-24" />
      <Skeleton className="aspect-[16/9] w-full rounded-xl sm:aspect-[2/1]" />
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-32" />
        </div>
        <Skeleton className="h-9 w-28" />
      </div>
      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="order-2 space-y-6 lg:order-1">
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-64 w-full rounded-xl" />
            <Skeleton className="h-64 w-full rounded-xl" />
          </div>
        </div>
        <Skeleton className="order-1 h-64 w-full rounded-xl lg:order-2" />
      </div>
    </div>
  );
}
