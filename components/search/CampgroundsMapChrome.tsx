"use client";

import { Campground } from "@/entities/campground";
import { Link } from "@/i18n/navigation";
import { formatCampgroundLocation } from "@/lib/format-campground-location";
import { routes, type CampgroundDetailQuery } from "@/lib/routes";
import L from "leaflet";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Marker, Popup } from "react-leaflet";

/**
 * Search-center / accent colours (circle + marker highlight).
 * Tokens live in globals.css (`--map-accent-stroke` / `--map-accent-fill`).
 * Leaflet `pathOptions` need computed color strings: SVG can take `var()`,
 * but canvas (`preferCanvas`) cannot.
 */
const MAP_ACCENT_STROKE_FALLBACK = "#0f766e";
const MAP_ACCENT_FILL_FALLBACK = "#14b8a6";

function readMapAccent(): { stroke: string; fill: string } {
  if (typeof document === "undefined") {
    return {
      stroke: MAP_ACCENT_STROKE_FALLBACK,
      fill: MAP_ACCENT_FILL_FALLBACK,
    };
  }
  const styles = getComputedStyle(document.documentElement);
  return {
    stroke:
      styles.getPropertyValue("--map-accent-stroke").trim() ||
      MAP_ACCENT_STROKE_FALLBACK,
    fill:
      styles.getPropertyValue("--map-accent-fill").trim() ||
      MAP_ACCENT_FILL_FALLBACK,
  };
}

