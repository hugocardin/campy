"use server";

import { redirect } from "@/i18n/navigation";
import {
  signedInProfileIsSoftDeleted,
  signOutSoftDeletedSession,
} from "@/lib/auth-live-session";
import {
  classifyOAuthAuthorizeProbe,
  isSafeOAuthAuthorizeUrl,
  parseOAuthProvider,
} from "@/lib/auth-oauth";
import {
  buildAuthCallbackRedirectTo,
  buildSignUpEmailRedirectTo,
} from "@/lib/auth-redirect";
import {
  ActionResult,
  AuthErrorCode,
  DbErrorCode,
  resultError,
  resultSuccess,
} from "@/lib/errors";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { mapAuthError } from "@/lib/supabase/auth-utils";
import { handleAuthResponse } from "@/lib/supabase/db-utils";
import { createClient } from "@/lib/supabase/server";
import { AUTH_MODES, AuthMode } from "@/lib/types/auth";
import { getLocale } from "next-intl/server";

async function finishAuthenticatedRedirect(redirectTo: string): Promise<never> {
  // Refresh the whole localized tree so auth-dependent UI can update after
  // soft navigation; Header also syncs via getSession on pathname change.
  revalidateLocalizedPath("/", "layout");

  const locale = await getLocale();
  return redirect({
    href: toSafeInternalHref(redirectTo),
    locale,
  });
}

async function refuseSoftDeletedSession(): Promise<ActionResult<void>> {
  const supabase = await createClient();
  if (!(await signedInProfileIsSoftDeleted(supabase))) {
    return resultSuccess();
  }
  await signOutSoftDeletedSession(supabase);
  return resultError(DbErrorCode.DB_ACCOUNT_DELETED);
}

export async function authAction(
  mode: AuthMode,
  email: string,
  password: string,
  redirectTo: string = routes.profile(),
): Promise<ActionResult<void>> {
  const supabase = await createClient();
  // Sanitize once at this trust boundary; finishAuthenticatedRedirect re-checks.
  const safeRedirect = toSafeInternalHref(redirectTo);

  if (mode === AUTH_MODES.SIGNIN) {
    const result = await handleAuthResponse(() =>
      supabase.auth.signInWithPassword({ email, password }),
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

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    ...(emailRedirectTo ? { options: { emailRedirectTo } } : {}),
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
    return finishAuthenticatedRedirect(safeRedirect);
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

  // Stay on Campy when the provider is disabled: GoTrue otherwise returns raw
  // JSON on /authorize and the guest has no way back.
  try {
    const probe = await fetch(data.url, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
    });
    let errorCode: string | null = probe.headers.get("x-sb-error-code");
    let message: string | null = null;
    if (probe.status >= 400) {
      try {
        const body = (await probe.json()) as {
          error_code?: string;
          msg?: string;
          message?: string;
        };
        errorCode = body.error_code ?? errorCode;
        message = body.msg ?? body.message ?? null;
      } catch {
        // Keep header error code when the body is not JSON.
      }
    }
    const classified = classifyOAuthAuthorizeProbe({
      status: probe.status,
      errorCode,
      message,
    });
    if (classified !== "redirect") {
      console.error("[oauthSignInAction] authorize probe failed", {
        provider,
        status: probe.status,
        classified,
      });
      return resultError(AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR);
    }
  } catch (err) {
    console.error("[oauthSignInAction] authorize probe error", {
      provider,
      message: err instanceof Error ? err.message : String(err),
    });
    return resultError(AuthErrorCode.AUTH_NETWORK_ERROR);
  }

  return resultSuccess({ url: data.url });
}

export async function signOutAction(): Promise<void> {
  const supabase = await createClient();
  // scope: "local" revokes this session's refresh token only (not all devices).
  const { error } = await supabase.auth.signOut({ scope: "local" });

  if (error) {
    // Surface to the client so Header can toast instead of assuming revoke worked.
    throw new Error(error.message);
  }

  revalidateLocalizedPath("/", "layout");

  const locale = await getLocale();
  return redirect({ href: routes.home(), locale });
}
