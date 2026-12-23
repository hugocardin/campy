import type { PostgrestError } from "@supabase/supabase-js";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
} from "@/lib/errors";
import { mapPostgrestError } from "@/lib/supabase/db-utils";

const LAST_PLATFORM_ADMIN_MARKER = "cannot demote the last platform_admin";

/**
 * Map `set_user_role` PostgREST errors to existing action codes.
 * Last-admin demotion is P0001 from `restrict_profile_role_id_change`.
 */
export function mapSetUserRoleError(
  error: PostgrestError,
): ActionResult<never> {
  if (error.code === "22023") {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "roleCode",
    });
  }
  if (error.code === "P0002") {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_NOT_FOUND,
    });
  }
  if (
    error.code === "P0001" &&
    typeof error.message === "string" &&
    error.message.includes(LAST_PLATFORM_ADMIN_MARKER)
  ) {
    return mapPostgrestError(error, undefined, {
      errorCode: DbErrorCode.DB_LAST_PLATFORM_ADMIN,
    });
  }
  return mapPostgrestError(error);
}
