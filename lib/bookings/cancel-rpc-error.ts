import { DbErrorCode, type ActionResult } from "@/lib/errors";
import { mapPostgrestError } from "@/lib/supabase/db-utils";
import type { PostgrestError } from "@supabase/supabase-js";

const CANCEL_DETAIL_CODES: Record<
  string,
  (typeof DbErrorCode)[keyof typeof DbErrorCode]
> = {
  not_cancellable: DbErrorCode.DB_CHECK_VIOLATION,
  check_in_passed: DbErrorCode.DB_CHECK_VIOLATION,
  reason_required: DbErrorCode.DB_CHECK_VIOLATION,
  reason_too_long: DbErrorCode.DB_CHECK_VIOLATION,
  invalid_args: DbErrorCode.DB_CHECK_VIOLATION,
};

export function mapCancelBookingRpcError(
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
  const detail = typeof error.details === "string" ? error.details.trim() : "";
  const mapped = CANCEL_DETAIL_CODES[detail];
  if (mapped) {
    return mapPostgrestError(error, { reason: detail }, { errorCode: mapped });
  }
  return mapPostgrestError(error);
}
