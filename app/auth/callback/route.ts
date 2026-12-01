import {
  authCallbackFailureReason,
  buildAuthCallbackFallbackHref,
  buildLocalizedAuthTarget,
  parseEmailConfirmOtpType,
  resolveAuthCallbackLocale,
} from "@/lib/auth-callback";
import { configuredSiteOrigin, resolvePublicOrigin } from "@/lib/public-origin";
import { createClient } from "@/lib/supabase/server";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Prefer configured site URL, then proxy headers, then request URL.
 * Matches sign-up link building (SITE_URL first) so confirm redirects stay on
 * the public origin even behind an internal proxy host.
 */
function publicOriginForRedirect(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host");
  const forwardedProto = request.headers.get("x-forwarded-proto");
  const forwarded =
    forwardedHost && forwardedProto
      ? `${forwardedProto.split(",")[0]!.trim()}://${forwardedHost.split(",")[0]!.trim()}`
      : null;
  return (
    resolvePublicOrigin([
      configuredSiteOrigin(),
      forwarded,
      request.nextUrl.origin,
    ]) ?? request.nextUrl.origin
  );
}

/**
 * Email-confirm / PKCE landing (D6.1).
 *
 * Handles:
 * - `?code=` → `exchangeCodeForSession` (default ConfirmationURL + emailRedirectTo)
 * - `?token_hash=&type=email|signup` → `verifyOtp` (SSR cross-device; see README)
 *
 * On failure, redirects to `/auth` with an allow-listed `reason` and preserves
 * the sanitized `redirect` criteria.
 */
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const otpType = parseEmailConfirmOtpType(requestUrl.searchParams.get("type"));
  const redirectCandidate = requestUrl.searchParams.get("redirect");
  const goTrueErrorCode = requestUrl.searchParams.get("error_code");

  const locale = resolveAuthCallbackLocale({
    queryLocale: requestUrl.searchParams.get("locale"),
    cookieLocale: request.cookies.get("NEXT_LOCALE")?.value,
    acceptLanguage: request.headers.get("accept-language"),
  });
  const origin = publicOriginForRedirect(request);
  const successPath = buildLocalizedAuthTarget(locale, redirectCandidate);

  const supabase = await createClient();

  if (tokenHash && otpType) {
    const { error } = await supabase.auth.verifyOtp({
      type: otpType,
      token_hash: tokenHash,
    });
    if (!error) {
      return NextResponse.redirect(new URL(successPath, origin));
    }
    console.error("[auth/callback] verifyOtp failed", {
      message: error.message,
      status: error.status,
      code: error.code,
    });
  } else if (tokenHash && !otpType) {
    console.error("[auth/callback] rejected token_hash OTP type", {
      type: requestUrl.searchParams.get("type"),
    });
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(new URL(successPath, origin));
    }
    console.error("[auth/callback] exchangeCodeForSession failed", {
      message: error.message,
      status: error.status,
      code: error.code,
    });
  } else if (goTrueErrorCode || requestUrl.searchParams.get("error")) {
    console.error("[auth/callback] GoTrue redirect error", {
      error: requestUrl.searchParams.get("error"),
      error_code: goTrueErrorCode,
      error_description: requestUrl.searchParams.get("error_description"),
    });
  } else {
    console.error("[auth/callback] missing code/token_hash");
  }

  const reason = authCallbackFailureReason({ errorCode: goTrueErrorCode });
  return NextResponse.redirect(
    buildAuthCallbackFallbackHref({
      origin,
      locale,
      redirectCandidate,
      reason,
    }),
  );
}
