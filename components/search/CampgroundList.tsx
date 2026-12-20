"use client";

import { Campground } from "@/entities/campground";
import type { CampgroundDetailQuery } from "@/lib/routes";
import { cn } from "@/lib/utils";
import type { RefObject } from "react";
import CampgroundCard from "./CampgroundCard";

type Props = {
  campgrounds: Campground[];
  detailQuery?: CampgroundDetailQuery;
  highlightedId?: string | null;
  scrollHighlightedIntoView?: boolean;
  /** List-only scroll parent — never the window (#50 review). */
  scrollContainerRef?: RefObject<HTMLElement | null>;
  onHoverCampground?: (id: string | null) => void;
  onSelectCampground?: (id: string) => void;
  bookmarkStateUnknown?: boolean;
  layout?: "split" | "list";
};

export default function CampgroundList({
  campgrounds,
  detailQuery,
  highlightedId = null,
  scrollHighlightedIntoView = false,
  scrollContainerRef,
  onHoverCampground,
  onSelectCampground,
  bookmarkStateUnknown = false,
  layout = "split",
}: Props) {
  return (
    <div
      className={cn(
        "grid gap-4 pb-6",
        layout === "list"
          ? "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          : "grid-cols-1 sm:grid-cols-2",
      )}
    >
      {campgrounds.map((campground, index) => (
        <CampgroundCard
          key={campground.id}
          campground={campground}
          detailQuery={detailQuery}
          highlighted={highlightedId === campground.id}
          scrollIntoViewOnHighlight={
            scrollHighlightedIntoView && highlightedId === campground.id
          }
          scrollContainerRef={scrollContainerRef}
          onHover={onHoverCampground}
          onSelect={onSelectCampground}
          bookmarkStateUnknown={bookmarkStateUnknown}
          eager={index === 0}
        />
      ))}
    </div>
  );
}
