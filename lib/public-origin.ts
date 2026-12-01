/**
 * First usable http(s) origin from candidates (trimmed, optional bare host → https).
 * Returns null when none parse — callers must not throw into sign-up.
 */
export function resolvePublicOrigin(
  candidates: Array<string | null | undefined>,
): string | null {
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    try {
      const url = new URL(withProtocol);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      if (!url.hostname) continue;
      return url.origin;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Configured public origin from `NEXT_PUBLIC_SITE_URL` only.
 * Does **not** fall back to the `localhost:3000` constant — missing env → null
 * so production never silently redirects confirmations to localhost.
 */
export function configuredSiteOrigin(
  envValue: string | undefined = process.env.NEXT_PUBLIC_SITE_URL,
): string | null {
  return resolvePublicOrigin([envValue]);
}
