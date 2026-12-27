import { NextRequest, NextResponse } from "next/server";
import { handleI18nRouting } from "./i18n/middleware";
import { routing } from "./i18n/routing";
import { createServerClient } from "@supabase/ssr";
import { getUserRoleName } from "@/data/users/get-user-role";
import { authRedirectTarget } from "./lib/auth-redirect";
import { localizedPathname, stripLocalePrefix } from "./lib/locale-path";
import { isPublicPath } from "./lib/auth-route-access";
import {
  DISPLAY_CURRENCY_COOKIE,
  DISPLAY_CURRENCY_COOKIE_OPTIONS,
  detectInitialDisplayCurrency,
  parseDisplayCurrencyCookie,
} from "./lib/currency-exchange";
import { isMissingProfilesColumn } from "./lib/notification-preferences";
import {
  LOCALE_MANUAL_SWITCH_COOKIE,
  NEXT_LOCALE_COOKIE,
  NEXT_LOCALE_COOKIE_OPTIONS,
  parsePreferredLocale,
  preferredLocaleRedirectEligible,
  preferredLocaleSignInRedirectPath,
} from "./lib/preferred-locale";
import { canAccessPlatformAdminPath } from "./lib/platform-admin-access";
import { routes } from "./lib/routes";

/** Known static asset extensions — not a blanket "any path with a dot". */
const STATIC_ASSET_EXT =
  /\.(?:png|jpe?g|gif|svg|ico|webp|css|js|mjs|map|txt|xml|woff2?|ttf|eot)$/i;

export default async function middleware(request: NextRequest) {
  const response = handleI18nRouting(request);

  if (response.status !== 200) {
    return response;
  }

  if (!parseDisplayCurrencyCookie(request.cookies.get(DISPLAY_CURRENCY_COOKIE)?.value)) {
    const detected = detectInitialDisplayCurrency({
      host:
        request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
        request.nextUrl.host,
      geoCountry: request.headers.get("x-vercel-ip-country"),
    });
    response.cookies.set(
      DISPLAY_CURRENCY_COOKIE,
      detected,
      DISPLAY_CURRENCY_COOKIE_OPTIONS,
    );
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

  if (user) {
    const preferredRedirect = await preferredLocaleRedirectResponse(
      request,
      response,
      supabase,
      user.id,
    );
    if (preferredRedirect) return preferredRedirect;
  }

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

function copyResponseCookies(from: NextResponse, to: NextResponse) {
  from.cookies.getAll().forEach((cookie) => {
    to.cookies.set(cookie);
  });
}

async function preferredLocaleRedirectResponse(
  request: NextRequest,
  response: NextResponse,
  supabase: ReturnType<typeof createServerClient>,
  userId: string,
): Promise<NextResponse | null> {
  const pathname = request.nextUrl.pathname;
  if (
    !preferredLocaleRedirectEligible({
      method: request.method,
      hasNextAction: request.headers.has("next-action"),
      pathname,
      manualSwitch:
        request.cookies.get(LOCALE_MANUAL_SWITCH_COOKIE)?.value === "1",
      staticAsset: STATIC_ASSET_EXT.test(pathname),
    })
  ) {
    return null;
  }

  let preferred: string | null = null;
  try {
    const query = await supabase
      .from("profiles")
      .select("preferred_locale")
      .eq("id", userId)
      .maybeSingle();
    if (query.error) {
      if (!isMissingProfilesColumn(query.error, "preferred_locale")) {
        return null;
      }
      return null;
    }
    preferred =
      (query.data as { preferred_locale?: string | null } | null)
        ?.preferred_locale ?? null;
  } catch {
    return null;
  }

  const redirectPath = preferredLocaleSignInRedirectPath({
    pathname,
    preferredLocale: preferred,
    manualSwitch: false,
  });
  if (!redirectPath) return null;

  const url = request.nextUrl.clone();
  url.pathname = redirectPath;
  const redirect = NextResponse.redirect(url);
  copyResponseCookies(response, redirect);
  const locale = parsePreferredLocale(preferred);
  if (locale) {
    redirect.cookies.set(
      NEXT_LOCALE_COOKIE,
      locale,
      NEXT_LOCALE_COOKIE_OPTIONS,
    );
  }
  return redirect;
}

export const config = {
  matcher: [
    // Skip `/api` and `/api/...` only (not `/apiary` etc.); cron/webhooks auth themselves.
    // Skip `/auth/callback` — non-localized PKCE/email-confirm route (D6.1).
    "/((?!api(?:/|$)|auth/callback(?:/|$)|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpe?g|gif|svg|ico|webp|css|js|mjs|map|txt|xml|woff2?|ttf|eot)$).*)",
  ],
};
