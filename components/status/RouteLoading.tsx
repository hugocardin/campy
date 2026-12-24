import { Skeleton } from "@/components/ui/skeleton";
import { getTranslations } from "next-intl/server";

type RouteLoadingProps = {
  labelKey:
    | "loadingSearch"
    | "loadingCheckout"
    | "loadingProfile"
    | "loadingBookings"
    | "loadingBookmarks"
    | "loadingParkOps";
  variant: "search" | "page" | "list" | "parkOps";
  /** Account tab skeleton. Checkout and other page/list routes leave this off. */
  showNavSkeleton?: boolean;
};

export default async function RouteLoading({
  labelKey,
  variant,
  showNavSkeleton = false,
}: RouteLoadingProps) {
  const t = await getTranslations("common");

  if (variant === "search") {
    return (
      <div
        className="flex flex-col flex-1 px-4 sm:px-6 lg:px-8 py-4"
        aria-busy="true"
      >
        <p className="sr-only">{t(labelKey)}</p>
        <Skeleton className="mb-4 h-12 w-full rounded-xl" />
        <div className="grid flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)]">
          <div className="space-y-4">
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-40 w-full rounded-xl" />
            <Skeleton className="h-40 w-full rounded-xl" />
          </div>
          <Skeleton className="hidden min-h-[20rem] w-full rounded-xl lg:block" />
        </div>
      </div>
    );
  }

  if (variant === "parkOps") {
    return (
      <div
        className="container mx-auto space-y-6 px-4 py-6 sm:px-6 md:py-8 lg:px-8"
        aria-busy="true"
      >
        <p className="sr-only">{t(labelKey)}</p>
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-10 w-full rounded-xl" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div
      className="container mx-auto space-y-6 px-4 py-6 sm:px-6 md:py-8 lg:px-8"
      aria-busy="true"
    >
      <p className="sr-only">{t(labelKey)}</p>
      <Skeleton className="h-8 w-56" />
      <Skeleton className="h-4 w-80" />
      {showNavSkeleton ? (
        <Skeleton className="h-10 w-full rounded-xl" />
      ) : null}
      {variant === "list" ? (
        <div className="space-y-4">
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
          <Skeleton className="h-28 w-full rounded-xl" />
        </div>
      ) : (
        <div className="space-y-6">
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      )}
    </div>
  );
}
