import { configuredSiteOrigin, resolvePublicOrigin } from "@/lib/public-origin";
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

export type BuildSignUpEmailRedirectToInput = {
  /** Already sanitized via `toSafeInternalHref` at the authAction trust boundary. */
  safeRedirect: string;
  /** Active next-intl locale (`en` / `fr`) so the callback can restore it. */
  locale: string;
  /** Optional origin overrides for tests (then `NEXT_PUBLIC_SITE_URL`). */
  siteUrlCandidates?: Array<string | null | undefined>;
  /**
   * When `oauth`, the callback uses OAuth failure copy instead of email-confirm
   * copy. When `recovery`, a successful session lands on the new-password page.
   * Omitted for email confirmation links.
   */
  flow?: "oauth" | "recovery";
};

/**
 * Absolute URL for `/auth/callback` with sanitized `redirect` + `locale`.
 *
 * Used by sign-up `emailRedirectTo` (D6.1), OAuth `redirectTo` (B7), and
 * password-reset `redirectTo`.
 *
 * Returns `null` when no usable origin can be resolved (malformed env) so
 * callers can omit the URL instead of throwing during sign-up / OAuth start.
 *
 * Origin is `NEXT_PUBLIC_SITE_URL` only (optional `siteUrlCandidates` for
 * tests). No localhost constant fallback and no request `Origin`/`Host` —
 * those are not trusted for confirmation emails or OAuth return URLs.
 *
 * Must be allow-listed under Supabase Dashboard → Authentication → URL
 * Configuration → Redirect URLs (e.g. `https://your.domain/auth/callback**`).
 * Site URL alone is not enough when confirmation is on.
 */
export function buildAuthCallbackRedirectTo(
  input: BuildSignUpEmailRedirectToInput,
): string | null {
  const origin = resolvePublicOrigin([
    ...(input.siteUrlCandidates ?? []),
    configuredSiteOrigin(),
  ]);
  if (!origin) return null;

  const safe = toSafeInternalHref(input.safeRedirect);
  try {
    const url = new URL(`${origin}${routes.authCallback()}`);
    url.searchParams.set("redirect", safe);
    url.searchParams.set("locale", input.locale);
    if (input.flow === "oauth" || input.flow === "recovery") {
      url.searchParams.set("flow", input.flow);
    }
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Absolute URL for `signUp` `options.emailRedirectTo` (D6.1).
 *
 * Points at the non-localized auth callback with sanitized `redirect` + `locale`
 * so email confirmation can return guests to their book/search criteria.
 */
export function buildSignUpEmailRedirectTo(
  input: BuildSignUpEmailRedirectToInput,
): string | null {
  return buildAuthCallbackRedirectTo(input);
}
