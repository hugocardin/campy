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
   * From search RPC `average_rating`. `null` when the park has no public
   * reviews (LEFT JOIN null) or the value was non-finite.
   */
  averageRating: number | null;
  /**
   * From search RPC `review_count`. `0` when the park has no public reviews
   * or the value was missing / non-finite / negative.
   */
  reviewCount: number;
  /**
   * Search-card hookup summary from existing site rows. Omitted when extras
   * were not loaded or the park has no matching hookup.
   */
  hookupBadge?: "full50" | "full30" | "full" | "electric" | null;
  /** Highest camping `sites.max_rig_length` in feet, when extras were loaded. */
  maxRigLengthFt?: number | null;
  /** Concise park amenity codes for search-card tags. */
  specAmenityCodes?: string[];
  /**
   * Signed-in bookmark state for this park. `null` when unsigned.
   * Omitted when bookmark extras were not loaded.
   */
  bookmarked?: boolean | null;
  /** Season-total rate when the seasonal stay filter is active (#193). */
  seasonalRate?: number | null;
  seasonStart?: string | null;
  seasonEnd?: string | null;
  seasonName?: string | null;
}
