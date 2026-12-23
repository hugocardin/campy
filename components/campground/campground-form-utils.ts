import type { CampgroundAdmin } from "@/entities/campground-admin";
import {
  GUEST_PRICE_CURRENCY,
  resolveCampgroundPriceCurrency,
  type GuestPriceCurrency,
} from "@/lib/campground-price";
import {
  countryDefaultCurrency,
  parseCountryCode,
  resolveRegionCode,
} from "@/lib/countries";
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
  postal: string;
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
    postal: campground.postalCode ?? "",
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

/**
 * Apply a country change using `lib/countries.ts`: drop a region that no longer
 * matches, clear postal whenever the country changes, and set the country
 * default currency unless it is locked.
 */
export function applyListingCountryChange<
  T extends {
    country: string;
    province: string;
    postal: string;
    currency: GuestPriceCurrency;
  },
>(
  form: T,
  nextCountryRaw: string,
  options: { currencyLocked: boolean },
): T {
  const nextCountry = parseCountryCode(nextCountryRaw);
  if (!nextCountry) {
    return { ...form, country: nextCountryRaw };
  }
  const regionStillValid = Boolean(
    resolveRegionCode(nextCountry, form.province),
  );
  const countryChanged = parseCountryCode(form.country) !== nextCountry;
  const nextCurrency = options.currencyLocked
    ? form.currency
    : (countryDefaultCurrency(nextCountry) ?? form.currency);
  return {
    ...form,
    country: nextCountry,
    province: regionStillValid ? form.province : "",
    postal: countryChanged ? "" : form.postal,
    currency: nextCurrency,
  };
}
