"use server";

import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import {
  isLastLivePlatformAdminDemotion,
  isUserRoleCode,
  roleCodeFromJoin,
} from "@/lib/user-roles";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { mapSetUserRoleError } from "@/lib/set-user-role-error";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import {
  handleUnexpectedError,
  mapPostgrestError,
} from "@/lib/supabase/db-utils";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { createClient } from "@/lib/supabase/server";

function revalidateUserRolePages() {
  revalidateLocalizedPath(routes.platformAdmin.root(), "layout");
  revalidateLocalizedPath(routes.platformAdmin.users());
}

/**
 * Assign a Campy role through `set_user_role`. The RPC requires
 * `is_platform_admin()` on the caller's JWT; this action also gates the
 * session, refuses deleted profiles, and refuses demoting the last live
 * platform admin. Users cannot self-promote: a non-platform-admin never
 * reaches the RPC.
 */
export async function setUserRoleAction(
  input: unknown,
): Promise<ActionResult> {
  // Server actions are public POSTs — validate runtime shape before methods.
  if (!input || typeof input !== "object") {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "userId",
    });
  }

  const userId = "userId" in input ? input.userId : undefined;
  const roleCode = "roleCode" in input ? input.roleCode : undefined;

  if (typeof userId !== "string" || !isUuid(userId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "userId",
    });
  }
  if (!isUserRoleCode(roleCode)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "roleCode",
    });
  }

  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    const admin = getSupabaseAdmin();
    const target = await admin
      .from("profiles")
      .select("id, deleted_at, user_roles(code)")
      .eq("id", userId)
      .maybeSingle();

    if (target.error) {
      return handleUnexpectedError(target.error);
    }
    if (!target.data) {
      return resultError(DbErrorCode.DB_NOT_FOUND);
    }
    if (target.data.deleted_at) {
      return resultError(DbErrorCode.DB_ACCOUNT_DELETED);
    }

    const currentRole = roleCodeFromJoin(target.data.user_roles);
    if (
      currentRole === USER_ROLE_PLATEFORMADMIN &&
      roleCode !== USER_ROLE_PLATEFORMADMIN
    ) {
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

      if (
        isLastLivePlatformAdminDemotion(
          USER_ROLE_PLATEFORMADMIN,
          roleCode,
          liveAdmins.count ?? 0,
        )
      ) {
        return resultError(DbErrorCode.DB_LAST_PLATFORM_ADMIN);
      }
    }

    const supabase = await createClient();
    const { error } = await supabase.rpc("set_user_role", {
      p_user_id: userId,
      p_role_code: roleCode,
    });

    if (error) {
      return mapSetUserRoleError(error);
    }

    revalidateUserRolePages();
    return resultSuccess();
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
