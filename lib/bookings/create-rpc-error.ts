import {
  CommonErrorCode,
  DbErrorCode,
  type ActionResult,
  resultError,
} from "@/lib/errors";
import { mapPostgrestError } from "@/lib/supabase/db-utils";
import type { ParseCreateBookingStayReason } from "@/lib/bookings/create";
import type { PostgrestError } from "@supabase/supabase-js";

/** RPC 22023 DETAIL values we map to guest-facing field errors. */
export type CreateBookingDetailReason =
  | ParseCreateBookingStayReason
  | "guests_required"
  | "over_capacity"
  | "invalid_guests"
  | "invalid_party"
  | "invalid_pets"
  | "pets_not_allowed"
  | "over_pet_capacity"
  | "season_inactive"
  | "season_park_mismatch"
  | "site_not_seasonal"
  | "missing_rate"
  | "payment_mode_required";

const CREATE_DETAIL_REASONS = new Set<CreateBookingDetailReason>([
  "invalid_check_in",
  "invalid_last_night",
  "range",
  "too_long",
  "in_past",
  "below_min_stay",
  "guests_required",
  "over_capacity",
  "invalid_guests",
  "invalid_party",
  "invalid_pets",
  "pets_not_allowed",
  "over_pet_capacity",
  "season_inactive",
  "season_park_mismatch",
  "site_not_seasonal",
  "missing_rate",
  "payment_mode_required",
]);

function detailReason(
  error: PostgrestError,
): CreateBookingDetailReason | undefined {
  const detail = typeof error.details === "string" ? error.details.trim() : "";
  if (CREATE_DETAIL_REASONS.has(detail as CreateBookingDetailReason)) {
    return detail as CreateBookingDetailReason;
  }
  // DB alias for bad date pair — guest-facing stay error.
  if (detail === "invalid_dates") {
    return "range";
  }
  return undefined;
}

/** Parse create_booking over_capacity HINT (live sites.max_guests as text). */
export function parseOverCapacityMaxHint(
  hint: string | null | undefined,
): number | undefined {
  if (hint == null) return undefined;
  const trimmed = hint.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * Map create_booking PostgREST errors to ActionResult.
 * Exported for unit tests (A25 over_capacity / invalid_guests).
 */
export function mapCreateBookingRpcError(
  error: PostgrestError,
): ActionResult<never> {
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "22023") {
    const reason = detailReason(error);
    if (
      reason === "guests_required" ||
      reason === "over_capacity" ||
      reason === "invalid_guests" ||
      reason === "invalid_party"
    ) {
      const max =
        reason === "over_capacity"
          ? parseOverCapacityMaxHint(error.hint)
          : undefined;
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "guests",
        reason,
        ...(max != null ? { max } : {}),
      });
    }
    if (
      reason === "invalid_pets" ||
      reason === "pets_not_allowed" ||
      reason === "over_pet_capacity"
    ) {
      const max =
        reason === "over_pet_capacity"
          ? parseOverCapacityMaxHint(error.hint)
          : undefined;
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "pets",
        reason,
        ...(max != null ? { max } : {}),
      });
    }
    if (reason) {
      return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
        field: "stay",
        reason,
      });
    }
    return mapPostgrestError(error);
  }
  if (error.code === "U0007") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_SAME_DAY_TURNOVER,
    });
  }
  return mapPostgrestError(error);
}
