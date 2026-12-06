import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import { routes } from "@/lib/routes";
import { isSupportAdminRole } from "@/lib/support-admin-role";

/**
 * Whether `roleName` may open this locale-stripped path under `/platformAdmin`.
 * Catalog CRUD stays platform_admin-only; flagged-reviews queue allows
 * support admin (`admin` | `platform_admin`) — L2.4.
 */
export function canAccessPlatformAdminPath(
  pathnameWithoutLocale: string,
  roleName: string | null | undefined,
): boolean {
  if (!roleName) {
    return false;
  }

  const root = routes.platformAdmin.root();
  if (
    pathnameWithoutLocale !== root &&
    !pathnameWithoutLocale.startsWith(`${root}/`)
  ) {
    return false;
  }

  const flagged = routes.platformAdmin.flaggedReviews();
  if (
    pathnameWithoutLocale === flagged ||
    pathnameWithoutLocale.startsWith(`${flagged}/`)
  ) {
    return isSupportAdminRole(roleName);
  }

  return roleName === USER_ROLE_PLATEFORMADMIN;
}
