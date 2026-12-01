import { resolvePublicOrigin } from "@/lib/public-origin";

/**
 * Host for post-confirm redirects from `/auth/callback`.
 *
 * Prefer the host that served this request (session cookies were just set
 * there). Do **not** force `NEXT_PUBLIC_SITE_URL` here — that can bounce a
 * preview callback onto production and drop the new session.
 *
 * `x-forwarded-host` / `x-forwarded-proto` are only trustworthy when a reverse
 * proxy **overwrites** them (Vercel does). Self-hosted `next start` must sit
 * behind such a proxy; otherwise fall back to `requestOrigin`. Proto is
 * restricted to `http`/`https`. When only the host is forwarded, reuse the
 * request origin's protocol (default `https`).
 */
export function resolveAuthCallbackRedirectOrigin(input: {
  forwardedProto?: string | null;
  forwardedHost?: string | null;
  requestOrigin: string;
}): string {
  const host = rightmostForwardedValue(input.forwardedHost);
  if (!host) {
    return resolvePublicOrigin([input.requestOrigin]) ?? input.requestOrigin;
  }

  const proto =
    normalizeForwardedProto(input.forwardedProto) ??
    protoFromOrigin(input.requestOrigin) ??
    "https";

  return (
    resolvePublicOrigin([`${proto}://${host}`, input.requestOrigin]) ??
    input.requestOrigin
  );
}

/**
 * Proxies that overwrite (Vercel) send a single value. When a chain appends,
 * the leftmost entry can be client-supplied — prefer the rightmost hop.
 */
function rightmostForwardedValue(header?: string | null): string | null {
  if (!header) return null;
  const parts = header
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? (parts[parts.length - 1] ?? null) : null;
}

function normalizeForwardedProto(header?: string | null): string | null {
  const raw = rightmostForwardedValue(header)?.toLowerCase();
  if (raw === "http" || raw === "https") return raw;
  return null;
}

function protoFromOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.protocol.slice(0, -1);
    }
  } catch {
    // ignore
  }
  return null;
}
