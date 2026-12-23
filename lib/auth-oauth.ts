export const OAUTH_PROVIDERS = ["google", "facebook"] as const;

export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

const OAUTH_PROVIDER_SET = new Set<string>(OAUTH_PROVIDERS);

/** Allow-listed OAuth provider names for B7 sign-in. */
export function parseOAuthProvider(
  value: string | null | undefined,
): OAuthProvider | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (!OAUTH_PROVIDER_SET.has(trimmed)) return null;
  return trimmed as OAuthProvider;
}

/** Query flag on OAuth `redirectTo` so the callback can pick OAuth failure copy. */
export const AUTH_CALLBACK_FLOW_OAUTH = "oauth" as const;

export function isOAuthCallbackFlow(
  value: string | null | undefined,
): boolean {
  return (value ?? "").trim().toLowerCase() === AUTH_CALLBACK_FLOW_OAUTH;
}

function expectedSupabaseOrigin(
  supabaseUrl: string | null | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): string | null {
  if (typeof supabaseUrl !== "string" || supabaseUrl.trim().length === 0) {
    return null;
  }
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Browser redirect after `signInWithOAuth`. Must be this project's
 * `/auth/v1/authorize` URL — not an arbitrary http(s) target.
 */
export function isSafeOAuthAuthorizeUrl(
  value: string | null | undefined,
  supabaseUrl: string | null | undefined = process.env.NEXT_PUBLIC_SUPABASE_URL,
): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  const expectedOrigin = expectedSupabaseOrigin(supabaseUrl);
  if (!expectedOrigin) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (url.origin !== expectedOrigin) return false;
    return url.pathname.startsWith("/auth/v1/authorize");
  } catch {
    return false;
  }
}

export type OAuthProviderAvailability = "enabled" | "disabled" | "error";

/**
 * Read GoTrue `/auth/v1/settings` (`external[provider] === true`).
 * Read-only: does not create an `auth.flow_state` row.
 */
export function classifyOAuthProviderAvailability(input: {
  ok: boolean;
  external?: Record<string, unknown> | null;
  provider: OAuthProvider;
}): OAuthProviderAvailability {
  if (!input.ok || !input.external || typeof input.external !== "object") {
    return "error";
  }
  return input.external[input.provider] === true ? "enabled" : "disabled";
}
