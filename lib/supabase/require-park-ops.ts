import "server-only";

import { getUserRoleName } from "@/data/users/get-user-role";
import {
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
} from "@/lib/constants";
import {
  ActionResult,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { isUuid } from "@/lib/is-uuid";
import {
  isParkOpsElevatedRole,
  isParkOpsRole,
} from "@/lib/park-ops-role";
import {
  handleDbSingle,
  handleUnexpectedError,
} from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { cache } from "react";

export type ParkOpsContext = {
  userId: string;
  roleName: string;
  /** True for admin | platform_admin (any park). */
  elevated: boolean;
  /**
   * True only for platform_admin — create/delete campground, commission,
   * activate/inactivate, owner reassignment (Hugo E1).
   */
  isPlatformAdmin: boolean;
};

/**
 * Session is a park-ops role (list entry). Does not check a specific park.
 * Cached per request so layout + page share one getUser/role lookup.
 */
export const requireParkOpsSession = cache(
  async (): Promise<ActionResult<ParkOpsContext>> => {
    try {
      const supabase = await createClient();

      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();

      if (error || !user) {
        return resultError(DbErrorCode.DB_SESSION_EXPIRED);
      }

      const roleResult = await getUserRoleName(user.id);
      if (!roleResult.success || !isParkOpsRole(roleResult.data)) {
        return resultError(DbErrorCode.DB_PERMISSION_DENIED);
      }

      const roleName = roleResult.data;
      return resultSuccess({
        userId: user.id,
        roleName,
        elevated: isParkOpsElevatedRole(roleName),
        isPlatformAdmin: roleName === USER_ROLE_PLATEFORMADMIN,
      });
    } catch (err) {
      return handleUnexpectedError(err);
    }
  },
);

/**
 * Ensures the session may manage a campground (Phase E park ops).
 * Owner: only when `campgrounds.owner_id` matches. Admin/platform_admin: any.
 */
export async function requireParkOps(options: {
  campgroundId: string;
}): Promise<ActionResult<ParkOpsContext>> {
  try {
    if (!isUuid(options.campgroundId)) {
      return resultError(DbErrorCode.DB_PERMISSION_DENIED);
    }

    const session = await requireParkOpsSession();
    if (!session.success) {
      return session;
    }

    const { userId, roleName, elevated, isPlatformAdmin } = session.data;

    if (!elevated) {
      if (roleName !== USER_ROLE_OWNER) {
        return resultError(DbErrorCode.DB_PERMISSION_DENIED);
      }

      const supabase = await createClient();
      // RLS allows live owner to SELECT own rows (incl. inactive).
      const owned = await handleDbSingle(
        supabase
          .from("campgrounds")
          .select("id")
          .eq("id", options.campgroundId)
          .eq("owner_id", userId)
          .single(),
      );
      if (!owned.success) {
        return resultError(DbErrorCode.DB_PERMISSION_DENIED);
      }
    }

    return resultSuccess({
      userId,
      roleName,
      elevated,
      isPlatformAdmin,
    });
  } catch (err) {
    return handleUnexpectedError(err);
  }
}
