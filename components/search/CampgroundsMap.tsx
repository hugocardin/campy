"use client";

import { Campground } from "@/entities/campground";
import { usePathname, useRouter } from "@/i18n/navigation";
import {
  CAMPGROUND_RADIUS_KM_PRESETS,
  type CampgroundRadiusKm,
  roundCampgroundCoord,
} from "@/lib/campground-search";
import { useDisplayCurrency } from "@/components/currency/DisplayCurrencyProvider";
import { listingMapView } from "@/lib/countries";
import { cn } from "@/lib/utils";
import L, { type LatLngTuple } from "leaflet";
import "leaflet/dist/leaflet.css";
import { useLocale, useTranslations } from "next-intl";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type MutableRefObject,
} from "react";
import {
  Circle,
  CircleMarker,
  MapContainer,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import {
  CampgroundMarker,
  MapEmptyOverlay,
  MapSearchAreaButton,
  MapSearchCenterPopup,
  MapStatusLiveRegion,
  useMapAccentPathOptions,
  type LocatedCampground,
} from "./CampgroundsMapChrome";

type Props = {
  campgrounds: Campground[];
  searchCenter?: { lat: number; lng: number };
  radiusKm?: number;
  /** Changes when the active search identity changes (q/filters/geo). */
  searchKey?: string;
  /** Free-text query for empty-state a11y copy. */
  searchQuery?: string;
  /** Country filter for the empty-map center. Empty = CA / US / MX span. */
  mapCountry?: string;
  /** Shared list ↔ map hover highlight (#24 §4). */
  highlightedId?: string | null;
  onHoverCampground?: (id: string | null) => void;
  onSelectCampground?: (id: string) => void;
  className?: string;
};

/** Stable empty array so FitMarkers' effect does not re-fire every render. */
const NO_POSITIONS: LatLngTuple[] = [];

function hasValidCoords(
  campground: Campground,
): campground is LocatedCampground {
  const loc = campground.location;
  if (!loc) return false;
  const { lat, lng } = loc;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  // Reject Null Island — usually means Number(null) or missing geocode.
  if (lat === 0 && lng === 0) return false;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/**
 * Remember the last mappable result set across empty searches so pins are not
 * blanked on soft navigation. Intentionally client-session only: a hard load /
 * refresh / shared empty-search URL starts with no prior pins (passing a full
 * catalog for that case is out of scope for #22).
 *
 * When the current search has results, always sync — including clearing when
 * results exist but none are mappable — so sticky pins never lag two searches.
 */
function useStickyLocated(
  locatedFromProps: LocatedCampground[],
  isEmptySearch: boolean,
): LocatedCampground[] {
  const [stickyLocated, setStickyLocated] = useState(locatedFromProps);
  if (!isEmptySearch && locatedFromProps !== stickyLocated) {
    setStickyLocated(locatedFromProps);
  }
  return stickyLocated;
}

/**
 * Snap viewport half-span (center → nearest edge) up to a radius preset.
 */
function radiusKmFromMapViewport(map: L.Map): CampgroundRadiusKm {
  const center = map.getCenter();
  const bounds = map.getBounds();
  const halfHeightKm =
    center.distanceTo(L.latLng(bounds.getNorth(), center.lng)) / 1000;
  const halfWidthKm =
    center.distanceTo(L.latLng(center.lat, bounds.getEast())) / 1000;
  const km = Math.min(halfHeightKm, halfWidthKm);
  for (const preset of CAMPGROUND_RADIUS_KM_PRESETS) {
    if (km <= preset) return preset;
  }
  return CAMPGROUND_RADIUS_KM_PRESETS[CAMPGROUND_RADIUS_KM_PRESETS.length - 1];
}

/**
 * Notify parent on user-driven map moves (pan / zoom / keyboard).
 * Ignores programmatic fitBounds/setView via suppressRef (#39 review).
 */
function MapUserMoveWatcher({
  onUserMove,
  suppressRef,
}: {
  onUserMove: () => void;
  suppressRef: MutableRefObject<boolean>;
}) {
  useMapEvents({
    moveend: () => {
      if (suppressRef.current) return;
      onUserMove();
    },
  });
  return null;
}

/** Captures map instance for "Search this area" outside the leaflet tree. */
function MapHandle({
  onReady,
}: {
  onReady: (map: L.Map) => void;
}) {
  const map = useMap();
  useEffect(() => {
    onReady(map);
  }, [map, onReady]);
  return null;
}

function MapInvalidateSize() {
  const map = useMap();
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      map.invalidateSize();
    });
    const onResize = () => map.invalidateSize();
    window.addEventListener("resize", onResize);
    const container = map.getContainer();
    const observer = new ResizeObserver(() => {
      map.invalidateSize();
    });
    observer.observe(container);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      observer.disconnect();
    };
  }, [map]);
  return null;
}

