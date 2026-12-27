"use server";

import { redirect } from "@/i18n/navigation";
import {
  signedInProfileLiveStatus,
  signOutSoftDeletedSession,
} from "@/lib/auth-live-session";
import {
  classifyOAuthProviderAvailability,
  isSafeOAuthAuthorizeUrl,
  parseOAuthProvider,
  type OAuthProvider,
} from "@/lib/auth-oauth";
import {
  buildAuthCallbackRedirectTo,
  buildSignUpEmailRedirectTo,
} from "@/lib/auth-redirect";
import {
  buildResetPasswordAuthOptions,
  buildSignInAuthOptions,
  buildSignUpAuthOptions,
  buildUpdatePasswordAuthBody,
  prepareAuthCaptcha,
  type AuthCaptchaFailure,
} from "@/lib/auth-captcha";
import {
  ActionResult,
  AuthErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { resolveDisplayCurrency, seedPreferredCurrencyIfUnset } from "@/lib/display-currency";
import {
  LOCALE_MANUAL_SWITCH_COOKIE,
  LOCALE_MANUAL_SWITCH_COOKIE_OPTIONS,
  NEXT_LOCALE_COOKIE,
  NEXT_LOCALE_COOKIE_OPTIONS,
  preferredLocaleAfterSignIn,
} from "@/lib/preferred-locale";
import {
  readProfilePreferredLocale,
  seedPreferredLocaleIfUnset,
} from "@/lib/preferred-locale-profile";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { cookies } from "next/headers";
import { routes } from "@/lib/routes";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { AuthError } from "@supabase/supabase-js";
import {
  mapAuthError,
  mapPasswordUpdateError,
  readGoTrueErrorCode,
  readGoTrueErrorMessage,
  type GoTrueErrorPayload,
} from "@/lib/supabase/auth-utils";
import { handleAuthResponse } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { AUTH_MODES, AuthMode } from "@/lib/types/auth";
import { getLocale } from "next-intl/server";

async function finishAuthenticatedRedirect(
  redirectTo: string,
  options?: { seedLocale?: boolean },
): Promise<never> {
  // Refresh the whole localized tree so auth-dependent UI can update after
  // soft navigation; Header also syncs via getSession on pathname change.
  revalidateLocalizedPath("/", "layout");

  const locale = await getLocale();
  await seedPreferredCurrencyIfUnset(await resolveDisplayCurrency());
  if (options?.seedLocale) {
    await seedPreferredLocaleIfUnset(locale);
  }

  const cookieStore = await cookies();
  const manualSwitch =
    cookieStore.get(LOCALE_MANUAL_SWITCH_COOKIE)?.value === "1";
  const preferred = await readProfilePreferredLocale();
  // Apply a saved language when it differs and this session did not switch.
  const nextLocale = preferredLocaleAfterSignIn({
    currentLocale: locale,
    preferredLocale: preferred,
    manualSwitch,
  });
  // next-intl's server redirect does not write NEXT_LOCALE. Without this,
  // an unprefixed English landing is bounced back by Accept-Language or .mx.
  cookieStore.set(NEXT_LOCALE_COOKIE, nextLocale, NEXT_LOCALE_COOKIE_OPTIONS);

  return redirect({
    href: toSafeInternalHref(redirectTo),
    locale: nextLocale,
  });
}

async function refuseSoftDeletedSession(): Promise<ActionResult<void>> {
  const supabase = await createClient();
  const liveStatus = await signedInProfileLiveStatus(supabase);
  if (liveStatus === "live") {
    return resultSuccess();
  }
  await signOutSoftDeletedSession(supabase);
  if (liveStatus === "deleted") {
    return resultError(DbErrorCode.DB_ACCOUNT_DELETED);
  }
  return resultError(AuthErrorCode.AUTH_NETWORK_ERROR);
}

async function readOAuthProviderAvailability(
  provider: OAuthProvider,
): Promise<ReturnType<typeof classifyOAuthProviderAvailability>> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  if (!supabaseUrl || !anonKey) return "error";

  try {
    const settingsUrl = new URL("/auth/v1/settings", supabaseUrl);
    const response = await fetch(settingsUrl, {
      method: "GET",
      headers: { apikey: anonKey },
      cache: "no-store",
    });
    let external: Record<string, unknown> | null = null;
    if (response.ok) {
      const body = (await response.json()) as { external?: Record<string, unknown> };
      external = body.external ?? null;
    }
    return classifyOAuthProviderAvailability({
      ok: response.ok,
      external,
      provider,
    });
  } catch (err) {
    console.error("[oauthSignInAction] settings lookup failed", {
      provider,
      message: err instanceof Error ? err.message : String(err),
    });
    return "error";
  }
}

function captchaFailureError(reason: AuthCaptchaFailure) {
  if (reason === "not_configured") {
    return resultError(AuthErrorCode.AUTH_CAPTCHA_NOT_CONFIGURED);
  }
  if (reason === "missing") {
    return resultError(AuthErrorCode.AUTH_CAPTCHA_REQUIRED);
  }
  return resultError(AuthErrorCode.AUTH_CAPTCHA_FAILED);
}

