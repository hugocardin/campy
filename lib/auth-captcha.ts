/**
 * Cloudflare Turnstile helpers for B8 sign-up CAPTCHA.
 *
 * Challenge scope is sign-up only. Email/password sign-in and OAuth stay
 * token-free. Site key is public (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`). The
 * matching secret is `TURNSTILE_SECRET_KEY` on the app host so this process
 * can reject a missing or failed token before `signUp`. The same secret is
 * also stored in Supabase Auth when a person enables Attack Protection.
 *
 * Cloudflare dummy keys (public, never production):
 * https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 */

export const TURNSTILE_SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Visible widget; always issues a passing dummy token. */
export const TURNSTILE_TEST_SITE_KEY_ALWAYS_PASS =
  "1x00000000000000000000AA";
/** Visible widget; always fails. */
export const TURNSTILE_TEST_SITE_KEY_ALWAYS_FAIL =
  "2x00000000000000000000AB";
/** Pairs with the always-pass dummy sitekey. */
export const TURNSTILE_TEST_SECRET_ALWAYS_PASS =
  "1x0000000000000000000000000000000AA";
/** Pairs with the always-fail dummy sitekey. */
export const TURNSTILE_TEST_SECRET_ALWAYS_FAIL =
  "2x0000000000000000000000000000000AA";

/** Dummy token issued by Cloudflare test sitekeys. */
export const TURNSTILE_TEST_DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

export type SignUpCaptchaFailure =
  | "not_configured"
  | "missing"
  | "failed"
  | "network";

export type SignUpCaptchaCheck =
  | { ok: true; token: string }
  | { ok: false; reason: SignUpCaptchaFailure };

export type SignUpAuthOptions = {
  captchaToken: string;
  emailRedirectTo?: string;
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

/** Server Turnstile secret, or null when unset / blank. Never send to the client. */
export function readTurnstileSecretKey(
  envValue: string | undefined = process.env.TURNSTILE_SECRET_KEY,
): string | null {
  return trimEnv(envValue);
}

export function parseCaptchaToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Sign-up is the only auth mode that requires a Turnstile token. */
export function authModeRequiresCaptcha(mode: string): boolean {
  return mode === "signup";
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

type SiteverifyBody = {
  success?: unknown;
};

/**
 * Verify a Turnstile token with Cloudflare. Missing site key or secret fails
 * closed (`not_configured`) — never skip the challenge.
 */
export async function verifySignUpCaptcha(input: {
  token: unknown;
  siteKey?: string | null;
  secretKey?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<SignUpCaptchaCheck> {
  const siteKey =
    input.siteKey === undefined ? readTurnstileSiteKey() : input.siteKey;
  const secretKey =
    input.secretKey === undefined ? readTurnstileSecretKey() : input.secretKey;

  if (!siteKey || !secretKey) {
    return { ok: false, reason: "not_configured" };
  }

  const token = parseCaptchaToken(input.token);
  if (!token) {
    return { ok: false, reason: "missing" };
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: token,
    });
    const response = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
    });
    if (!response.ok) {
      return { ok: false, reason: "network" };
    }
    const payload = (await response.json()) as SiteverifyBody;
    if (payload.success === true) {
      return { ok: true, token };
    }
    return { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "network" };
  }
}
