/**
 * Guest booking assistant tool input validation (#90 slice 3).
 * Electrical outlets are exact: 15/20 A (stored as 15), 30 A, and 50 A.
 * Rig length is canonical feet. Site types are catalog codes.
 */

import { normalizeStayParty } from "@/lib/age-band-pricing";
import { parseCreateBookingStay } from "@/lib/bookings/create";
import { parseSearchStayDates } from "@/lib/campground-search";
import {
  ELECTRICITY_AMP_15_20,
  parseElectricityAmp,
  type ElectricityAmp,
} from "@/lib/electricity-amps";
import { normalizeGuestCount } from "@/lib/guest-count";
import {
  isGuestSiteTypeCode,
  normalizeGuestSiteTypes,
} from "@/lib/guest-site-types";
import { isUuid } from "@/lib/is-uuid";
import { routes } from "@/lib/routes";
import { normalizePets } from "@/lib/search-party";
import {
  parseGuestRigLength,
  parseRigLengthUnit,
  type RigLengthUnit,
} from "@/lib/site-rig-length";
import { parseStayType, type StayType } from "@/lib/stay-type";
import { countryForRegionCode, parseCountryCode } from "@/lib/countries";
import { resolveListingRegionCode } from "@/lib/listing-regions";

export type GuestAssistantStayType = StayType;

export type GuestAssistantParty = {
  guests: number | null;
  adults: number | null;
  childAges: number[] | null;
  pets: number | null;
};

export type GuestAssistantSearchInput = {
  q: string | null;
  province: string | null;
  country: string | null;
  stayType: GuestAssistantStayType;
  checkIn: string | null;
  lastNight: string | null;
  checkOut: string | null;
  party: GuestAssistantParty;
  siteTypes: string[];
  rigLengthFeet: number | null;
  amps: ElectricityAmp[];
  water: boolean;
  sewer: boolean;
};

export type GuestAssistantSiteStayInput = {
  campgroundId: string;
  siteId: string;
  stayType: GuestAssistantStayType;
  checkIn: string | null;
  lastNight: string | null;
  checkOut: string | null;
  seasonId: string | null;
  party: GuestAssistantParty;
};

export type GuestAssistantHoldInput = GuestAssistantSiteStayInput & {
  guestAsked: true;
};

export type ToolValidation<T> =
  | { ok: true; value: T }
  | { ok: false; code: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function optionalString(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function optionalBoolean(value: unknown): boolean {
  return value === true;
}

/**
 * Parse an outlet amp for the assistant.
 * `20` is rejected: 15 A and 20 A share the 15/20 A low tier stored as 15.
 */
export function parseGuestAssistantAmp(
  value: unknown,
): ElectricityAmp | undefined {
  if (value === "15/20" || value === "15/20A" || value === "15/20 A") {
    return ELECTRICITY_AMP_15_20;
  }
  if (typeof value === "string") {
    const compact = value.trim().toLowerCase().replace(/\s+/g, "");
    if (compact === "15/20" || compact === "15/20a") {
      return ELECTRICITY_AMP_15_20;
    }
  }
  return parseElectricityAmp(value);
}

export function parseGuestAssistantAmps(
  value: unknown,
): ToolValidation<ElectricityAmp[]> {
  if (value == null) return { ok: true, value: [] };
  if (!Array.isArray(value)) return { ok: false, code: "invalid_amps" };
  const amps: ElectricityAmp[] = [];
  for (const entry of value) {
    if (entry === 20) {
      return { ok: false, code: "amp_20_not_separate" };
    }
    if (typeof entry === "string") {
      const compact = entry.trim().toLowerCase().replace(/\s+/g, "");
      if (compact === "20" || compact === "20a") {
        return { ok: false, code: "amp_20_not_separate" };
      }
    }
    const amp = parseGuestAssistantAmp(entry);
    if (amp == null) return { ok: false, code: "invalid_amps" };
    amps.push(amp);
  }
  return { ok: true, value: [...new Set(amps)] };
}

export function parseGuestAssistantRigLength(input: {
  rigLength?: unknown;
  rigUnit?: unknown;
}): ToolValidation<number | null> {
  if (input.rigLength == null || input.rigLength === "") {
    return { ok: true, value: null };
  }
  const unit: RigLengthUnit = parseRigLengthUnit(
    typeof input.rigUnit === "string" ? input.rigUnit : undefined,
  );
  const feet = parseGuestRigLength(
    typeof input.rigLength === "number" || typeof input.rigLength === "string"
      ? input.rigLength
      : null,
    unit,
  );
  if (feet == null) return { ok: false, code: "invalid_rig_length" };
  return { ok: true, value: feet };
}

export function parseGuestAssistantSiteTypes(
  value: unknown,
): ToolValidation<string[]> {
  if (value == null) return { ok: true, value: [] };
  if (!Array.isArray(value)) return { ok: false, code: "invalid_site_types" };
  const codes: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      return { ok: false, code: "invalid_site_types" };
    }
    const code = entry.trim().toUpperCase();
    if (!isGuestSiteTypeCode(code)) {
      return { ok: false, code: "invalid_site_types" };
    }
    codes.push(code);
  }
  return { ok: true, value: normalizeGuestSiteTypes(codes) };
}

