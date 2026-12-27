import { resolveAuthCallbackRedirectOrigin } from "@/lib/auth-callback-origin";
import {
  authCallbackFailureReason,
  buildAuthCallbackFallbackHref,
  buildForgotPasswordFallbackHref,
  buildLocalizedAuthTarget,
  buildLocalizedResetPasswordTarget,
  isRecoveryCallbackFlow,
  parseEmailConfirmOtpType,
  parseRecoveryOtpType,
  resolveAuthCallbackLocale,
} from "@/lib/auth-callback";
import {
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_OAUTH_FAILED,
  AUTH_REASON_RESET_LINK_EXPIRED,
} from "@/lib/auth-reason";
import {
  signedInProfileLiveStatus,
  signOutSoftDeletedSession,
} from "@/lib/auth-live-session";
import { isOAuthCallbackFlow } from "@/lib/auth-oauth";
import { routing } from "@/i18n/routing";
import {
  resolveDisplayCurrency,
  seedPreferredCurrencyIfUnset,
} from "@/lib/display-currency";
import {
  LOCALE_MANUAL_SWITCH_COOKIE,
  NEXT_LOCALE_COOKIE,
  NEXT_LOCALE_COOKIE_OPTIONS,
  preferredLocaleAfterSignIn,
} from "@/lib/preferred-locale";
import {
  readProfilePreferredLocale,
  seedPreferredLocaleIfUnset,
} from "@/lib/preferred-locale-profile";
import { createClient } from "@/lib/supabase/server";
import { NextResponse, type NextRequest } from "next/server";

function redirectWithLocale(url: string | URL, locale: string) {
  const response = NextResponse.redirect(url);
  const allowed = routing.locales as readonly string[];
  response.cookies.set(
    NEXT_LOCALE_COOKIE,
    allowed.includes(locale) ? locale : routing.defaultLocale,
    NEXT_LOCALE_COOKIE_OPTIONS,
  );
  return response;
}

/**
 * Email-confirm / OAuth PKCE / password-recovery landing (D6.1 / B7).
 *
 * Handles:
 * - `?code=` → `exchangeCodeForSession` (ConfirmationURL, OAuth, emailRedirectTo, recovery)
 * - `?token_hash=&type=email|signup` → `verifyOtp` (SSR cross-device; see README)
 * - `?token_hash=&type=recovery` → `verifyOtp` then the new-password page
 *
 * On failure, redirects to `/auth` or `/auth/forgot-password` with an
 * allow-listed `reason` and preserves the sanitized `redirect` criteria.
 * Soft-deleted profiles are signed out.
 */
export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const tokenHash = requestUrl.searchParams.get("token_hash");
  const otpTypeRaw = requestUrl.searchParams.get("type");
  const confirmOtpType = parseEmailConfirmOtpType(otpTypeRaw);
  const recoveryOtpType = parseRecoveryOtpType(otpTypeRaw);
  const redirectCandidate = requestUrl.searchParams.get("redirect");
  const goTrueErrorCode = requestUrl.searchParams.get("error_code");
  const goTrueError = requestUrl.searchParams.get("error");
  const flow = requestUrl.searchParams.get("flow");
  const flowId = requestUrl.searchParams.get("sb_flow_id");
  const recoveryFlow =
    isRecoveryCallbackFlow(flow) || recoveryOtpType === "recovery";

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
  const successPathFor = (nextLocale: string) =>
    recoveryFlow
      ? buildLocalizedResetPasswordTarget(nextLocale, redirectCandidate)
      : buildLocalizedAuthTarget(nextLocale, redirectCandidate);

  const supabase = await createClient();

  function failureHref(reason: Parameters<typeof buildAuthCallbackFallbackHref>[0]["reason"]) {
    if (recoveryFlow) {
      return buildForgotPasswordFallbackHref({
        origin,
        locale,
        redirectCandidate,
        reason:
          reason === AUTH_REASON_ACCOUNT_DELETED
            ? AUTH_REASON_ACCOUNT_DELETED
            : AUTH_REASON_RESET_LINK_EXPIRED,
      });
    }
    return buildAuthCallbackFallbackHref({
      origin,
      locale,
      redirectCandidate,
      reason,
    });
  }

  async function finishAuthenticatedSession() {
    const liveStatus = await signedInProfileLiveStatus(supabase);
    if (liveStatus === "deleted") {
      await signOutSoftDeletedSession(supabase);
      return redirectWithLocale(
        failureHref(AUTH_REASON_ACCOUNT_DELETED),
        locale,
      );
    }
    if (liveStatus === "error") {
      await signOutSoftDeletedSession(supabase);
      return redirectWithLocale(
        failureHref(
          recoveryFlow
            ? AUTH_REASON_RESET_LINK_EXPIRED
            : isOAuthCallbackFlow(flow)
              ? AUTH_REASON_OAUTH_FAILED
              : AUTH_REASON_EMAIL_CONFIRM_FAILED,
        ),
        locale,
      );
    }
    if (!recoveryFlow) {
      await seedPreferredCurrencyIfUnset(await resolveDisplayCurrency());
      await seedPreferredLocaleIfUnset(locale);
    }
    const manualSwitch =
      request.cookies.get(LOCALE_MANUAL_SWITCH_COOKIE)?.value === "1";
    const preferred = await readProfilePreferredLocale();
    const nextLocale = preferredLocaleAfterSignIn({
      currentLocale: locale,
      preferredLocale: preferred,
      manualSwitch,
    });
    return redirectWithLocale(
      new URL(successPathFor(nextLocale), origin),
      nextLocale,
    );
  }

  let sessionErrorCode: string | null = null;
  let sessionError: string | null = null;

  if (tokenHash && recoveryOtpType) {
    const { error } = await supabase.auth.verifyOtp({
      type: recoveryOtpType,
      token_hash: tokenHash,
    });
    if (!error) {
      return finishAuthenticatedSession();
    }
    sessionErrorCode = error.code ?? null;
    sessionError = error.message ?? null;
    console.error("[auth/callback] recovery verifyOtp failed", {
      message: error.message,
      status: error.status,
      code: error.code,
    });
  } else if (tokenHash && confirmOtpType) {
    const { error } = await supabase.auth.verifyOtp({
      type: confirmOtpType,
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
  } else if (tokenHash && !confirmOtpType && !recoveryOtpType) {
    console.error("[auth/callback] rejected token_hash OTP type", {
      type: otpTypeRaw,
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
    flow: recoveryFlow ? "recovery" : flow,
  });
  return redirectWithLocale(failureHref(reason), locale);
}
