/**
 * Park-ops sub-navigation matching for `/platformAdmin/campgrounds/[id]/...`.
 */

export const PARK_OPS_TABS = [
  "overview",
  "sites",
  "availability",
  "occupancy",
  "bookings",
  "messages",
  "amenities",
  "ageBands",
  "petFees",
  "assistant",
  "seasonal",
  "edit",
] as const;

export type ParkOpsTab = (typeof PARK_OPS_TABS)[number];

export function parkOpsCampgroundBase(campgroundId: string): string {
  return `/platformAdmin/campgrounds/${campgroundId}`;
}

/**
 * Resolve the active park-ops tab from a locale-stripped pathname.
 * Site subpages keep the Sites tab selected. A trailing slash on the park
 * base still means Overview. Unmapped subroutes select no tab.
 */
export function parkOpsActiveTab(
  pathname: string,
  campgroundId: string,
): ParkOpsTab | null {
  const base = parkOpsCampgroundBase(campgroundId);
  if (pathname === base || pathname === `${base}/`) return "overview";
  if (pathname === `${base}/edit` || pathname.startsWith(`${base}/edit/`)) {
    return "edit";
  }
  if (
    pathname === `${base}/amenities` ||
    pathname.startsWith(`${base}/amenities/`)
  ) {
    return "amenities";
  }
  if (
    pathname === `${base}/age-bands` ||
    pathname.startsWith(`${base}/age-bands/`)
  ) {
    return "ageBands";
  }
  if (
    pathname === `${base}/pet-fees` ||
    pathname.startsWith(`${base}/pet-fees/`)
  ) {
    return "petFees";
  }
  if (
    pathname === `${base}/assistant` ||
    pathname.startsWith(`${base}/assistant/`)
  ) {
    return "assistant";
  }
  if (
    pathname === `${base}/seasonal` ||
    pathname.startsWith(`${base}/seasonal/`)
  ) {
    return "seasonal";
  }
  if (
    pathname === `${base}/occupancy` ||
    pathname.startsWith(`${base}/occupancy/`)
  ) {
    return "occupancy";
  }
  if (
    pathname === `${base}/bookings` ||
    pathname.startsWith(`${base}/bookings/`)
  ) {
    return "bookings";
  }
  if (
    pathname === `${base}/messages` ||
    pathname.startsWith(`${base}/messages/`)
  ) {
    return "messages";
  }
  if (
    pathname === `${base}/availability` ||
    pathname.startsWith(`${base}/availability/`)
  ) {
    return "availability";
  }
  if (pathname === `${base}/sites` || pathname.startsWith(`${base}/sites/`)) {
    return "sites";
  }
  return null;
}
