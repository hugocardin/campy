import {
  isPublicCampgroundDetailPath,
  isPublicGuestPath,
} from "@/lib/guest-public-paths";
import { routes } from "@/lib/routes";

export { isPublicCampgroundDetailPath };

export function isProtectedAppPath(pathnameWithoutLocale: string): boolean {
  if (
    pathnameWithoutLocale === routes.profile() ||
    pathnameWithoutLocale.startsWith(`${routes.profile()}/`)
  ) {
    return true;
  }

  if (pathnameWithoutLocale === routes.assistant()) {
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
  if (isPublicGuestPath(pathnameWithoutLocale)) return true;

  // Unknown URLs should show the styled not-found page, not bounce to sign-in.
  return !isProtectedAppPath(pathnameWithoutLocale);
}
