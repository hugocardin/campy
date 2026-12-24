import { parseBookingStatusName, type BookingStatusName } from "@/lib/booking-status";
import { isUuid } from "@/lib/is-uuid";

/** Simulate / cancel outcome values (create_booking omits outcome). */
export type BookingRpcOutcome =
  | "confirmed"
  | "payment_failed"
  | "hold_expired"
  | "cancelled_by_guest";

/** Row shape returned by create_booking / simulate_booking_payment / cancel. */
export type BookingRpcRow = {
  id: string;
  user_id: string;
  site_id: string;
  check_in: string;
  check_out: string;
  nights: number;
  total_price: number;
  status_id: number;
  status_name: BookingStatusName;
  hold_expires_at: string | null;
  pending_since: string | null;
  /** Party size persisted at create when set (A23/#97). */
  guest_count?: number | null;
  /** Adults snapshotted at create (#162). */
  adult_count?: number | null;
  /** Child ages snapshotted at create (#162). */
  child_ages?: number[] | null;
  /** Park age bands frozen at create (#162). */
  age_bands_snapshot?: unknown;
  /** Pets persisted at create (#165). */
  pet_count?: number | null;
  /** Pet fee amount, mode, and total frozen at create (#165). */
  pet_fee_snapshot?: unknown;
  /** nightly | seasonal (#193). */
  stay_type?: "nightly" | "seasonal" | null;
  /** Season for a seasonal hold. */
  season_id?: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Present on simulate / cancel RPCs; absent on create_booking. */
  outcome?: BookingRpcOutcome;
};

const BOOKING_RPC_OUTCOMES = new Set<BookingRpcOutcome>([
  "confirmed",
  "payment_failed",
  "hold_expired",
  "cancelled_by_guest",
]);

function parseOutcome(value: unknown): BookingRpcOutcome | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string") return undefined;
  return BOOKING_RPC_OUTCOMES.has(value as BookingRpcOutcome)
    ? (value as BookingRpcOutcome)
    : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function asIsoDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // PostgREST may return date-only or timestamptz — take YYYY-MM-DD prefix.
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  return day;
}

function asIsoTimestamp(value: unknown): string | null | undefined {
  if (value == null) return null;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return value;
}

/**
 * Normalize a PostgREST RPC row (single object or 1-element array).
 * Returns undefined when the payload is missing required fields.
 */
export function parseBookingRpcRow(raw: unknown): BookingRpcRow | undefined {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (typeof row !== "object" || row === null) return undefined;

  const r = row as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id : null;
  const userId = typeof r.user_id === "string" ? r.user_id : null;
  const siteId = typeof r.site_id === "string" ? r.site_id : null;
  if (
    id == null ||
    userId == null ||
    siteId == null ||
    !isUuid(id) ||
    !isUuid(userId) ||
    !isUuid(siteId)
  ) {
    return undefined;
  }

  const checkIn = asIsoDate(r.check_in);
  const checkOut = asIsoDate(r.check_out);
  const nights = asNumber(r.nights);
  const totalPrice = asNumber(r.total_price);
  const statusId = asNumber(r.status_id);
  const statusName = parseBookingStatusName(r.status_name);
  const holdExpiresAt = asIsoTimestamp(r.hold_expires_at);
  const pendingSince = asIsoTimestamp(r.pending_since);
  const createdAt = asIsoTimestamp(r.created_at);
  const updatedAt = asIsoTimestamp(r.updated_at);
  const outcome = parseOutcome(r.outcome);
  // Optional: absent on older RPC payloads; null when not charged per-person.
  const guestCountRaw = r.guest_count;
  let guestCount: number | null | undefined;
  if (guestCountRaw === undefined) {
    guestCount = undefined;
  } else if (guestCountRaw == null) {
    guestCount = null;
  } else {
    guestCount = asNumber(guestCountRaw);
    if (guestCount == null) return undefined;
  }

  if (
    checkIn == null ||
    checkOut == null ||
    nights == null ||
    totalPrice == null ||
    statusId == null ||
    statusName == null ||
    holdExpiresAt === undefined ||
    pendingSince === undefined ||
    createdAt === undefined ||
    updatedAt === undefined
  ) {
    return undefined;
  }

  // Unknown non-null outcome string → reject (do not silently drop).
  if (r.outcome != null && outcome == null) {
    return undefined;
  }

  return {
    id,
    user_id: userId,
    site_id: siteId,
    check_in: checkIn,
    check_out: checkOut,
    nights,
    total_price: totalPrice,
    status_id: statusId,
    status_name: statusName,
    hold_expires_at: holdExpiresAt,
    pending_since: pendingSince,
    created_at: createdAt,
    updated_at: updatedAt,
    ...(guestCount !== undefined ? { guest_count: guestCount } : {}),
    ...(r.adult_count !== undefined
      ? { adult_count: r.adult_count == null ? null : asNumber(r.adult_count) ?? null }
      : {}),
    ...(Array.isArray(r.child_ages)
      ? {
          child_ages: r.child_ages
            .map((age) => asNumber(age))
            .filter((age): age is number => age != null),
        }
      : r.child_ages === null
        ? { child_ages: null }
        : {}),
    ...(r.age_bands_snapshot !== undefined
      ? { age_bands_snapshot: r.age_bands_snapshot }
      : {}),
    ...(r.pet_count !== undefined
      ? {
          pet_count:
            r.pet_count == null ? null : (asNumber(r.pet_count) ?? null),
        }
      : {}),
    ...(r.pet_fee_snapshot !== undefined
      ? { pet_fee_snapshot: r.pet_fee_snapshot }
      : {}),
    ...(r.stay_type === "nightly" || r.stay_type === "seasonal"
      ? { stay_type: r.stay_type }
      : {}),
    ...(typeof r.season_id === "string" || r.season_id === null
      ? { season_id: r.season_id }
      : {}),
    ...(outcome != null ? { outcome } : {}),
  };
}
