import { DbErrorCode, type ActionResult } from "@/lib/errors";
import { mapPostgrestError } from "@/lib/supabase/db-utils";
import type { PostgrestError } from "@supabase/supabase-js";

const MOVE_DETAIL_CODES: Record<string, (typeof DbErrorCode)[keyof typeof DbErrorCode]> =
  {
    unavailable: DbErrorCode.DB_DATES_UNAVAILABLE,
    same_day_turnover: DbErrorCode.DB_SAME_DAY_TURNOVER,
    not_movable: DbErrorCode.DB_CHECK_VIOLATION,
    stay_ended: DbErrorCode.DB_CHECK_VIOLATION,
    below_min_stay: DbErrorCode.DB_CHECK_VIOLATION,
    pets_not_allowed: DbErrorCode.DB_CHECK_VIOLATION,
    over_pet_capacity: DbErrorCode.DB_CHECK_VIOLATION,
    inactive_park: DbErrorCode.DB_CHECK_VIOLATION,
    missing_price: DbErrorCode.DB_CHECK_VIOLATION,
    other_campground: DbErrorCode.DB_CHECK_VIOLATION,
    same_site: DbErrorCode.DB_CHECK_VIOLATION,
    invalid_site: DbErrorCode.DB_CHECK_VIOLATION,
    reason_too_long: DbErrorCode.DB_CHECK_VIOLATION,
    site_changed: DbErrorCode.DB_DATES_UNAVAILABLE,
    site_not_found: DbErrorCode.DB_NOT_FOUND,
  };

export function mapMoveBookingRpcError(
  error: PostgrestError,
): ActionResult<never> {
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (error.code === "42501") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_PERMISSION_DENIED,
    });
  }
  if (error.code === "U0004" || error.code === "23P01") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_DATES_UNAVAILABLE,
    });
  }
  if (error.code === "U0007") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_SAME_DAY_TURNOVER,
    });
  }
  const detail = typeof error.details === "string" ? error.details.trim() : "";
  const mapped = MOVE_DETAIL_CODES[detail];
  if (mapped) {
    return mapPostgrestError(error, { reason: detail }, { errorCode: mapped });
  }
  return mapPostgrestError(error);
}
