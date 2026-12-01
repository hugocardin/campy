import { routing } from "@/i18n/routing";
import { routes } from "@/lib/routes";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

function resolveLocale(request: NextRequest): string {
  const cookie = request.cookies.get("NEXT_LOCALE")?.value;
  if (cookie && (routing.locales as readonly string[]).includes(cookie)) {
    return cookie;
  }
  return routing.defaultLocale;
}

/**
 * PKCE / email-confirm landing (D6.1).
 * Exchanges `?code=` for a session cookie, then redirects to the sanitized
 * `redirect` target under the active locale.
 */
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const safeRedirect = toSafeInternalHref(
    requestUrl.searchParams.get("redirect"),
  );
  const locale = resolveLocale(request);
  const localizedTarget = `/${locale}${safeRedirect}`;

  if (code) {
    // Build the success redirect first so session cookies attach to it.
    const successRedirect = NextResponse.redirect(
      new URL(localizedTarget, requestUrl.origin),
    );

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
              successRedirect.cookies.set(name, value, options);
            });
          },
        },
      },
    );

    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return successRedirect;
    }
  }

  // Exchange failed or missing code — preserve criteria on the auth form.
  const authUrl = new URL(`/${locale}${routes.auth()}`, requestUrl.origin);
  authUrl.searchParams.set("redirect", safeRedirect);
  return NextResponse.redirect(authUrl);
}