export async function authAction(
  mode: AuthMode,
  email: string,
  password: string,
  redirectTo: string = routes.profile(),
  captchaToken?: string,
): Promise<ActionResult<void>> {
  const supabase = await createClient();
  // Sanitize once at this trust boundary; finishAuthenticatedRedirect re-checks.
  const safeRedirect = toSafeInternalHref(redirectTo);

  if (mode === AUTH_MODES.SIGNIN) {
    // Password sign-in must send a token once Attack Protection is on.
    // Do not siteverify here: GoTrue is the sole consumer of the single-use token.
    const captcha = prepareAuthCaptcha({ token: captchaToken });
    if (!captcha.ok) {
      if (captcha.reason === "not_configured") {
        console.error(
          "[authAction] sign-in CAPTCHA is not configured — set NEXT_PUBLIC_TURNSTILE_SITE_KEY",
        );
      }
      return captchaFailureError(captcha.reason);
    }

    const result = await handleAuthResponse(() =>
      supabase.auth.signInWithPassword({
        email,
        password,
        options: buildSignInAuthOptions({ captchaToken: captcha.token }),
      }),
    );

    if (!result.success) {
      return result;
    }

    const live = await refuseSoftDeletedSession();
    if (!live.success) {
      return live;
    }

    return finishAuthenticatedRedirect(safeRedirect);
  }

  // When email confirmation is on, confirmation links must carry the sanitized
  // redirect via emailRedirectTo (D6.1). Allow-list `/auth/callback**` in
  // Supabase Auth → URL Configuration → Redirect URLs (see supabase/README.md).
  // Origin comes only from NEXT_PUBLIC_SITE_URL (no localhost fallback) — never
  // from request headers (forged Host + wildcard Redirect URLs could poison
  // confirmation links). Set NEXT_PUBLIC_SITE_URL in .env.local for local confirm.
  const locale = await getLocale();
  const emailRedirectTo = buildSignUpEmailRedirectTo({
    safeRedirect,
    locale,
  });

  if (!emailRedirectTo) {
    console.error(
      "[authAction] signUp emailRedirectTo omitted — no usable NEXT_PUBLIC_SITE_URL",
    );
  }

  // Sign-up (B8). Missing site key fails closed — never skip the challenge.
  // Do not siteverify here: Turnstile tokens are single-use, and GoTrue must
  // be the verifier when Supabase Auth CAPTCHA is enabled.
  const captcha = prepareAuthCaptcha({ token: captchaToken });
  if (!captcha.ok) {
    if (captcha.reason === "not_configured") {
      console.error(
        "[authAction] signUp CAPTCHA is not configured — set NEXT_PUBLIC_TURNSTILE_SITE_KEY",
      );
    }
    return captchaFailureError(captcha.reason);
  }

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: buildSignUpAuthOptions({
      captchaToken: captcha.token,
      emailRedirectTo,
    }),
  });

  if (error) {
    return resultError(mapAuthError(error));
  }

  // Email confirmation disabled → immediate session; treat like sign-in.
  if (data.session) {
    const live = await refuseSoftDeletedSession();
    if (!live.success) {
      return live;
    }
    return finishAuthenticatedRedirect(safeRedirect, { seedLocale: true });
  }

  // Confirmation required → stay on the form and show "check your email".
  return resultSuccess();
}

/**
 * Start Google or Facebook OAuth (B7). PKCE verifier cookies are set on this
 * response; the provider then returns to `/auth/callback` with the sanitized
 * post-auth redirect. First-time users get a profile via `handle_new_user`.
 */
export async function oauthSignInAction(
  providerRaw: string,
  redirectTo: string = routes.profile(),
): Promise<ActionResult<{ url: string }>> {
  const provider = parseOAuthProvider(providerRaw);
  if (!provider) {
    return resultError(AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR);
  }

  const supabase = await createClient();
  const safeRedirect = toSafeInternalHref(redirectTo);
  const locale = await getLocale();
  const oauthRedirectTo = buildAuthCallbackRedirectTo({
    safeRedirect,
    locale,
    flow: "oauth",
  });

  if (!oauthRedirectTo) {
    console.error(
      "[oauthSignInAction] OAuth redirectTo omitted — no usable NEXT_PUBLIC_SITE_URL",
    );
    return resultError(AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR);
  }

  const availability = await readOAuthProviderAvailability(provider);
  if (availability === "error") {
    return resultError(AuthErrorCode.AUTH_NETWORK_ERROR);
  }
  if (availability === "disabled") {
    console.error("[oauthSignInAction] provider is not enabled", { provider });
    return resultError(AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR);
  }

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: oauthRedirectTo,
      skipBrowserRedirect: true,
    },
  });

  if (error) {
    return resultError(mapAuthError(error));
  }

  if (!isSafeOAuthAuthorizeUrl(data.url)) {
    return resultError(AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR);
  }

  return resultSuccess({ url: data.url });
}