function FitMarkers({
  positions,
  searchCenter,
  radiusKm,
  freezeView,
  defaultCenter,
  defaultZoom,
  suppressRef,
}: {
  positions: LatLngTuple[];
  searchCenter?: LatLngTuple;
  radiusKm?: number;
  /** When true (empty non-geo search), leave the current map view alone. */
  freezeView?: boolean;
  defaultCenter: LatLngTuple;
  defaultZoom: number;
  suppressRef: MutableRefObject<boolean>;
}) {
  const map = useMap();

  useEffect(() => {
    if (freezeView) return;

    const runProgrammatic = (fn: () => void): (() => void) => {
      // Register before fn(): Leaflet can fire moveend synchronously inside
      // setView/fitBounds (same view, large jump, zero-size container).
      // Timeout fallback: no-op setView/fitBounds may never emit moveend.
      suppressRef.current = true;
      let cleared = false;
      let raf = 0;
      const clear = () => {
        if (cleared) return;
        cleared = true;
        window.clearTimeout(fallback);
        map.off("moveend", clear);
        raf = requestAnimationFrame(() => {
          raf = 0;
          suppressRef.current = false;
        });
      };
      const fallback = window.setTimeout(clear, 500);
      map.once("moveend", clear);
      fn();
      return () => {
        window.clearTimeout(fallback);
        map.off("moveend", clear);
        const hadPendingRaf = raf !== 0;
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        // Release if we still owned suppress, or if we cancelled a rAF that
        // would have released it (newer effect re-sets suppress afterward).
        if (!cleared || hadPendingRaf) {
          cleared = true;
          suppressRef.current = false;
        }
      };
    };

    if (
      searchCenter &&
      radiusKm != null &&
      Number.isFinite(radiusKm) &&
      radiusKm > 0
    ) {
      // toBounds(sizeInMeters) spans size/2 each side — pass diameter so the
      // full search circle fits, then extend with any result markers.
      const bounds = L.latLng(searchCenter).toBounds(radiusKm * 2000);
      for (const position of positions) {
        bounds.extend(position);
      }
      return runProgrammatic(() => {
        map.fitBounds(bounds, { padding: [48, 48], maxZoom: 10 });
      });
    }

    const all = searchCenter ? [...positions, searchCenter] : positions;
    if (all.length === 0) {
      return runProgrammatic(() => {
        map.setView(defaultCenter, defaultZoom);
      });
    }
    if (all.length === 1) {
      return runProgrammatic(() => {
        map.setView(all[0], 9);
      });
    }
    return runProgrammatic(() => {
      map.fitBounds(all, { padding: [48, 48], maxZoom: 10 });
    });
  }, [
    map,
    positions,
    searchCenter,
    radiusKm,
    freezeView,
    defaultCenter,
    defaultZoom,
    suppressRef,
  ]);

  return null;
}

