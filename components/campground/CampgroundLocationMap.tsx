"use client";

import CampgroundMapPreview from "@/components/search/CampgroundMapPreview";
import { Campground } from "@/entities/campground";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useMemo } from "react";
import { MapContainer, Marker, TileLayer } from "react-leaflet";

type Props = {
  campground: Campground;
};

const PIN_ICON = L.icon({
  iconUrl: "/leaflet/marker-icon.png",
  iconRetinaUrl: "/leaflet/marker-icon-2x.png",
  shadowUrl: "/leaflet/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

export default function CampgroundLocationMap({ campground }: Props) {
  const location = campground.location;
  const position = useMemo(() => {
    if (!location) return null;
    const { lat, lng } = location;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat === 0 && lng === 0) return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return [lat, lng] as [number, number];
  }, [location]);

  if (!position) return null;

  return (
    <div className="space-y-3">
      <div className="h-56 overflow-hidden rounded-xl border border-border sm:h-64">
        <MapContainer
          center={position}
          zoom={11}
          className="h-full w-full z-0"
          scrollWheelZoom={false}
          dragging
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <Marker position={position} icon={PIN_ICON} />
        </MapContainer>
      </div>
      <CampgroundMapPreview campground={campground} showViewLink={false} />
    </div>
  );
}
