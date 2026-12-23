import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import { isParkOpsRole } from "@/lib/park-ops-role";
import { routes } from "@/lib/routes";
import { isSupportAdminRole } from "@/lib/support-admin-role";

/**
 * Whether `roleName` may open this locale-stripped path under `/platformAdmin`.
 * - Lookups + root + users: platform_admin only
 * - flagged-reviews: admin | platform_admin (L2.4)
 * - campgrounds (except create): owner | admin | platform_admin (E1 park ops)
 * - campgrounds/create: platform_admin only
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

  const campgrounds = routes.platformAdmin.campgrounds();
  const campgroundCreate = routes.platformAdmin.campgroundCreate();
  if (
    pathnameWithoutLocale === campgroundCreate ||
    pathnameWithoutLocale.startsWith(`${campgroundCreate}/`)
  ) {
    return roleName === USER_ROLE_PLATEFORMADMIN;
  }
  if (
    pathnameWithoutLocale === campgrounds ||
    pathnameWithoutLocale.startsWith(`${campgrounds}/`)
  ) {
    return isParkOpsRole(roleName);
  }

  return roleName === USER_ROLE_PLATEFORMADMIN;
}
