import {
  USER_ROLE_ADMIN,
  USER_ROLE_OWNER,
  USER_ROLE_PLATEFORMADMIN,
} from "@/lib/constants";
import { isSupportAdminRole } from "@/lib/support-admin-role";

/**
 * Roles that share park campground/site/availability tools (Phase E).
 * Scope differs: owner = owned parks; admin/platform_admin = any park.
 */
export function isParkOpsRole(roleName: string | null | undefined): boolean {
  return (
    roleName === USER_ROLE_OWNER ||
    roleName === USER_ROLE_ADMIN ||
    roleName === USER_ROLE_PLATEFORMADMIN
  );
}

/** True when role may open any park (support / platform), not owner-scoped. */
export function isParkOpsElevatedRole(
  roleName: string | null | undefined,
): boolean {
  return isSupportAdminRole(roleName);
}