/**
 * Request a password-reset email. Always returns success when GoTrue accepts
 * the request so the form cannot be used to probe whether an account exists.
 * Sends the unused Turnstile token as `captchaToken` — no app-side siteverify.
 */
export async function requestPasswordResetAction(
  email: string,
  redirectTo: string = routes.profile(),
  captchaToken?: string,
): Promise<ActionResult<void>> {
  const captcha = prepareAuthCaptcha({ token: captchaToken });
  if (!captcha.ok) {
    if (captcha.reason === "not_configured") {
      console.error(
        "[requestPasswordResetAction] CAPTCHA is not configured — set NEXT_PUBLIC_TURNSTILE_SITE_KEY",
      );
    }
    return captchaFailureError(captcha.reason);
  }

  const supabase = await createClient();
  const trimmedEmail = email.trim();
  if (!trimmedEmail) {
    return resultError(AuthErrorCode.AUTH_INVALID_EMAIL);
  }

  const safeRedirect = toSafeInternalHref(redirectTo);
  const locale = await getLocale();
  const resetRedirectTo = buildAuthCallbackRedirectTo({
    safeRedirect,
    locale,
    flow: "recovery",
  });

  if (!resetRedirectTo) {
    console.error(
      "[requestPasswordResetAction] recovery redirectTo omitted — no usable NEXT_PUBLIC_SITE_URL",
    );
    return resultError(AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR);
  }

  const { error } = await supabase.auth.resetPasswordForEmail(
    trimmedEmail,
    buildResetPasswordAuthOptions({
      captchaToken: captcha.token,
      redirectTo: resetRedirectTo,
    }),
  );

  if (error) {
    return resultError(mapAuthError(error));
  }

  return resultSuccess();
}

/**
 * Set a new password on a recovery (or signed-in) session.
 * Sends the unused Turnstile token to GoTrue with the password update.
 * Does not call Cloudflare siteverify.
 */
export async function updatePasswordAction(
  password: string,
  confirmPassword: string,
  redirectTo: string = routes.profile(),
  captchaToken?: string,
): Promise<ActionResult<void>> {
  if (password !== confirmPassword) {
    return resultError(AuthErrorCode.AUTH_PASSWORD_MISMATCH);
  }
  if (password.length < 8) {
    return resultError(AuthErrorCode.AUTH_WEAK_PASSWORD);
  }

  const captcha = prepareAuthCaptcha({ token: captchaToken });
  if (!captcha.ok) {
    if (captcha.reason === "not_configured") {
      console.error(
        "[updatePasswordAction] CAPTCHA is not configured — set NEXT_PUBLIC_TURNSTILE_SITE_KEY",
      );
    }
    return captchaFailureError(captcha.reason);
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    return resultError(AuthErrorCode.AUTH_RESET_SESSION_REQUIRED);
  }

  const live = await refuseSoftDeletedSession();
  if (!live.success) {
    return live;
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) {
    return resultError(AuthErrorCode.AUTH_RESET_SESSION_REQUIRED);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  if (!supabaseUrl || !anonKey) {
    return resultError(AuthErrorCode.AUTH_NETWORK_ERROR);
  }

  try {
    const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/user`, {
      method: "PUT",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        buildUpdatePasswordAuthBody({
          password,
          captchaToken: captcha.token,
        }),
      ),
      cache: "no-store",
    });

    if (!response.ok) {
      if (response.status === 401) {
        return resultError(AuthErrorCode.AUTH_RESET_SESSION_REQUIRED);
      }
      let payload: GoTrueErrorPayload = {};
      try {
        payload = (await response.json()) as GoTrueErrorPayload;
      } catch {
        payload = {};
      }
      return resultError(
        mapPasswordUpdateError(
          new AuthError(
            readGoTrueErrorMessage(payload, response.status),
            response.status,
            readGoTrueErrorCode(payload),
          ),
        ),
      );
    }
  } catch (err) {
    console.error("[updatePasswordAction] password update failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return resultError(AuthErrorCode.AUTH_NETWORK_ERROR);
  }

  return finishAuthenticatedRedirect(toSafeInternalHref(redirectTo));
}

export async function signOutAction(): Promise<void> {
  const supabase = await createClient();
  // scope: "local" revokes this session's refresh token only (not all devices).
  const { error } = await supabase.auth.signOut({ scope: "local" });

  if (error) {
    // Surface to the client so Header can toast instead of assuming revoke worked.
    throw new Error(error.message);
  }

  const cookieStore = await cookies();
  cookieStore.set(LOCALE_MANUAL_SWITCH_COOKIE, "", {
    ...LOCALE_MANUAL_SWITCH_COOKIE_OPTIONS,
    maxAge: 0,
  });

  revalidateLocalizedPath("/", "layout");

  const locale = await getLocale();
  return redirect({ href: routes.home(), locale });
}
