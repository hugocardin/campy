/**
 * Guest-assistant stay checks that booking RPCs enforce and quote RPCs do not.
 * Capacity uses the same age-band counting as `stay_party_capacity_count`.
 */

import {
  stayPartyCapacityCount,
  type CampgroundAgeBand,
} from "@/lib/age-band-pricing";
import type { GuestAssistantParty } from "@/lib/guest-assistant/tools";

export type GuestAssistantStayConstraint =
  | "park_inactive"
  | "below_min_stay"
  | "over_capacity"
  | "pets_not_allowed"
  | "over_pet_capacity";

export function guestAssistantNightCount(
  checkIn: string | null,
  checkOut: string | null,
): number | null {
  if (!checkIn || !checkOut) return null;
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null;
  }
  return Math.round((end - start) / 86_400_000);
}

/** Guests that count toward `sites.max_guests`. `null` when the party is unset. */
export function guestAssistantCapacityCount(
  party: GuestAssistantParty,
  bands: readonly CampgroundAgeBand[],
): number | null {
  if (party.adults != null) {
    return stayPartyCapacityCount(
      { adults: party.adults, childAges: party.childAges ?? [] },
      bands,
    );
  }
  if (party.guests != null) return party.guests;
  return null;
}

export function guestAssistantStayConstraint(input: {
  parkActive: boolean;
  stayType: "nightly" | "seasonal";
  checkIn: string | null;
  checkOut: string | null;
  minStayNights: number;
  maxGuests: number;
  maxPets: number | null;
  petFriendly: boolean;
  party: GuestAssistantParty;
  bands: readonly CampgroundAgeBand[];
}): GuestAssistantStayConstraint | null {
  if (!input.parkActive) return "park_inactive";

  if (input.stayType === "nightly") {
    const nights = guestAssistantNightCount(input.checkIn, input.checkOut);
    if (nights == null || nights < Math.max(input.minStayNights, 1)) {
      return "below_min_stay";
    }
  }

  const capacity = guestAssistantCapacityCount(input.party, input.bands);
  if (capacity != null && capacity > input.maxGuests) {
    return "over_capacity";
  }

  const pets = input.party.pets ?? 0;
  if (pets > 0 && !input.petFriendly) return "pets_not_allowed";
  if (pets > 0 && input.maxPets != null && pets > input.maxPets) {
    return "over_pet_capacity";
  }
  return null;
}

export function guestAssistantCurrency(
  priceCurrency: string | null | undefined,
  currency: string | null | undefined,
): string | null {
  const resolved = priceCurrency?.trim() || currency?.trim() || "";
  return resolved ? resolved : null;
}
