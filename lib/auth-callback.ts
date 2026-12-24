import { routing } from "@/i18n/routing";
import { localizedPathname } from "@/lib/locale-path";
import { isOAuthCallbackFlow } from "@/lib/auth-oauth";
import {
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_EMAIL_LINK_EXPIRED,
  AUTH_REASON_OAUTH_FAILED,
  AUTH_REASON_RESET_LINK_EXPIRED,
  type AuthNoticeReason,
} from "@/lib/auth-reason";
import { routes } from "@/lib/routes";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { type EmailOtpType } from "@supabase/supabase-js";

const LOCALE_SET = new Set<string>(routing.locales);

/** OTP types this confirm callback may verify (signup / email only). */
const EMAIL_CONFIRM_OTP_TYPES = new Set<string>(["signup", "email"]);

/** Query flag on recovery `redirectTo` so the callback opens the new-password page. */
export const AUTH_CALLBACK_FLOW_RECOVERY = "recovery" as const;

export function isRecoveryCallbackFlow(
  value: string | null | undefined,
): boolean {
  return value?.trim().toLowerCase() === AUTH_CALLBACK_FLOW_RECOVERY;
}

/**
 * Allow-list `type` for `verifyOtp` on `/auth/callback`.
 * Rejects invite / magiclink / email_change so those flows cannot skip their
 * intended UI by landing here with a token_hash. Recovery is parsed separately.
 */
export function parseEmailConfirmOtpType(
  value: string | null | undefined,
): EmailOtpType | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (!EMAIL_CONFIRM_OTP_TYPES.has(trimmed)) return null;
  return trimmed as EmailOtpType;
}

/** Allow-list recovery OTP type for password reset token_hash links. */
export function parseRecoveryOtpType(
  value: string | null | undefined,
): EmailOtpType | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed !== "recovery") return null;
  return "recovery";
}

/** Prefer query locale (from sign-up), then cookie, then Accept-Language, then default. */
export function resolveAuthCallbackLocale(input: {
  queryLocale?: string | null;
  cookieLocale?: string | null;
  acceptLanguage?: string | null;
}): string {
  for (const candidate of [input.queryLocale, input.cookieLocale]) {
    if (candidate && LOCALE_SET.has(candidate)) return candidate;
  }

  const accept = input.acceptLanguage?.split(",")[0]?.trim().toLowerCase();
  if (accept) {
    if (accept === "fr" || accept.startsWith("fr-")) {
      if (LOCALE_SET.has("fr")) return "fr";
    }
    if (accept === "es" || accept.startsWith("es-")) {
      if (LOCALE_SET.has("es")) return "es";
    }
    if (accept === "en" || accept.startsWith("en-")) {
      if (LOCALE_SET.has("en")) return "en";
    }
  }

  return routing.defaultLocale;
}

/** Locale-aware path for a successful confirm (pathname starts with `/`). */
export function buildLocalizedAuthTarget(
  locale: string,
  redirectCandidate: string | null | undefined,
): string {
  const safe = toSafeInternalHref(redirectCandidate);
  const loc = LOCALE_SET.has(locale) ? locale : routing.defaultLocale;
  const queryIndex = safe.indexOf("?");
  const pathname = queryIndex === -1 ? safe : safe.slice(0, queryIndex);
  const search = queryIndex === -1 ? "" : safe.slice(queryIndex);
  return `${localizedPathname(loc, pathname)}${search}`;
}

/**
 * Map GoTrue redirect error params / exchange failure to an allow-listed auth reason.
 * Unknown values → generic email-confirm-failed or oauth-failed (never echo raw query text).
 */
export function authCallbackFailureReason(input: {
  errorCode?: string | null;
  error?: string | null;
  flow?: string | null;
}): AuthNoticeReason {
  const code = (input.errorCode ?? "").trim().toLowerCase();
  const error = (input.error ?? "").trim().toLowerCase();
  if (code === "otp_expired") {
    return AUTH_REASON_EMAIL_LINK_EXPIRED;
  }
  if (
    code === "user_banned" ||
    error === "user_banned" ||
    code.includes("banned")
  ) {
    return AUTH_REASON_ACCOUNT_DELETED;
  }
  if (isOAuthCallbackFlow(input.flow)) {
    return AUTH_REASON_OAUTH_FAILED;
  }
  if (isRecoveryCallbackFlow(input.flow)) {
    return AUTH_REASON_RESET_LINK_EXPIRED;
  }
  return AUTH_REASON_EMAIL_CONFIRM_FAILED;
}

/** Auth form fallback URL (locale-aware) preserving sanitized redirect + reason. */
export function buildAuthCallbackFallbackHref(input: {
  origin: string;
  locale: string;
  redirectCandidate: string | null | undefined;
  reason: AuthNoticeReason;
}): string {
  const safe = toSafeInternalHref(input.redirectCandidate);
  const loc = LOCALE_SET.has(input.locale) ? input.locale : routing.defaultLocale;
  const url = new URL(localizedPathname(loc, routes.auth()), input.origin);
  url.searchParams.set("redirect", safe);
  url.searchParams.set("reason", input.reason);
  return url.toString();
}

/** Locale-aware new-password page after a successful recovery callback. */
export function buildLocalizedResetPasswordTarget(
  locale: string,
  redirectCandidate: string | null | undefined,
): string {
  const safe = toSafeInternalHref(redirectCandidate);
  const loc = LOCALE_SET.has(locale) ? locale : routing.defaultLocale;
  const params = new URLSearchParams();
  params.set("redirect", safe);
  return `${localizedPathname(loc, routes.authResetPassword())}?${params.toString()}`;
}

/** Forgot-password fallback URL preserving sanitized redirect + allow-listed reason. */
export function buildForgotPasswordFallbackHref(input: {
  origin: string;
  locale: string;
  redirectCandidate: string | null | undefined;
  reason: AuthNoticeReason;
}): string {
  const safe = toSafeInternalHref(input.redirectCandidate);
  const loc = LOCALE_SET.has(input.locale) ? input.locale : routing.defaultLocale;
  const url = new URL(
    localizedPathname(loc, routes.authForgotPassword()),
    input.origin,
  );
  url.searchParams.set("redirect", safe);
  url.searchParams.set("reason", input.reason);
  return url.toString();
}
