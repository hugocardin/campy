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

/**
 * Browser redirect after `signInWithOAuth`. Only http(s) authorize URLs —
 * never javascript: or a relative path.
 */
export function isSafeOAuthAuthorizeUrl(value: string | null | undefined): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export type OAuthAuthorizeProbe = "redirect" | "provider-disabled" | "failed";

/**
 * Classify a GoTrue `/authorize` probe. A 3xx means the provider start URL is
 * live. `validation_failed` / "provider is not enabled" stays on the auth page
 * instead of sending the guest to raw JSON.
 */
export function classifyOAuthAuthorizeProbe(input: {
  status: number;
  errorCode?: string | null;
  message?: string | null;
}): OAuthAuthorizeProbe {
  if (input.status >= 300 && input.status < 400) return "redirect";
  const code = (input.errorCode ?? "").trim().toLowerCase();
  const message = (input.message ?? "").trim().toLowerCase();
  if (
    code === "validation_failed" ||
    message.includes("provider is not enabled") ||
    message.includes("unsupported provider")
  ) {
    return "provider-disabled";
  }
  return "failed";
}
