import "server-only";

import {
  mapUserWithRoleRow,
  type UserWithRole,
  type UserWithRoleRow,
} from "@/lib/user-roles";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import {
  handleDbResponse,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";

/**
 * Live profiles with current role. Own-row RLS cannot list other users, so
 * this uses the service-role client after a platform_admin session check
 * (same pattern as the campground owner picker).
 */
export async function getUsersWithRoles(): Promise<
  ActionResult<UserWithRole[]>
> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    const result = await handleDbResponse(
      getSupabaseAdmin()
        .from("profiles")
        .select("id, full_name, email, deleted_at, user_roles!inner(code)")
        .is("deleted_at", null)
        .order("email", { ascending: true }),
    );

    if (!result.success) {
      return result;
    }

    const users = (result.data as UserWithRoleRow[])
      .map(mapUserWithRoleRow)
      .filter((row): row is UserWithRole => row !== null);

    return resultSuccess(users);
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
