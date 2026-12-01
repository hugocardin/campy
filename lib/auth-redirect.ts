import { SITE_URL } from "@/lib/constants";
import { routes } from "@/lib/routes";
import { toSafeInternalHref } from "@/lib/safe-internal-href";

/**
 * Post-auth return target for middleware / Sign In: pathname + search
 * (not pathname only). `search` should be `URL.search` (`""` or `"?…"`).
 */
export function authRedirectTarget(pathname: string, search: string): string {
  if (!search) return pathname;
  return search.startsWith("?")
    ? `${pathname}${search}`
    : `${pathname}?${search}`;
}

/**
 * Header Sign In href: return to the current path + search after auth.
 * When already on `/auth`, keep the current search (pending `redirect`, reason).
 */
export function buildSignInHref(pathname: string, search: string): string {
  const normalizedSearch = !search
    ? ""
    : search.startsWith("?")
      ? search
      : `?${search}`;

  if (
    pathname === routes.auth() ||
    pathname.startsWith(`${routes.auth()}/`)
  ) {
    return authRedirectTarget(routes.auth(), normalizedSearch);
  }

  return routes.auth({
    redirect: authRedirectTarget(pathname, normalizedSearch),
  });
}

/**
 * Absolute URL for `signUp` `options.emailRedirectTo` (D6.1).
 *
 * Points at the non-localized auth callback with a sanitized `redirect` so
 * email confirmation returns guests to their book/search criteria.
 *
 * Must be allow-listed under Supabase Dashboard → Authentication → URL
 * Configuration → Redirect URLs (e.g. `https://your.domain/auth/callback**`
 * or a `**` site wildcard). Site URL alone is not enough when confirmation
 * is on — without this, the link falls back to Site URL and drops criteria.
 */
export function buildSignUpEmailRedirectTo(
  redirectTo: string,
  siteUrl: string = SITE_URL,
): string {
  const safe = toSafeInternalHref(redirectTo);
  let base = siteUrl.trim();
  if (!base) base = SITE_URL;
  base = base.replace(/\/+$/, "");
  const url = new URL(`${base}${routes.authCallback()}`);
  url.searchParams.set("redirect", safe);
  return url.toString();
}
