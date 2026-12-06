import {
  USER_ROLE_ADMIN,
  USER_ROLE_PLATEFORMADMIN,
} from "@/lib/constants";

/** True when role may use the flagged-reviews queue / support tools (L2.4). */
export function isSupportAdminRole(
  roleName: string | null | undefined,
): boolean {
  return (
    roleName === USER_ROLE_ADMIN || roleName === USER_ROLE_PLATEFORMADMIN
  );
}