export function useMapAccentPathOptions() {
  const [accent, setAccent] = useState(readMapAccent);

  useEffect(() => {
    const sync = () => {
      const next = readMapAccent();
      setAccent((prev) =>
        prev.stroke === next.stroke && prev.fill === next.fill ? prev : next,
      );
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  return useMemo(
    () => ({
      circle: {
        color: accent.stroke,
        fillColor: accent.fill,
        fillOpacity: 0.08,
        weight: 1.5,
      },
      center: {
        color: accent.stroke,
        fillColor: accent.fill,
        fillOpacity: 0.85,
        weight: 2,
      },
    }),
    [accent.stroke, accent.fill],
  );
}

export type LocatedCampground = Campground & {
  location: { lat: number; lng: number };
};

/**
 * Pin geometry — single source for DivIcon html, iconSize, and anchors.
 * Images served from /public/leaflet (copied from leaflet/dist/images).
 */
const CAMPGROUND_ICON_W = 25;
const CAMPGROUND_ICON_H = 41;
const CAMPGROUND_SHADOW_SIZE = 41;
const CAMPGROUND_ICON_SIZE: [number, number] = [
  CAMPGROUND_ICON_W,
  CAMPGROUND_ICON_H,
];
const CAMPGROUND_ICON_ANCHOR: [number, number] = [
  Math.floor(CAMPGROUND_ICON_W / 2),
  CAMPGROUND_ICON_H,
];
/** Leaflet default popup offset for a 41px-tall tip-anchored pin. */
const CAMPGROUND_POPUP_ANCHOR: [number, number] = [1, -34];

// Fallback for any Marker without an explicit icon (bundlers break Icon.Default paths).
const DefaultIcon = L.icon({
  iconUrl: "/leaflet/marker-icon.png",
  iconRetinaUrl: "/leaflet/marker-icon-2x.png",
  shadowUrl: "/leaflet/marker-shadow.png",
  iconSize: CAMPGROUND_ICON_SIZE,
  iconAnchor: CAMPGROUND_ICON_ANCHOR,
  popupAnchor: CAMPGROUND_POPUP_ANCHOR,
  shadowSize: [CAMPGROUND_SHADOW_SIZE, CAMPGROUND_SHADOW_SIZE],
});
L.Marker.prototype.options.icon = DefaultIcon;

/**
 * DivIcon with inner pin only (no embedded ground shadow). A shadow inside
 * markerPane stacks with each pin's z-index and can cover neighbours; glow on
 * highlight is enough for search. DefaultIcon above still uses shadowUrl for
 * any non-DivIcon Marker. Hover/highlight scales only the pin from its tip —
 * never transform-origin/scale the Leaflet-positioned root (inline translate3d).
 * Stable module constant — react-leaflet must not setIcon on these markers.
 */
const CampgroundIcon = L.divIcon({
  className: "campground-marker",
  html: `<img class="campground-marker__pin" src="/leaflet/marker-icon.png" srcset="/leaflet/marker-icon-2x.png 2x" width="${CAMPGROUND_ICON_W}" height="${CAMPGROUND_ICON_H}" alt="" draggable="false" />`,
  iconSize: CAMPGROUND_ICON_SIZE,
  iconAnchor: CAMPGROUND_ICON_ANCHOR,
  popupAnchor: CAMPGROUND_POPUP_ANCHOR,
});

/** Beat layer-point `y` so the highlighted pin stays above neighbors. */
const MARKER_HIGHLIGHT_Z_OFFSET = 10_000;
const MARKER_HIGHLIGHT_CLASS = "campground-marker--highlighted";

type CampgroundMarkerProps = {
  campground: LocatedCampground;
  isHighlighted: boolean;
  faded: boolean;
  detailQuery?: CampgroundDetailQuery;
  viewLabel: string;
  onHover?: (id: string | null) => void;
};

/**
 * Memoized pin so hover only re-renders the two markers involved, and
 * `eventHandlers` stay stable (avoids rebinding every Leaflet listener).
 */
export const CampgroundMarker = memo(function CampgroundMarker({
  campground,
  isHighlighted,
  faded,
  detailQuery,
  viewLabel,
  onHover,
}: CampgroundMarkerProps) {
  const markerRef = useRef<L.Marker | null>(null);

  const eventHandlers = useMemo(
    () => ({
      mouseover: () => {
        if (faded) return;
        onHover?.(campground.id);
      },
      mouseout: () => {
        if (faded) return;
        onHover?.(null);
      },
    }),
    [campground.id, faded, onHover],
  );

  // Highlight class on the DivIcon root (list ↔ map sync via highlightedId).
  // Visual scale/glow lives on the inner .campground-marker__pin so the tip
  // stays geographically anchored. Re-apply on Leaflet `add` for remove/re-add
  // while still highlighted. Does not cover setIcon (_initIcon) — CampgroundIcon
  // must stay a stable module constant so react-leaflet never calls setIcon.
  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    const apply = () => {
      const el = marker.getElement();
      if (!el) return;
      el.classList.toggle(MARKER_HIGHLIGHT_CLASS, isHighlighted);
    };
    apply();
    marker.on("add", apply);
    return () => {
      marker.off("add", apply);
    };
  }, [isHighlighted]);

  // Keyboard parity: Leaflet markers are focusable by default.
  useEffect(() => {
    if (faded || !onHover) return;
    const el = markerRef.current?.getElement();
    if (!el) return;
    const onFocus = () => onHover(campground.id);
    const onBlur = () => onHover(null);
    el.addEventListener("focus", onFocus);
    el.addEventListener("blur", onBlur);
    return () => {
      el.removeEventListener("focus", onFocus);
      el.removeEventListener("blur", onBlur);
    };
  }, [campground.id, faded, onHover]);

  return (
    <Marker
      ref={markerRef}
      position={[campground.location.lat, campground.location.lng]}
      title={campground.name}
      opacity={faded ? 0.5 : 1}
      icon={CampgroundIcon}
      zIndexOffset={isHighlighted ? MARKER_HIGHLIGHT_Z_OFFSET : 0}
      eventHandlers={eventHandlers}
    >
      <Popup>
        <div className="space-y-1 min-w-40">
          <p className="font-medium text-sm leading-tight">{campground.name}</p>
          <p className="text-xs text-muted-foreground">
            {formatCampgroundLocation(campground.city, campground.province)}
          </p>
          <Link
            href={routes.campgroundDetail(campground.id, detailQuery)}
            className="text-xs text-primary hover:underline"
          >
            {viewLabel}
          </Link>
        </div>
      </Popup>
    </Marker>
  );
});

/**
 * Persistent live region that re-announces when `announcementKey` changes even
 * if the message string is identical (two consecutive empty searches).
 * Clear on key change (render-time adjust), then set the message after a short
 * delay so screen readers commit the empty→text transition (#24 / #28).
 */
export function MapStatusLiveRegion({
  announcementKey,
  message,
}: {
  announcementKey: string;
  message: string;
}) {
  const [state, setState] = useState({ key: announcementKey, text: message });

  if (announcementKey !== state.key) {
    setState({ key: announcementKey, text: "" });
  }

  useEffect(() => {
    if (state.text !== "") return;
    const timer = window.setTimeout(() => {
      setState((prev) =>
        prev.key === announcementKey ? { ...prev, text: message } : prev,
      );
    }, 50);
    return () => window.clearTimeout(timer);
  }, [announcementKey, message, state.text]);

  return (
    <p role="status" aria-live="polite" className="sr-only">
      {state.text}
    </p>
  );
}

export function MapEmptyOverlay({ message }: { message: string }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 z-[500] flex justify-center pl-14 pr-3 pt-3"
    >
      <p className="max-w-[calc(100%-0.5rem)] rounded-md border border-border bg-background/95 px-3 py-2 text-sm text-muted-foreground shadow-sm">
        {message}
      </p>
    </div>
  );
}

export function MapSearchAreaButton({
  disabled,
  label,
  onClick,
}: {
  disabled: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <div className="absolute inset-x-0 bottom-3 z-[500] flex justify-center pointer-events-none">
      <button
        type="button"
        className="pointer-events-auto rounded-md border border-border bg-background/95 px-3 py-2 text-sm font-medium shadow-sm hover:bg-background disabled:opacity-60"
        disabled={disabled}
        onClick={onClick}
      >
        {label}
      </button>
    </div>
  );
}

export function MapSearchCenterPopup({ label }: { label: string }) {
  return (
    <Popup>
      <p className="text-sm font-medium">{label}</p>
    </Popup>
  );
}
