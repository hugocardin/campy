"use server";

import { redirect } from "@/i18n/navigation";
import { buildSignUpEmailRedirectTo } from "@/lib/auth-redirect";
import { ActionResult, resultError, resultSuccess } from "@/lib/errors";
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
    return finishAuthenticatedRedirect(safeRedirect);
  }

  // Confirmation required → stay on the form and show "check your email".
  return resultSuccess();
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
