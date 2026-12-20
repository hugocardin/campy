import type { CampgroundHookupFilters } from "@/lib/campground-search";
import {
  ELECTRICITY_AMP_NONE,
  type ElectricityAmpFilterOption,
  ampsWithoutNone,
  normalizeElectricityAmpFilters,
} from "@/lib/electricity-amps";

/** Exclusive full-hookup presets: water + sewer + that amp tier on one site. */
export const FULL_HOOKUP_PRESETS = [30, 50] as const;
export type FullHookupPreset = (typeof FULL_HOOKUP_PRESETS)[number];

export function isFullHookupPreset(
  value: unknown,
): value is FullHookupPreset {
  return value === 30 || value === 50;
}

/**
 * Active preset when Full hookup is on and electricity is exactly 30A or 50A.
 * Legacy `fullHookup=1` with no amp (any electricity) returns null.
 */
export function fullHookupPresetFromFilters(
  hookups: Pick<CampgroundHookupFilters, "amps" | "fullHookup">,
): FullHookupPreset | null {
  if (!hookups.fullHookup) return null;
  const amps = ampsWithoutNone(hookups.amps);
  if (amps.length === 1 && isFullHookupPreset(amps[0])) return amps[0];
  return null;
}

/** Apply or clear a preset. Clearing drops implied water/sewer/amps. */
export function applyFullHookupPreset(
  preset: FullHookupPreset | null,
): CampgroundHookupFilters {
  if (preset == null) {
    return { amps: [], water: false, sewer: false, fullHookup: false };
  }
  return {
    amps: [preset],
    water: false,
    sewer: false,
    fullHookup: true,
  };
}

/** Clicking the active preset clears it; the other preset replaces it. */
export function toggleFullHookupPreset(
  hookups: Pick<CampgroundHookupFilters, "amps" | "fullHookup">,
  preset: FullHookupPreset,
): CampgroundHookupFilters {
  const current = fullHookupPresetFromFilters(hookups);
  return applyFullHookupPreset(current === preset ? null : preset);
}

export function toggleCustomAmpFilter(
  current: readonly ElectricityAmpFilterOption[],
  value: ElectricityAmpFilterOption,
  checked: boolean,
): ElectricityAmpFilterOption[] {
  const set = new Set(normalizeElectricityAmpFilters(current));
  if (checked) set.add(value);
  else set.delete(value);
  return normalizeElectricityAmpFilters([...set]);
}

/** Custom utilities apply only when no full-hookup preset (or legacy flag) is on. */
export function customHookupsVisible(
  hookups: Pick<CampgroundHookupFilters, "fullHookup">,
): boolean {
  return !hookups.fullHookup;
}

export function hookupsForCustomEdit(
  hookups: CampgroundHookupFilters,
): CampgroundHookupFilters {
  if (!hookups.fullHookup) return hookups;
  return {
    ...hookups,
    amps: hookups.amps.filter((amp) => amp !== ELECTRICITY_AMP_NONE),
  };
}
