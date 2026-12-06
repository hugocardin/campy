import "server-only";

import { getUserRoleName } from "@/data/users/get-user-role";
import { isSupportAdminRole } from "@/lib/support-admin-role";
import {
  ActionResult,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";

export type SupportAdminContext = {
  userId: string;
  roleName: string;
};

/**
 * Ensures the current session belongs to admin or platform_admin
 * (L2.4 flagged-reviews queue / global support).
 */
export async function requireSupportAdmin(): Promise<
  ActionResult<SupportAdminContext>
> {
  const supabase = await createClient();

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return resultError(DbErrorCode.DB_SESSION_EXPIRED);
  }

  const roleResult = await getUserRoleName(user.id);

  if (!roleResult.success || !isSupportAdminRole(roleResult.data)) {
    return resultError(DbErrorCode.DB_PERMISSION_DENIED);
  }

  return resultSuccess({
    userId: user.id,
    roleName: roleResult.data,
  });
}
