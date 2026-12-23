/**
 * Pet fee helpers (#165). Pets stay separate from guest_count and child age bands.
 * Matches SQL `stay_pet_fee_total` / search nightly estimates:
 * per_night = pets * amount * nights; per_stay = pets * amount.
 * Undated nightly estimates add pets * amount for both modes so price sort
 * includes the stay fee.
 */

import { SEARCH_PETS_MAX, normalizePets } from "@/lib/search-party";

export const PET_FEE_MODES = ["per_night", "per_stay"] as const;
export type PetFeeMode = (typeof PET_FEE_MODES)[number];

export type CampgroundPetFees = {
  petFeeAmount: number;
  petFeeMode: PetFeeMode;
};

export const DEFAULT_CAMPGROUND_PET_FEES: CampgroundPetFees = {
  petFeeAmount: 0,
  petFeeMode: "per_night",
};

/** `campgrounds.pet_fee_amount numeric(8,2)` upper bound. */
export const PET_FEE_AMOUNT_MAX = 999_999.99;

/** Inclusive `sites.max_pets` bounds (NULL is a separate “no site cap”). */
export const SITE_MAX_PETS_MIN = 0;
export const SITE_MAX_PETS_MAX = 10;

const PET_FEE_AMOUNT_DECIMAL = /^\d+(?:\.\d{1,2})?$/;

export function isPetFeeMode(value: unknown): value is PetFeeMode {
  return value === "per_night" || value === "per_stay";
}

/**
 * Park-ops write parser for `pet_fee_amount`.
 * Blank → 0 (schema default / no fee). Rejects negatives, NaN, extra fraction
 * digits, and amounts above numeric(8,2). Accepts a French decimal comma.
 */
export function parsePetFeeAmountInput(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > PET_FEE_AMOUNT_MAX) {
      return undefined;
    }
    const rounded = Math.round(value * 100) / 100;
    if (Math.abs(value - rounded) > 1e-9) return undefined;
    return rounded;
  }
  if (value == null) return 0;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return 0;
  const normalized = /^\d+,\d{1,2}$/.test(trimmed)
    ? trimmed.replace(",", ".")
    : trimmed;
  if (!PET_FEE_AMOUNT_DECIMAL.test(normalized)) return undefined;
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0 || n > PET_FEE_AMOUNT_MAX) return undefined;
  return Math.round(n * 100) / 100;
}

/**
 * Resolve a pet fee write. Create may omit the amount and store 0.
 * Update must reject null/undefined so a partial payload cannot wipe a fee.
 * A blank string still saves as 0, matching the form.
 */
export function resolvePetFeeAmountWrite(
  value: unknown,
  options: { defaultIfMissing: boolean },
): number | undefined {
  if (value == null) {
    return options.defaultIfMissing ? 0 : undefined;
  }
  return parsePetFeeAmountInput(value);
}

/** Strict write parser. Unknown modes are rejected (guest reads still default). */
export function parsePetFeeModeInput(value: unknown): PetFeeMode | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return isPetFeeMode(trimmed) ? trimmed : undefined;
}

/**
 * Park-ops write parser for `sites.max_pets`.
 * Blank / null → null (no site cap). `0` disallows pets. Integers 0..10 only.
 */