export function parseGuestAssistantParty(
  input: Record<string, unknown>,
): ToolValidation<GuestAssistantParty> {
  let guests: number | null = null;
  let adults: number | null = null;
  let childAges: number[] | null = null;
  if (input.adults != null || input.childAges != null) {
    const party = normalizeStayParty(input.adults, input.childAges ?? []);
    if (party == null) return { ok: false, code: "invalid_party" };
    adults = party.adults;
    childAges = party.childAges;
    guests = party.adults + party.childAges.length;
  } else if (input.guests != null) {
    const normalized = normalizeGuestCount(
      typeof input.guests === "number" ? input.guests : Number(input.guests),
    );
    if (normalized == null) return { ok: false, code: "invalid_guests" };
    guests = normalized;
  }

  let pets: number | null = null;
  if (input.pets != null) {
    const normalizedPets = normalizePets(
      typeof input.pets === "number" ? input.pets : Number(input.pets),
    );
    if (normalizedPets == null) return { ok: false, code: "invalid_pets" };
    pets = normalizedPets;
  }

  return { ok: true, value: { guests, adults, childAges, pets } };
}

function parseStayTypeOrNightly(value: unknown): GuestAssistantStayType {
  if (typeof value !== "string") return "nightly";
  return parseStayType(value) ?? "nightly";
}

export function guestAssistantCheckoutHref(input: {
  campgroundId: string;
  siteId: string;
  stayType: GuestAssistantStayType;
  checkIn?: string | null;
  lastNight?: string | null;
  seasonId?: string | null;
  party?: GuestAssistantParty;
}): string {
  return routes.campgroundSiteBook(input.campgroundId, input.siteId, {
    checkIn: input.checkIn ?? undefined,
    lastNight: input.lastNight ?? undefined,
    guests: input.party?.guests ?? undefined,
    adults: input.party?.adults ?? undefined,
    childAges: input.party?.childAges ?? undefined,
    pets: input.party?.pets ?? undefined,
    stayType: input.stayType === "seasonal" ? "seasonal" : undefined,
    seasonId: input.seasonId ?? undefined,
  });
}

export function parseSearchCampgroundsInput(
  raw: unknown,
): ToolValidation<GuestAssistantSearchInput> {
  const input = asRecord(raw) ?? {};
  const stayType = parseStayTypeOrNightly(input.stayType);
  const checkIn = optionalString(input.checkIn);
  const lastNight = optionalString(input.lastNight);
  let checkOut: string | null = null;
  if (stayType === "nightly" && (checkIn || lastNight)) {
    const stay = parseSearchStayDates({
      checkIn: checkIn ?? undefined,
      lastNight: lastNight ?? undefined,
    });
    if (!stay) return { ok: false, code: "invalid_stay" };
    checkOut = stay.checkOut;
  }
  if (stayType === "seasonal" && (checkIn || lastNight)) {
    return { ok: false, code: "seasonal_uses_season_window" };
  }

  const party = parseGuestAssistantParty(input);
  if (!party.ok) return party;
  const siteTypes = parseGuestAssistantSiteTypes(input.siteTypes);
  if (!siteTypes.ok) return siteTypes;
  const rig = parseGuestAssistantRigLength({
    rigLength: input.rigLength,
    rigUnit: input.rigUnit,
  });
  if (!rig.ok) return rig;
  const amps = parseGuestAssistantAmps(input.amps);
  if (!amps.ok) return amps;

  const provinceRaw = optionalString(input.province);
  const province = provinceRaw ? resolveListingRegionCode(provinceRaw) : null;
  if (provinceRaw && !province) return { ok: false, code: "invalid_province" };

  const countryRaw = optionalString(input.country);
  const country = countryRaw ? parseCountryCode(countryRaw) : null;
  if (countryRaw && !country) return { ok: false, code: "invalid_country" };
  if (province && country && countryForRegionCode(province) !== country) {
    return { ok: false, code: "province_country_mismatch" };
  }

  const q = optionalString(input.q);
  return {
    ok: true,
    value: {
      q: q ? q.slice(0, 100) : null,
      province,
      country,
      stayType,
      checkIn: stayType === "nightly" ? checkIn : null,
      lastNight: stayType === "nightly" ? lastNight : null,
      checkOut,
      party: party.value,
      siteTypes: siteTypes.value,
      rigLengthFeet: rig.value,
      amps: amps.value,
      water: optionalBoolean(input.water),
      sewer: optionalBoolean(input.sewer),
    },
  };
}

