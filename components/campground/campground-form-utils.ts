import type { CampgroundAdmin } from "@/entities/campground-admin";
import {
  GUEST_PRICE_CURRENCY,
  resolveCampgroundPriceCurrency,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  DEFAULT_CAMPGROUND_PET_FEES,
  type CampgroundPetFees,
  type PetFeeMode,
} from "@/lib/pet-fees";

export type CampgroundFormData = {
  id?: string;
  name: string;
  owner_id: string;
  description: string;
  address: string;
  city: string;
  province: string;
  country: string;
  currency: GuestPriceCurrency;
  website: string;
  phone: string;
  location: {
    lat: string;
    lng: string;
  };
  /** Empty string = no commission type. */
  commission_type_id: string;
  commission_value: string;
  /** Per-pet fee as typed. Blank is saved as 0. */
  pet_fee_amount: string;
  pet_fee_mode: PetFeeMode;
};

/**
 * Converts a CampgroundAdmin entity (or null for create) into the shape expected by CampgroundFormClient's initialData prop.
 */
export function toCampgroundFormData(
  campground: CampgroundAdmin,
  petFees: CampgroundPetFees = DEFAULT_CAMPGROUND_PET_FEES,
): CampgroundFormData | undefined {
  if (!campground) {
    return undefined;
  }

  return {
    id: campground.id,
    name: campground.name ?? "",
    owner_id: campground.owner_id ?? "",
    description: campground.description ?? "",
    address: campground.address ?? "",
    city: campground.city ?? "",
    province: campground.province ?? "",
    country: campground.country ?? "",
    currency: resolveCampgroundPriceCurrency(
      campground.currency ?? GUEST_PRICE_CURRENCY,
    ),
    website: campground.website ?? "",
    phone: campground.phone ?? "",
    location: {
      lat: String(campground.location?.lat ?? ""),
      lng: String(campground.location?.lng ?? ""),
    },
    commission_type_id:
      campground.commission_type_id != null
        ? String(campground.commission_type_id)
        : "",
    commission_value:
      campground.commission_type_id != null
        ? String(campground.commission_value ?? 0)
        : "",
    pet_fee_amount: String(petFees.petFeeAmount),
    pet_fee_mode: petFees.petFeeMode,
  };
}
