import { SITE_URL } from "@/lib/constants";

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

/** Site origin for auth emails / callback redirects (`NEXT_PUBLIC_SITE_URL`). */
export function configuredSiteOrigin(): string | null {
  return resolvePublicOrigin([SITE_URL, process.env.NEXT_PUBLIC_SITE_URL]);
}
