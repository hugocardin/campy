/**
 * Cloudflare Turnstile helpers for B8 native Supabase Auth CAPTCHA.
 *
 * GoTrue is the only Cloudflare `siteverify` consumer. This app never
 * verifies tokens itself: Turnstile tokens are single-use, and a second
 * `siteverify` would invalidate the token that `signUp` / `signInWithPassword`
 * must send.
 *
 * Supabase CAPTCHA applies to sign-up, password sign-in, and password reset
 * together. Password auth therefore sends a Turnstile token. OAuth stays
 * token-free. Campy has no password-reset request form today.
 *
 * Site key is public (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`). The matching secret
 * lives in Supabase Auth Attack Protection.
 *
 * Cloudflare dummy keys (public, never production):
 * https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 */

/** Visible widget; always issues a passing dummy token. */
export const TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS =
  "1x00000000000000000000AA";
/** Visible widget; always fails. */
export const TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL =
  "2x00000000000000000000AB";
/** Pairs with the always-pass dummy sitekey (Supabase Auth CAPTCHA secret). */
export const TURNSTILE_TEST_SECRET_ALWAYS_PASS =
  "1x0000000000000000000000000000000AA";
/** Pairs with the always-fail dummy sitekey. */
export const TURNSTILE_TEST_SECRET_ALWAYS_FAIL =
  "2x0000000000000000000000000000000AA";

/** Dummy token issued by Cloudflare test sitekeys. */
export const TURNSTILE_TEST_DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

export type AuthCaptchaFailure = "not_configured" | "missing";

export type AuthCaptchaCheck =
  | { ok: true; token: string }
  | { ok: false; reason: AuthCaptchaFailure };

export type SignUpAuthOptions = {
  captchaToken: string;
  emailRedirectTo?: string;
};

export type SignInAuthOptions = {
  captchaToken: string;
};

function trimEnv(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/** Public Turnstile site key, or null when unset / blank. */
export function readTurnstileSiteKey(
  envValue: string | undefined = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
): string | null {
  return trimEnv(envValue);
}

export function parseCaptchaToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Password sign-in and sign-up both send a Turnstile token. OAuth does not.
 * Password reset would too, but Campy has no reset form.
 */
export function authModeRequiresCaptcha(mode: string): boolean {
  return mode === "signup" || mode === "signin";
}

export function buildSignUpAuthOptions(input: {
  captchaToken: string;
  emailRedirectTo?: string | null;
}): SignUpAuthOptions {
  return {
    captchaToken: input.captchaToken,
    ...(input.emailRedirectTo ? { emailRedirectTo: input.emailRedirectTo } : {}),
  };
}

export function buildSignInAuthOptions(input: {
  captchaToken: string;
}): SignInAuthOptions {
  return { captchaToken: input.captchaToken };
}

/**
 * Require a configured site key and a widget token. Does not call Cloudflare:
 * the unused token is passed to Supabase Auth for native verification.
 * Missing site key fails closed — never skip the challenge.
 */
export function prepareAuthCaptcha(input: {
  token: unknown;
  siteKey?: string | null;
}): AuthCaptchaCheck {
  const siteKey =
    input.siteKey === undefined ? readTurnstileSiteKey() : input.siteKey;
  if (!siteKey) {
    return { ok: false, reason: "not_configured" };
  }

  const token = parseCaptchaToken(input.token);
  if (!token) {
    return { ok: false, reason: "missing" };
  }

  return { ok: true, token };
}
