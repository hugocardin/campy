"use client";

import { Campground } from "@/entities/campground";
import type { CampgroundDetailQuery } from "@/lib/routes";
import {
  resolveSearchHover,
  shouldScrollListOnMapHover,
  SEARCH_SIDE_BY_SIDE_GRID_CLASS,
  SIDE_BY_SIDE_MEDIA_QUERY,
  type SearchHoverState,
} from "@/lib/search-hover-sync";
import { cn } from "@/lib/utils";
import { useCallback, useEffect, useRef, useState } from "react";
import CampgroundList from "./CampgroundList";
import CampgroundMapPreview from "./CampgroundMapPreview";
import CampgroundsMapDynamic from "./CampgroundsMapDynamic";
import { useSearchView } from "./SearchViewContext";

type Props = {
  campgrounds: Campground[];
  searchCenter?: { lat: number; lng: number };
  radiusKm?: number;
  searchKey: string;
  searchQuery?: string;
  mapCountry?: string;
  detailQuery?: CampgroundDetailQuery;
  bookmarkStateUnknown?: boolean;
  emptyMessage: string;
};

/**
 * Shared list ↔ map hover sync for guest search (#24 §4).
 * Hover a card to highlight its pin, and the reverse.
 */
export default function SearchResultsPanel({
  campgrounds,
  searchCenter,
  radiusKm,
  searchKey,
  searchQuery,
  mapCountry,
  detailQuery,
  bookmarkStateUnknown = false,
  emptyMessage,
}: Props) {
  const { viewMode } = useSearchView();
  const [hover, setHover] = useState<SearchHoverState>({
    key: searchKey,
    id: null,
    source: null,
  });
  const [selected, setSelected] = useState<{ key: string; id: string | null }>({
    key: searchKey,
    id: null,
  });
  const [sideBySide, setSideBySide] = useState(false);
  const listScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mq = window.matchMedia(SIDE_BY_SIDE_MEDIA_QUERY);
    const sync = () => setSideBySide(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const { id: hoveredId, source: hoverSource } = resolveSearchHover(
    hover,
    searchKey,
  );
  const selectedId = selected.key === searchKey ? selected.id : null;
  const previewId =
    hoveredId ??
    selectedId ??
    campgrounds.find((campground) => campground.location)?.id ??
    campgrounds[0]?.id ??
    null;
  const previewCampground =
    campgrounds.find((campground) => campground.id === previewId) ?? null;
  const highlightedId = hoveredId ?? selectedId;

  const hoverFromList = useCallback(
    (id: string | null) => {
      setHover({ key: searchKey, id, source: id ? "list" : null });
    },
    [searchKey],
  );

  const hoverFromMap = useCallback(
    (id: string | null) => {
      setHover({ key: searchKey, id, source: id ? "map" : null });
    },
    [searchKey],
  );

  const selectCampground = useCallback(
    (id: string) => {
      setSelected({ key: searchKey, id });
    },
    [searchKey],
  );

  const showMap = viewMode !== "list";
  const showList = viewMode !== "map";
  const splitDesktop = viewMode === "split" && sideBySide;

  return (
    <div
      className={cn(
        viewMode === "split"
          ? SEARCH_SIDE_BY_SIDE_GRID_CLASS
          : "flex flex-1 flex-col lg:min-h-0",
      )}
    >
      {showMap ? (
        <div
          className={cn(
            "flex flex-col rounded-xl border border-border overflow-hidden",
            viewMode === "map"
              ? "min-h-[70vh] flex-1 lg:min-h-0"
              : "min-h-64 lg:h-full lg:min-h-0",
          )}
        >
          <div className="relative min-h-64 flex-1">
            <CampgroundsMapDynamic
              campgrounds={campgrounds}
              searchCenter={searchCenter}
              radiusKm={radiusKm}
              searchKey={searchKey}
              searchQuery={searchQuery}
              mapCountry={mapCountry}
              highlightedId={highlightedId}
              onHoverCampground={hoverFromMap}
              onSelectCampground={selectCampground}
            />
            {previewCampground ? (
              <div className="pointer-events-none absolute inset-x-3 bottom-3 z-[500]">
                <CampgroundMapPreview
                  campground={previewCampground}
                  detailQuery={detailQuery}
                />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {showList ? (
        <div
          className={cn(
            "flex flex-col",
            viewMode === "split" ? "lg:min-h-0" : "lg:min-h-0 lg:flex-1",
          )}
        >
          <div
            ref={listScrollRef}
            className={cn(
              splitDesktop ? "min-h-0 flex-1 overflow-auto pr-1" : "",
              viewMode === "list" && "lg:min-h-0 lg:flex-1 lg:overflow-auto",
            )}
          >
            {campgrounds.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-12">
                {emptyMessage}
              </p>
            ) : (
              <CampgroundList
                campgrounds={campgrounds}
                detailQuery={detailQuery}
                highlightedId={highlightedId}
                scrollHighlightedIntoView={shouldScrollListOnMapHover(
                  hoverSource,
                  splitDesktop,
                )}
                scrollContainerRef={listScrollRef}
                onHoverCampground={hoverFromList}
                onSelectCampground={selectCampground}
                bookmarkStateUnknown={bookmarkStateUnknown}
                layout={viewMode === "list" ? "list" : "split"}
              />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
