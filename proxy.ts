import { NextRequest, NextResponse } from "next/server";
import { handleI18nRouting } from "./i18n/middleware";
import { routing } from "./i18n/routing";
import { createServerClient } from "@supabase/ssr";
import { getUserRoleName } from "@/data/users/get-user-role";
import { authRedirectTarget } from "./lib/auth-redirect";
import { isUuid } from "./lib/is-uuid";
import { localizedPathname, stripLocalePrefix } from "./lib/locale-path";
import { canAccessPlatformAdminPath } from "./lib/platform-admin-access";
import { routes } from "./lib/routes";

/** Known static asset extensions — not a blanket "any path with a dot". */
const STATIC_ASSET_EXT =
  /\.(?:png|jpe?g|gif|svg|ico|webp|css|js|mjs|map|txt|xml|woff2?|ttf|eot)$/i;

/** Exact guest detail only — not `/campgrounds/<id>/book` etc. */
function isPublicCampgroundDetailPath(pathnameWithoutLocale: string): boolean {
  const prefix = `${routes.campgrounds()}/`;
  if (!pathnameWithoutLocale.startsWith(prefix)) return false;
  const rest = pathnameWithoutLocale.slice(prefix.length);
  return !rest.includes("/") && isUuid(rest);
}

function isProtectedAppPath(pathnameWithoutLocale: string): boolean {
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

function isPublicPath(pathnameWithoutLocale: string): boolean {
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

export default async function middleware(request: NextRequest) {
  const response = handleI18nRouting(request);

  if (response.status !== 200) {
    return response;
  }

  const pathname = request.nextUrl.pathname;
  const pathnameWithoutLocale = stripLocalePrefix(pathname);

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            request.cookies.set(name, value);
            response.cookies.set(name, value, options);
          });
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const isPublic =
    isPublicPath(pathnameWithoutLocale) ||
    pathname.startsWith("/_next") ||
    STATIC_ASSET_EXT.test(pathname);

  if (isPublic) {
    return response;
  }

  if (!user) {
    const locale =
      response.headers.get("x-next-intl-locale") || routing.defaultLocale;

    const loginUrl = new URL(
      localizedPathname(locale, routes.auth()),
      request.url,
    );
    // Pathname + search so book dates / search filters survive sign-in (D6).
    loginUrl.searchParams.set(
      "redirect",
      authRedirectTarget(pathname, request.nextUrl.search),
    );

    return NextResponse.redirect(loginUrl);
  }

  if (pathnameWithoutLocale.startsWith(routes.platformAdmin.root())) {
    const result = await getUserRoleName(user.id);
    const roleName = result.success ? result.data : null;
    if (!canAccessPlatformAdminPath(pathnameWithoutLocale, roleName)) {
      const locale =
        response.headers.get("x-next-intl-locale") || routing.defaultLocale;
      const redirectUrl = new URL(
        localizedPathname(locale, routes.home()),
        request.url,
      );
      return NextResponse.redirect(redirectUrl);
    }
  }

  return response;
}

export const config = {
  matcher: [
    // Skip `/api` and `/api/...` only (not `/apiary` etc.); cron/webhooks auth themselves.
    // Skip `/auth/callback` — non-localized PKCE/email-confirm route (D6.1).
    "/((?!api(?:/|$)|auth/callback(?:/|$)|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpe?g|gif|svg|ico|webp|css|js|mjs|map|txt|xml|woff2?|ttf|eot)$).*)",
  ],
};
