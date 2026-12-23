import { isUuid } from "@/lib/is-uuid";
import { routes } from "@/lib/routes";

/** Exact guest detail only — not `/campgrounds/<id>/book` etc. */
export function isPublicCampgroundDetailPath(
  pathnameWithoutLocale: string,
): boolean {
  const prefix = `${routes.campgrounds()}/`;
  if (!pathnameWithoutLocale.startsWith(prefix)) return false;
  const rest = pathnameWithoutLocale.slice(prefix.length);
  return !rest.includes("/") && isUuid(rest);
}

export function isProtectedAppPath(pathnameWithoutLocale: string): boolean {
  if (
    pathnameWithoutLocale === routes.profile() ||
    pathnameWithoutLocale.startsWith(`${routes.profile()}/`)
  ) {
    return true;
  }

  if (
    pathnameWithoutLocale === routes.platformAdmin.root() ||
    pathnameWithoutLocale.startsWith(`${routes.platformAdmin.root()}/`)
  ) {
    return true;
  }

  const campPrefix = `${routes.campgrounds()}/`;
  if (pathnameWithoutLocale.startsWith(campPrefix)) {
    const rest = pathnameWithoutLocale.slice(campPrefix.length);
    // Checkout and other nested site routes stay behind sign-in.
    if (rest.includes("/")) return true;
  }

  return false;
}

export function isPublicPath(pathnameWithoutLocale: string): boolean {
  if (pathnameWithoutLocale === routes.home()) return true;

  if (
    pathnameWithoutLocale === routes.auth() ||
    pathnameWithoutLocale.startsWith(`${routes.auth()}/`)
  ) {
    return true;
  }

  if (isPublicCampgroundDetailPath(pathnameWithoutLocale)) return true;

  // Unknown URLs should show the styled not-found page, not bounce to sign-in.
  return !isProtectedAppPath(pathnameWithoutLocale);
}
