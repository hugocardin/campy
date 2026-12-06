import type { GuestPriceCurrency } from "@/lib/campground-price";

export interface Campground {
  id: string;
  name: string;
  description: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  country: string | null;
  /** Null when latitude/longitude are missing or invalid. */
  location: {
    lat: number;
    lng: number;
  } | null;
  /** Metres from search center when geo search is active; otherwise omitted. */
  distanceMeters?: number | null;
  /**
   * Min nightly among sites matching current guest filters (or all sites when
   * no site filters). Base price when stay dates are unset; average effective
   * nightly (weekend/season `pricing_rules`) when checkIn/lastNight are set.
   * From search RPCs (#24).
   */
  minPricePerNight?: number | null;
  /**
   * Listing currency for `minPricePerNight` / site prices
   * (`campgrounds.currency`: CAD / USD / MXN). Normalized at the data boundary.
   */
  priceCurrency: GuestPriceCurrency;
  website: string;
  phone: string;
  /**
   * Public park-media cover URL when set; null → guest UI uses placeholder.
   * From `v_campgrounds.cover_photo` / search RPC `cover_photo` (#57).
   */
  coverPhoto: string | null;
  /**
   * From search RPC `average_rating` / `v_campground_review_stats`.
   * Undefined when the RPC omitted stats or the park has no public reviews.
   */
  averageRating?: number | null;
  /**
   * From search RPC `review_count` / `v_campground_review_stats`.
   * Undefined when omitted; 0 / null when the park has no public reviews.
   */
  reviewCount?: number | null;
}
