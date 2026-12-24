/**
 * Guest stay type: nightly calendar stays vs seasonal stays (#193 slice 2).
 * URL key is `stayType` so it does not collide with camping/lodging `stay`.
 */
export const STAY_TYPES = ["nightly", "seasonal"] as const;

export type StayType = (typeof STAY_TYPES)[number];

export const SEARCH_QUERY_STAY_TYPE = "stayType";

const STAY_TYPE_SET = new Set<string>(STAY_TYPES);

export function parseStayType(
  value: string | undefined | null,
): StayType | undefined {
  if (value == null || value.trim() === "") return undefined;
  const key = value.trim().toLowerCase();
  return STAY_TYPE_SET.has(key) ? (key as StayType) : undefined;
}

export function isSeasonalStayType(
  value: StayType | undefined | null,
): boolean {
  return value === "seasonal";
}

export function formatStayTypeParam(
  value: StayType | undefined | null,
): string | undefined {
  return value === "seasonal" ? "seasonal" : undefined;
}
