/** Seasonal camping park-ops helpers (#193 slice 1). No I/O. */

import { isIsoDateString } from "@/lib/site-availability-blocks";

export const SITE_STAY_MODES = ["nightly", "seasonal", "both"] as const;
export type SiteStayMode = (typeof SITE_STAY_MODES)[number];

const STAY_MODE_SET = new Set<string>(SITE_STAY_MODES);

export function isSiteStayMode(value: string): value is SiteStayMode {
  return STAY_MODE_SET.has(value);
}

export function parseSiteStayMode(value: unknown): SiteStayMode | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return isSiteStayMode(trimmed) ? trimmed : undefined;
}

export const SEASON_RATE_MAX = 100000;

export function parseSeasonRateAmount(value: unknown): number | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0 || value > SEASON_RATE_MAX) {
      return undefined;
    }
    return Math.round(value * 100) / 100;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return undefined;
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount < 0 || amount > SEASON_RATE_MAX) {
    return undefined;
  }
  return amount;
}

export function parseSeasonName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (name.length < 1 || name.length > 80) return undefined;
  return name;
}

export type SeasonDateInput = {
  startDate: string;
  endDate: string;
  renewalDeadline: string | null;
};

export function parseSeasonDates(input: {
  startDate: unknown;
  endDate: unknown;
  renewalDeadline: unknown;
}): SeasonDateInput | undefined {
  if (
    typeof input.startDate !== "string" ||
    typeof input.endDate !== "string" ||
    !isIsoDateString(input.startDate) ||
    !isIsoDateString(input.endDate) ||
    input.endDate < input.startDate
  ) {
    return undefined;
  }
  let renewalDeadline: string | null = null;
  if (input.renewalDeadline != null && input.renewalDeadline !== "") {
    if (
      typeof input.renewalDeadline !== "string" ||
      !isIsoDateString(input.renewalDeadline)
    ) {
      return undefined;
    }
    renewalDeadline = input.renewalDeadline;
  }
  return {
    startDate: input.startDate,
    endDate: input.endDate,
    renewalDeadline,
  };
}

/** Inclusive season window stored as half-open booking dates. */
export function seasonBookingCheckOut(endDate: string): string {
  const [year, month, day] = endDate.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return next.toISOString().slice(0, 10);
}
