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

/** Draft legal pages guests and payment providers must open signed out (#197). */
export function isPublicLegalPath(pathnameWithoutLocale: string): boolean {
  return (
    pathnameWithoutLocale === routes.terms() ||
    pathnameWithoutLocale === routes.privacy() ||
    pathnameWithoutLocale === routes.cancellationPolicy()
  );
}

/**
 * Locale-stripped paths that skip the signed-in gate in `proxy.ts`.
 * Book, profile, and park-ops stay signed-in only.
 */
export function isPublicGuestPath(pathnameWithoutLocale: string): boolean {
  if (pathnameWithoutLocale === routes.home()) return true;

  if (
    pathnameWithoutLocale === routes.auth() ||
    pathnameWithoutLocale.startsWith(`${routes.auth()}/`)
  ) {
    return true;
  }

  if (isPublicLegalPath(pathnameWithoutLocale)) return true;

  return isPublicCampgroundDetailPath(pathnameWithoutLocale);
}
