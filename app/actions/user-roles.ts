"use server";

import {
  ActionResult,
  CommonErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUserRoleCode } from "@/lib/user-roles";
import { isUuid } from "@/lib/is-uuid";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { mapSetUserRoleError } from "@/lib/set-user-role-error";
import { getSupabaseAdmin } from "@/lib/supabase/admin_server";
import { handleUnexpectedError } from "@/lib/supabase/db-utils";
import { requirePlatformAdmin } from "@/lib/supabase/require-platform-admin";
import { createClient } from "@/lib/supabase/server";

function revalidateUserRolePages() {
  revalidateLocalizedPath(routes.platformAdmin.root(), "layout");
  revalidateLocalizedPath(routes.platformAdmin.users());
}

/**
 * Assign a Campy role through `set_user_role`. The RPC requires
 * `is_platform_admin()` on the caller's JWT; this action also gates the
 * session and refuses deleted profiles. Users cannot self-promote: a
 * non-platform-admin never reaches the RPC.
 */
export async function setUserRoleAction(input: {
  userId: unknown;
  roleCode: unknown;
}): Promise<ActionResult> {
  if (typeof input.userId !== "string" || !isUuid(input.userId)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "userId",
    });
  }
  if (!isUserRoleCode(input.roleCode)) {
    return resultError(CommonErrorCode.COMMON_INVALID_FIELD, {
      field: "roleCode",
    });
  }

  const auth = await requirePlatformAdmin();
  if (!auth.success) {
    return auth;
  }

  try {
    const target = await getSupabaseAdmin()
      .from("profiles")
      .select("id, deleted_at")
      .eq("id", input.userId)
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

    const supabase = await createClient();
    const { error } = await supabase.rpc("set_user_role", {
      p_user_id: input.userId,
      p_role_code: input.roleCode,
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