function parseSiteStayCommon(
  raw: unknown,
  options: { requireSeason: boolean; requireNightlyDates: boolean },
): ToolValidation<GuestAssistantSiteStayInput> {
  const input = asRecord(raw);
  if (!input) return { ok: false, code: "invalid_input" };
  const campgroundId = optionalString(input.campgroundId) ?? "";
  const siteId = optionalString(input.siteId) ?? "";
  if (!isUuid(campgroundId) || !isUuid(siteId)) {
    return { ok: false, code: "invalid_site" };
  }
  const stayType = parseStayTypeOrNightly(input.stayType);
  const seasonId = optionalString(input.seasonId);
  if (stayType === "seasonal") {
    if (!seasonId || !isUuid(seasonId)) {
      return { ok: false, code: "season_required" };
    }
  } else if (seasonId) {
    return { ok: false, code: "season_not_for_nightly" };
  }

  const checkIn = optionalString(input.checkIn);
  const lastNight = optionalString(input.lastNight);
  let checkOut: string | null = null;
  if (stayType === "nightly") {
    if (options.requireNightlyDates || checkIn || lastNight) {
      if (!checkIn || !lastNight) return { ok: false, code: "invalid_stay" };
      const stay = parseCreateBookingStay({ checkIn, lastNight });
      if (!stay.ok) return { ok: false, code: stay.reason };
      checkOut = stay.checkOut;
    }
  } else if (checkIn || lastNight) {
    return { ok: false, code: "seasonal_uses_season_window" };
  }

  const party = parseGuestAssistantParty(input);
  if (!party.ok) return party;

  if (options.requireSeason && stayType === "seasonal" && !seasonId) {
    return { ok: false, code: "season_required" };
  }

  return {
    ok: true,
    value: {
      campgroundId,
      siteId,
      stayType,
      checkIn: stayType === "nightly" ? checkIn : null,
      lastNight: stayType === "nightly" ? lastNight : null,
      checkOut,
      seasonId: stayType === "seasonal" ? seasonId : null,
      party: party.value,
    },
  };
}

export function parseCheckAvailabilityInput(
  raw: unknown,
): ToolValidation<GuestAssistantSiteStayInput> {
  const parsed = parseSiteStayCommon(raw, {
    requireSeason: true,
    requireNightlyDates: true,
  });
  return parsed;
}

export function parseQuotePriceInput(
  raw: unknown,
): ToolValidation<GuestAssistantSiteStayInput> {
  return parseSiteStayCommon(raw, {
    requireSeason: true,
    requireNightlyDates: true,
  });
}

export function parseCreateHoldInput(
  raw: unknown,
): ToolValidation<GuestAssistantHoldInput> {
  const input = asRecord(raw);
  if (!input) return { ok: false, code: "invalid_input" };
  if (input.guestAsked !== true) {
    return { ok: false, code: "guest_did_not_ask" };
  }
  const parsed = parseSiteStayCommon(raw, {
    requireSeason: true,
    requireNightlyDates: true,
  });
  if (!parsed.ok) return parsed;
  return { ok: true, value: { ...parsed.value, guestAsked: true } };
}

export function parseListSitesInput(
  raw: unknown,
): ToolValidation<{ campgroundId: string }> {
  const input = asRecord(raw);
  const campgroundId = optionalString(input?.campgroundId) ?? "";
  if (!isUuid(campgroundId)) return { ok: false, code: "invalid_campground" };
  return { ok: true, value: { campgroundId } };
}
