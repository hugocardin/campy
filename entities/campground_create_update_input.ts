import type { GuestPriceCurrency } from "@/lib/campground-price";

export interface CampgroundCreateUpdateInput {
  id: string | undefined;
  name: string;
  owner_id: string;
  description: string;
  address: string;
  city: string;
  province: string;
  country: string;
  /** Optional postal/ZIP; validated against the listing country when present. */
  postal: string;
  /** Listing currency for site base prices (CAD / USD / MXN). */
  currency: GuestPriceCurrency;
  website: string;
  phone: string;
  location: {
    lat: number;
    lng: number;
  };
  /** Nullable FK to `commission_types`. */
  commission_type_id: number | null;
  /** Commission amount (percent 0–100 or fixed ≥0). */
  commission_value: number | null;
  /**
   * Per-pet fee in listing currency (`>= 0`). Omitted on the generic
   * create/edit form; the dedicated Pet Fees page writes these columns.
   */
  pet_fee_amount?: number;
  /** `per_night` or `per_stay`. Omitted on the generic create/edit form. */
  pet_fee_mode?: "per_night" | "per_stay";
  /** IANA timezone for park calendar days. */
  timezone: string;
  /** Owner plan (#231). Platform admin only. */
  plan_code?: "starter" | "standard" | "pro";
  /** Park payment mode (#231). Platform admin only. */
  payment_mode?: "online" | "pay_at_park" | "both";
  /**
   * Allow checkout and a new arrival on the same day. Default true.
   * Owners, campground admins, and platform admin may change it.
   */
  same_day_turnover?: boolean;
}
