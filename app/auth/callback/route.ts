import { resolveAuthCallbackRedirectOrigin } from "@/lib/auth-callback-origin";
import {
  authCallbackFailureReason,
  buildAuthCallbackFallbackHref,
  buildLocalizedAuthTarget,
  parseEmailConfirmOtpType,
  resolveAuthCallbackLocale,
} from "@/lib/auth-callback";
import {
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_OAUTH_FAILED,
} from "@/lib/auth-reason";
import {
  signedInProfileLiveStatus,
  signOutSoftDeletedSession,
} from "@/lib/auth-live-session";
import { isOAuthCallbackFlow } from "@/lib/auth-oauth";
import { routing } from "@/i18n/routing";
import { createClient } from "@/lib/supabase/server";
import { NextResponse, type NextRequest } from "next/server";

function redirectWithLocale(url: string | URL, locale: string) {
  const response = NextResponse.redirect(url);
  const allowed = routing.locales as readonly string[];
  response.cookies.set(
    "NEXT_LOCALE",
    allowed.includes(locale) ? locale : routing.defaultLocale,
    { path: "/", sameSite: "lax" },
  );
  return response;
}

/**
 * Email-confirm / OAuth PKCE landing (D6.1 / B7).
 *
 * Handles:
 * - `?code=` → `exchangeCodeForSession` (ConfirmationURL, OAuth, emailRedirectTo)
 * - `?token_hash=&type=email|signup` → `verifyOtp` (SSR cross-device; see README)
 *
 * On failure, redirects to `/auth` with an allow-listed `reason` and preserves
 * the sanitized `redirect` criteria. Soft-deleted profiles are signed out.
 */
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const otpType = parseEmailConfirmOtpType(requestUrl.searchParams.get("type"));
  const redirectCandidate = requestUrl.searchParams.get("redirect");
  const goTrueErrorCode = requestUrl.searchParams.get("error_code");
  const goTrueError = requestUrl.searchParams.get("error");
  const flow = requestUrl.searchParams.get("flow");
  const flowId = requestUrl.searchParams.get("sb_flow_id");

  const locale = resolveAuthCallbackLocale({
    queryLocale: requestUrl.searchParams.get("locale"),
    cookieLocale: request.cookies.get("NEXT_LOCALE")?.value,
    acceptLanguage: request.headers.get("accept-language"),
  });
  const origin = resolveAuthCallbackRedirectOrigin({
    forwardedProto: request.headers.get("x-forwarded-proto"),
    forwardedHost: request.headers.get("x-forwarded-host"),
    requestOrigin: requestUrl.origin,
  });
  const successPath = buildLocalizedAuthTarget(locale, redirectCandidate);

  const supabase = await createClient();

  async function finishAuthenticatedSession() {
    const liveStatus = await signedInProfileLiveStatus(supabase);
    if (liveStatus === "deleted") {
      await signOutSoftDeletedSession(supabase);
      return redirectWithLocale(
        buildAuthCallbackFallbackHref({
          origin,
          locale,
          redirectCandidate,
          reason: AUTH_REASON_ACCOUNT_DELETED,
        }),
        locale,
      );
    }
    if (liveStatus === "error") {
      await signOutSoftDeletedSession(supabase);
      return redirectWithLocale(
        buildAuthCallbackFallbackHref({
          origin,
          locale,
          redirectCandidate,
          reason: isOAuthCallbackFlow(flow)
            ? AUTH_REASON_OAUTH_FAILED
            : AUTH_REASON_EMAIL_CONFIRM_FAILED,
        }),
        locale,
      );
    }
    return redirectWithLocale(new URL(successPath, origin), locale);
  }

  let sessionErrorCode: string | null = null;
  let sessionError: string | null = null;

  if (tokenHash && otpType) {
    const { error } = await supabase.auth.verifyOtp({
      type: otpType,
      token_hash: tokenHash,
    });
    if (!error) {
      return finishAuthenticatedSession();
    }
    sessionErrorCode = error.code ?? null;
    sessionError = error.message ?? null;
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
    const { error } = await supabase.auth.exchangeCodeForSession(
      code,
      flowId ? { flowId } : undefined,
    );
    if (!error) {
      return finishAuthenticatedSession();
    }
    sessionErrorCode = error.code ?? null;
    sessionError = error.message ?? null;
    console.error("[auth/callback] exchangeCodeForSession failed", {
      message: error.message,
      status: error.status,
      code: error.code,
    });
  } else if (goTrueErrorCode || goTrueError) {
    console.error("[auth/callback] GoTrue redirect error", {
      error: goTrueError,
      error_code: goTrueErrorCode,
      error_description: requestUrl.searchParams.get("error_description"),
    });
  } else {
    console.error("[auth/callback] missing code/token_hash");
  }

  const reason = authCallbackFailureReason({
    errorCode: goTrueErrorCode ?? sessionErrorCode,
    error: goTrueError ?? sessionError,
    flow,
  });
  return redirectWithLocale(
    buildAuthCallbackFallbackHref({
      origin,
      locale,
      redirectCandidate,
      reason,
    }),
    locale,
  );
}
