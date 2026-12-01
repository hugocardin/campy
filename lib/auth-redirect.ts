import { routes } from "@/lib/routes";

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