export function parseMaxPetsWriteInput(
  value: unknown,
): { ok: true; maxPets: number | null } | { ok: false } {
  if (value == null) return { ok: true, maxPets: null };
  if (typeof value === "number") {
    if (
      !Number.isInteger(value) ||
      value < SITE_MAX_PETS_MIN ||
      value > SITE_MAX_PETS_MAX
    ) {
      return { ok: false };
    }
    return { ok: true, maxPets: value };
  }
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (trimmed === "") return { ok: true, maxPets: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const n = Number(trimmed);
  if (
    !Number.isInteger(n) ||
    n < SITE_MAX_PETS_MIN ||
    n > SITE_MAX_PETS_MAX
  ) {
    return { ok: false };
  }
  return { ok: true, maxPets: n };
}

export function parsePetFeeMode(value: unknown): PetFeeMode {
  return value === "per_stay" ? "per_stay" : "per_night";
}

export function parsePetFeeAmount(value: unknown): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : 0;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

export function parseCampgroundPetFees(row: {
  pet_fee_amount?: unknown;
  pet_fee_mode?: unknown;
} | null): CampgroundPetFees {
  if (row == null) return { ...DEFAULT_CAMPGROUND_PET_FEES };
  return {
    petFeeAmount: parsePetFeeAmount(row.pet_fee_amount),
    petFeeMode: parsePetFeeMode(row.pet_fee_mode),
  };
}

/** NULL max_pets = no site cap. 0 disallows pets. */
export function parseSiteMaxPets(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (
    !Number.isInteger(n) ||
    n < SITE_MAX_PETS_MIN ||
    n > SITE_MAX_PETS_MAX
  ) {
    return null;
  }
  return n;
}

export function siteAllowsPets(
  petFriendly: boolean,
  maxPets: number | null | undefined,
): boolean {
  if (!petFriendly) return false;
  return maxPets !== 0;
}

/** Selector / booking cap. Hidden sites use 0. NULL max_pets uses the search max. */
export function bookingPetsMax(
  petFriendly: boolean,
  maxPets: number | null | undefined,
): number {
  if (!siteAllowsPets(petFriendly, maxPets)) return 0;
  if (maxPets == null) return SEARCH_PETS_MAX;
  return Math.min(maxPets, SEARCH_PETS_MAX);
}

export function clampBookingPets(
  pets: unknown,
  petFriendly: boolean,
  maxPets: number | null | undefined,
): number {
  const normalized = normalizePets(pets) ?? 0;
  return Math.min(normalized, bookingPetsMax(petFriendly, maxPets));
}

export function siteMatchesPetCount(
  pets: number,
  petFriendly: boolean,
  maxPets: number | null | undefined,
): boolean {
  if (pets <= 0) return true;
  if (!siteAllowsPets(petFriendly, maxPets)) return false;
  if (maxPets == null) return true;
  return maxPets >= pets;
}

export function stayPetFeeTotal(
  pets: number,
  amount: number,
  mode: PetFeeMode,
  nights: number,
): number {
  const count = normalizePets(pets) ?? 0;
  const fee = parsePetFeeAmount(amount);
  if (count <= 0 || fee <= 0 || !Number.isInteger(nights) || nights < 1) {
    return 0;
  }
  const total = mode === "per_stay" ? count * fee : count * fee * nights;
  return Math.round(total * 100) / 100;
}

/**
 * Add the pet fee to a site nightly display.
 * Undated: pets * amount (both modes), matching SQL card estimates.
 * Dated: stay pet fee / nights.
 */
export function nightlyPriceWithPetFee(
  nightly: number,
  pets: number,
  fees: CampgroundPetFees,
  nights?: number | null,
): number {
  if (!Number.isFinite(nightly)) return nightly;
  const count = normalizePets(pets) ?? 0;
  if (count <= 0 || fees.petFeeAmount <= 0) return nightly;
  if (nights == null || nights < 1) {
    return Math.round((nightly + count * fees.petFeeAmount) * 100) / 100;
  }
  const stayFee = stayPetFeeTotal(
    count,
    fees.petFeeAmount,
    fees.petFeeMode,
    nights,
  );
  return Math.round((nightly + stayFee / nights) * 100) / 100;
}

export type PetFeeSnapshot = {
  petFeeAmount: number;
  petFeeMode: PetFeeMode;
  petFeeTotal: number;
};

export function parsePetFeeSnapshot(value: unknown): PetFeeSnapshot | null {
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (
    !("pet_fee_amount" in row) ||
    !("pet_fee_mode" in row) ||
    !("pet_fee_total" in row)
  ) {
    return null;
  }
  return {
    petFeeAmount: parsePetFeeAmount(row.pet_fee_amount),
    petFeeMode: parsePetFeeMode(row.pet_fee_mode),
    petFeeTotal: parsePetFeeAmount(row.pet_fee_total),
  };
}
