/**
 * Park-ops booking site-move helpers (#222). Parsing and eligibility only.
 */

import { isLivePendingHold } from "@/lib/bookings/my-bookings-list";
import { isUuid } from "@/lib/is-uuid";
import type { ParkOpsBookingListItem } from "@/lib/park-ops-bookings";

export const BOOKING_SITE_MOVE_REASON_MAX = 500;

export const BOOKING_SITE_MOVE_WARNING_CODES = [
  "rig_length",
  "amps",
  "site_type",
  "party_size",
] as const;
export type BookingSiteMoveWarningCode =
  (typeof BOOKING_SITE_MOVE_WARNING_CODES)[number];

export type BookingSiteMoveWarning =
  | {
      code: "rig_length";
      currentMax: number;
      targetMax: number;
    }
  | {
      code: "amps";
      missing: number[];
    }
  | {
      code: "site_type";
      fromCode: string | null;
      toCode: string | null;
    }
  | {
      code: "party_size";
      party: number;
      maxGuests: number;
    }
  | {
      code: "unknown";
    };

export type BookingSiteMoveCandidate = {
  siteId: string;
  siteName: string;
  siteTypeCode: string | null;
  maxRigLength: number | null;
  electricityAmps: number[];
  maxGuests: number;
  quotedPrice: number;
  warnings: BookingSiteMoveWarning[];
};

export type BookingSiteMoveHistoryItem = {
  id: string;
  bookingId: string;
  fromSiteId: string | null;
  fromSiteName: string | null;
  toSiteId: string | null;
  toSiteName: string | null;
  actorId: string;
  priceKept: boolean;
  oldTotal: number;
  newTotal: number;
  reason: string | null;
  createdAt: string;
};

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asNullableName(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function parseAmpList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const amps: number[] = [];
  for (const item of value) {
    const n = asFiniteNumber(item);
    if (n == null) return [];
    amps.push(n);
  }
  return amps;
}

export function parseBookingSiteMoveWarning(
  raw: unknown,
): BookingSiteMoveWarning | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const row = raw as Record<string, unknown>;
  if (row.code === "rig_length") {
    const currentMax = asFiniteNumber(row.current_max);
    const targetMax = asFiniteNumber(row.target_max);
    if (currentMax == null || targetMax == null) return undefined;
    return { code: "rig_length", currentMax, targetMax };
  }
  if (row.code === "amps") {
    return { code: "amps", missing: parseAmpList(row.missing) };
  }
  if (row.code === "site_type") {
    return {
      code: "site_type",
      fromCode: asNullableName(row.from_code),
      toCode: asNullableName(row.to_code),
    };
  }
  if (row.code === "party_size") {
    const party = asFiniteNumber(row.party);
    const maxGuests = asFiniteNumber(row.max_guests);
    if (party == null || maxGuests == null) return undefined;
    return { code: "party_size", party, maxGuests };
  }
  return undefined;
}

export function parseBookingSiteMoveCandidate(
  raw: unknown,
): BookingSiteMoveCandidate | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const row = raw as Record<string, unknown>;
  const siteId =
    typeof row.site_id === "string" && isUuid(row.site_id) ? row.site_id : null;
  const siteName = asNullableName(row.site_name);
  const quotedPrice = asFiniteNumber(row.quoted_price);
  const maxGuests = asFiniteNumber(row.max_guests);
  if (siteId == null || siteName == null || quotedPrice == null || maxGuests == null) {
    return undefined;
  }
  const warningsRaw = Array.isArray(row.warnings) ? row.warnings : [];
  const warnings: BookingSiteMoveWarning[] = [];
  for (const item of warningsRaw) {
    const warning = parseBookingSiteMoveWarning(item);
    // Keep the site listed. An unrecognized warning still requires override.
    warnings.push(warning ?? { code: "unknown" });
  }
  return {
    siteId,
    siteName,
    siteTypeCode: asNullableName(row.site_type_code),
    maxRigLength: asFiniteNumber(row.max_rig_length),
    electricityAmps: parseAmpList(row.electricity_amps),
    maxGuests,
    quotedPrice,
    warnings,
  };
}

export function parseBookingSiteMoveHistoryItem(
  raw: unknown,
): BookingSiteMoveHistoryItem | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const row = raw as Record<string, unknown>;
  const id = typeof row.id === "string" && isUuid(row.id) ? row.id : null;
  const bookingId =
    typeof row.booking_id === "string" && isUuid(row.booking_id)
      ? row.booking_id
      : null;
  const fromSiteId =
    row.from_site_id == null
      ? null
      : typeof row.from_site_id === "string" && isUuid(row.from_site_id)
        ? row.from_site_id
        : undefined;
  const toSiteId =
    row.to_site_id == null
      ? null
      : typeof row.to_site_id === "string" && isUuid(row.to_site_id)
        ? row.to_site_id
        : undefined;
  const actorId =
    typeof row.actor_id === "string" && isUuid(row.actor_id) ? row.actor_id : null;
  const oldTotal = asFiniteNumber(row.old_total);
  const newTotal = asFiniteNumber(row.new_total);
  const createdAt =
    typeof row.created_at === "string" && row.created_at.trim() !== ""
      ? row.created_at
      : null;
  if (
    id == null ||
    bookingId == null ||
    fromSiteId === undefined ||
    toSiteId === undefined ||
    actorId == null ||
    oldTotal == null ||
    newTotal == null ||
    createdAt == null ||
    typeof row.price_kept !== "boolean"
  ) {
    return undefined;
  }
  const reason =
    typeof row.reason === "string" && row.reason.trim() !== ""
      ? row.reason.trim()
      : null;
  return {
    id,
    bookingId,
    fromSiteId,
    fromSiteName: asNullableName(row.from_site_name),
    toSiteId,
    toSiteName: asNullableName(row.to_site_name),
    actorId,
    priceKept: row.price_kept,
    oldTotal,
    newTotal,
    reason,
    createdAt,
  };
}

export function isMissingBookingMoveRpc(error: {
  code?: string;
  message?: string;
}): boolean {
  if (error.code === "42501") return false;
  if (error.code === "PGRST202" || error.code === "42883") return true;
  const message = error.message ?? "";
  return (
    message.includes("does not exist") ||
    message.includes("Could not find the function")
  );
}

/** Live hold or confirmed stay whose checkout day has not arrived in park time. */
export function isParkOpsBookingMovable(
  booking: Pick<
    ParkOpsBookingListItem,
    "status" | "holdExpiresAt" | "checkOut"
  > & { stayType?: ParkOpsBookingListItem["stayType"] },
  nowMs: number,
  today: string,
): boolean {
  if (booking.stayType === "seasonal") return false;
  if (booking.checkOut <= today) return false;
  if (booking.status === "confirmed") return true;
  return isLivePendingHold(booking, nowMs);
}

export function normalizeBookingMoveReason(
  value: unknown,
): { ok: true; reason: string | null } | { ok: false } {
  if (value == null) return { ok: true, reason: null };
  if (typeof value !== "string") return { ok: false };
  const reason = value.trim();
  if (reason === "") return { ok: true, reason: null };
  if (reason.length > BOOKING_SITE_MOVE_REASON_MAX) return { ok: false };
  return { ok: true, reason };
}
