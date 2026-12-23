type CampgroundCoordinates = {
  lat: number;
  lng: number;
};

/**
 * Guest maps treat Null Island and out-of-range coordinates as missing.
 * A location object alone is not enough to render a pin.
 */
export function hasValidCampgroundLocation(
  location: CampgroundCoordinates | null | undefined,
): location is CampgroundCoordinates {
  if (!location) return false;
  const { lat, lng } = location;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}
