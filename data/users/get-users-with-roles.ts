import "server-only";

import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import {
  mapUserWithRoleRow,
  type UserWithRole,
  type UserWithRoleRow,
} from "@/lib/user-roles";
import { ActionResult, resultSuccess } from "@/lib/errors";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";

/** PostgREST default max rows. Page until a short page so the list is not truncated. */
const USERS_PAGE_SIZE = 1000;
/** Safety cap so a runaway loop cannot page forever. */
const USERS_MAX_PAGES = 50;

export type UsersWithRolesList = {
  users: UserWithRole[];
  /** Exact live-profile count from PostgREST, not the fetched page length. */
  totalCount: number;
  /** Exact live platform_admin count, independent of list paging. */
  livePlatformAdminCount: number;
  /** True when fetched live rows are fewer than the exact count. */
  truncated: boolean;
};

/**
 * Live profiles with current role. Own-row RLS cannot list other users, so
 * this uses the service-role client after a platform_admin session check
 * (same pattern as the campground owner picker). Pages past PostgREST's
 * 1,000-row cap and requests an exact count so later users are not omitted.
 */
export async function getUsersWithRoles(): Promise<
  ActionResult<UsersWithRolesList>
> {
  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    const admin = getSupabaseAdmin();
    const rows: UserWithRoleRow[] = [];
    let totalCount: number | null = null;

    for (let page = 0; page < USERS_MAX_PAGES; page += 1) {
      const from = page * USERS_PAGE_SIZE;
      const result = await admin
        .from("profiles")
        .select("id, full_name, email, deleted_at, user_roles!inner(code)", {
          count: page === 0 ? "exact" : undefined,
        })
        .is("deleted_at", null)
        .order("email", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + USERS_PAGE_SIZE - 1);

      if (result.error) {
        return mapPostgrestError(result.error);
      }

      if (page === 0) {
        totalCount = result.count ?? 0;
      }

      const pageRows = (result.data ?? []) as UserWithRoleRow[];
      rows.push(...pageRows);
      if (pageRows.length < USERS_PAGE_SIZE) {
        break;
      }
    }

    const users = rows
      .map(mapUserWithRoleRow)
      .filter((row): row is UserWithRole => row !== null);

    const liveAdmins = await admin
      .from("profiles")
      .select("id, user_roles!inner(code)", {
        count: "exact",
        head: true,
      })
      .eq("user_roles.code", USER_ROLE_PLATEFORMADMIN)
      .is("deleted_at", null);

    if (liveAdmins.error) {
      return mapPostgrestError(liveAdmins.error);
    }

    const exactTotal = totalCount ?? rows.length;
    const truncated = rows.length < exactTotal;

    return resultSuccess({
      users,
      totalCount: exactTotal,
      livePlatformAdminCount: liveAdmins.count ?? 0,
      truncated,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
