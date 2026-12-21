"use client";

import { Campground } from "@/entities/campground";
import L from "leaflet";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Marker, Popup } from "react-leaflet";

/**
 * Search-center / accent colours (circle + marker highlight).
 * Tokens live in globals.css (`--map-accent-stroke` / `--map-accent-fill`).
 * Leaflet `pathOptions` need computed color strings: SVG can take `var()`,
 * but canvas (`preferCanvas`) cannot.
 */
const MAP_ACCENT_STROKE_FALLBACK = "#c8511b";
const MAP_ACCENT_FILL_FALLBACK = "rgba(200, 81, 27, 0.14)";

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
        // Fill token already carries alpha (0.14 / 0.18). Do not multiply again.
        fillOpacity: 1,
        weight: 1.5,
      },
      center: {
        color: accent.stroke,
        fillColor: accent.stroke,
        fillOpacity: 1,
        weight: 2,
      },
    }),
    [accent.stroke, accent.fill],
  );
}

export type LocatedCampground = Campground & {
  location: { lat: number; lng: number };
};

const PRICE_PIN_H = 28;

// Fallback for any Marker without an explicit icon (bundlers break Icon.Default paths).
const DefaultIcon = L.icon({
  iconUrl: "/leaflet/marker-icon.png",
  iconRetinaUrl: "/leaflet/marker-icon-2x.png",
  shadowUrl: "/leaflet/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});
L.Marker.prototype.options.icon = DefaultIcon;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function pricePinIcon(label: string): L.DivIcon {
  const safe = escapeHtml(label);
  return L.divIcon({
    className: "campground-price-marker",
    html: `<span class="campground-price-marker__label">${safe}</span>`,
    iconSize: [Math.max(44, label.length * 8 + 16), PRICE_PIN_H],
    iconAnchor: [Math.max(22, (label.length * 8 + 16) / 2), PRICE_PIN_H],
  });
}

/** Beat layer-point `y` so the highlighted pin stays above neighbors. */
const MARKER_HIGHLIGHT_Z_OFFSET = 10_000;
const MARKER_HIGHLIGHT_CLASS = "campground-price-marker--highlighted";

type CampgroundMarkerProps = {
  campground: LocatedCampground;
  isHighlighted: boolean;
  faded: boolean;
  priceLabel: string;
  onHover?: (id: string | null) => void;
  onSelect?: (id: string) => void;
};

/**
 * Memoized pin so hover only re-renders the two markers involved, and
 * `eventHandlers` stay stable (avoids rebinding every Leaflet listener).
 */
export const CampgroundMarker = memo(function CampgroundMarker({
  campground,
  isHighlighted,
  faded,
  priceLabel,
  onHover,
  onSelect,
}: CampgroundMarkerProps) {
  const markerRef = useRef<L.Marker | null>(null);
  // Keep the DivIcon stable across highlight changes. React-Leaflet calls
  // setIcon when the icon identity changes, which replaces the marker DOM
  // and drops keyboard focus. Highlight is a class toggle on the existing node.
  const icon = useMemo(() => pricePinIcon(priceLabel), [priceLabel]);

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
      click: () => {
        if (faded) return;
        onSelect?.(campground.id);
      },
    }),
    [campground.id, faded, onHover, onSelect],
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
  }, [isHighlighted, icon]);

  // Keyboard parity: Leaflet markers are focusable by default.
  // Re-bind when the price label recreates the icon, and on Leaflet `add`.
  useEffect(() => {
    if (faded || !onHover) return;
    const marker = markerRef.current;
    if (!marker) return;
    const onFocus = () => onHover(campground.id);
    const onBlur = () => onHover(null);
    let bound: HTMLElement | null = null;
    const bind = () => {
      const el = marker.getElement();
      if (!el || el === bound) return;
      if (bound) {
        bound.removeEventListener("focus", onFocus);
        bound.removeEventListener("blur", onBlur);
      }
      bound = el;
      el.addEventListener("focus", onFocus);
      el.addEventListener("blur", onBlur);
    };
    bind();
    marker.on("add", bind);
    return () => {
      marker.off("add", bind);
      if (bound) {
        bound.removeEventListener("focus", onFocus);
        bound.removeEventListener("blur", onBlur);
      }
    };
  }, [campground.id, faded, onHover, icon]);

  return (
    <Marker
      ref={markerRef}
      position={[campground.location.lat, campground.location.lng]}
      title={campground.name}
      opacity={faded ? 0.5 : 1}
      icon={icon}
      zIndexOffset={isHighlighted ? MARKER_HIGHLIGHT_Z_OFFSET : 0}
      eventHandlers={eventHandlers}
    />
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
    <div className="absolute inset-x-0 bottom-24 z-[500] flex justify-center pointer-events-none">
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