export default function CampgroundsMap({
  campgrounds,
  searchCenter,
  radiusKm,
  searchKey = "",
  searchQuery,
  mapCountry,
  highlightedId = null,
  onHoverCampground,
  onSelectCampground,
  className,
}: Props) {
  const t = useTranslations("search.controls");
  const locale = useLocale();
  const { formatBrowse } = useDisplayCurrency();

  const locatedFromProps = useMemo(
    () => campgrounds.filter(hasValidCoords),
    [campgrounds],
  );

  const isEmptySearch = campgrounds.length === 0;
  const stickyLocated = useStickyLocated(locatedFromProps, isEmptySearch);
  const showingStalePins = isEmptySearch && stickyLocated.length > 0;
  const displayedCampgrounds = showingStalePins
    ? stickyLocated
    : locatedFromProps;

  const positions: LatLngTuple[] = useMemo(
    () =>
      displayedCampgrounds.map((c) => [c.location.lat, c.location.lng]),
    [displayedCampgrounds],
  );

  const mapView = listingMapView(mapCountry);
  const defaultCenter = useMemo<LatLngTuple>(
    () => [mapView.center.lat, mapView.center.lng],
    [mapView.center.lat, mapView.center.lng],
  );
  const defaultZoom = mapView.zoom;

  const centerLat = searchCenter?.lat;
  const centerLng = searchCenter?.lng;
  const centerTuple = useMemo<LatLngTuple | undefined>(
    () =>
      centerLat != null && centerLng != null
        ? [centerLat, centerLng]
        : undefined,
    [centerLat, centerLng],
  );

  const radiusMeters =
    radiusKm != null && Number.isFinite(radiusKm) && radiusKm > 0
      ? radiusKm * 1000
      : undefined;

  const showNoResultsOverlay = isEmptySearch;
  // Use current-search located pins (not sticky) so geo + ungeocoded results
  // still explain why the circle has no markers.
  const showMapEmptyOverlay =
    !isEmptySearch && locatedFromProps.length === 0;

  const trimmedQuery = searchQuery?.trim() ?? "";
  const statusMessage = showNoResultsOverlay
    ? trimmedQuery
      ? t("noResultsFor", { query: trimmedQuery })
      : t("noResults")
    : showMapEmptyOverlay
      ? t("mapEmpty")
      : "";
  // Include message kind so empty↔mapEmpty transitions also re-announce.
  const statusAnnouncementKey = `${searchKey}|${statusMessage}`;

  const router = useRouter();
  const pathname = usePathname();
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);
  /** Set to current searchKey when the user moves the map — clears on new search. */
  const [movedForKey, setMovedForKey] = useState<string | null>(null);
  const showSearchArea = movedForKey === searchKey;
  const [pendingArea, startAreaTransition] = useTransition();
  const suppressUserMoveRef = useRef(false);
  const mapAccent = useMapAccentPathOptions();

  function onSearchThisArea() {
    if (!mapInstance) return;
    const center = mapInstance.getCenter();
    const lat = roundCampgroundCoord(center.lat);
    const lng = roundCampgroundCoord(center.lng);
    if (lat === 0 && lng === 0) return;

    // Keep site filters (amps/water/…) but drop place/text/province
    // so the viewport search matches what the user sees (#39).
    // Read the live URL so a Split/List/Map replaceState is not dropped.
    const next = new URLSearchParams(window.location.search);
    next.set("lat", String(lat));
    next.set("lng", String(lng));
    next.set("radiusKm", String(radiusKmFromMapViewport(mapInstance)));
    next.delete("place");
    next.delete("q");
    next.delete("province");
    next.delete("country");
    const qs = next.toString();
    startAreaTransition(() => {
      router.replace(qs ? `${pathname}?${qs}` : pathname);
      setMovedForKey(null);
    });
  }

  return (
    <div
      className={cn("relative", className ?? "absolute inset-0 h-full w-full")}
    >
      <MapContainer
        center={centerTuple ?? positions[0] ?? defaultCenter}
        zoom={positions.length === 1 && !centerTuple ? 9 : defaultZoom}
        className="h-full w-full z-0 rounded-xl"
        scrollWheelZoom
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          // Demo OK on OSM's public tiles. Switch to a provider with an
          // SLA/API key (or self-host) before launch — public tile usage
          // policy is not for production booking traffic. Prefer the
          // non-{s} URL; the subdomain pattern is deprecated by OSM.
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <MapInvalidateSize />
        <FitMarkers
          // Empty search: don't pull the view toward leftover/stale pins;
          // geo empty still fits the circle via searchCenter + radiusKm.
          positions={isEmptySearch ? NO_POSITIONS : positions}
          searchCenter={centerTuple}
          radiusKm={radiusKm}
          freezeView={showingStalePins && !centerTuple}
          defaultCenter={defaultCenter}
          defaultZoom={defaultZoom}
          suppressRef={suppressUserMoveRef}
        />
        {centerTuple && radiusMeters != null ? (
          <Circle
            center={centerTuple}
            radius={radiusMeters}
            pathOptions={mapAccent.circle}
          />
        ) : null}
        {centerTuple ? (
          <CircleMarker
            center={centerTuple}
            radius={8}
            pathOptions={mapAccent.center}
          >
            <MapSearchCenterPopup label={t("searchCenter")} />
          </CircleMarker>
        ) : null}
        {displayedCampgrounds.map((campground) => (
          <CampgroundMarker
            key={campground.id}
            campground={campground}
            isHighlighted={highlightedId === campground.id}
            faded={showingStalePins}
            priceLabel={
              formatBrowse(
                campground.minPricePerNight,
                locale,
                campground.priceCurrency,
              ) ?? "·"
            }
            onHover={onHoverCampground}
            onSelect={onSelectCampground}
          />
        ))}
        <MapHandle onReady={setMapInstance} />
        <MapUserMoveWatcher
          suppressRef={suppressUserMoveRef}
          onUserMove={() => setMovedForKey(searchKey)}
        />
      </MapContainer>

      <MapStatusLiveRegion
        announcementKey={statusAnnouncementKey}
        message={statusMessage}
      />
      {showNoResultsOverlay || showMapEmptyOverlay ? (
        <MapEmptyOverlay message={statusMessage} />
      ) : null}
      {showSearchArea ? (
        <MapSearchAreaButton
          disabled={pendingArea || !mapInstance}
          label={t("searchThisArea")}
          onClick={onSearchThisArea}
        />
      ) : null}
    </div>
  );
}
