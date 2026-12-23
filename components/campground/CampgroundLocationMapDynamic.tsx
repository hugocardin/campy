"use client";

import { Campground } from "@/entities/campground";
import { hasValidCampgroundLocation } from "@/lib/campground-location";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";

const CampgroundLocationMap = dynamic(() => import("./CampgroundLocationMap"), {
  ssr: false,
  loading: () => <MapLoading />,
});

function MapLoading() {
  const t = useTranslations("campgrounds.CampgroundDetailsPage");
  return (
    <div className="flex h-56 items-center justify-center rounded-xl border border-border bg-muted/40 text-sm text-muted-foreground sm:h-64">
      {t("mapLoading")}
    </div>
  );
}

export default function CampgroundLocationMapDynamic({
  campground,
}: {
  campground: Campground;
}) {
  if (!hasValidCampgroundLocation(campground.location)) return null;
  return <CampgroundLocationMap campground={campground} />;
}
