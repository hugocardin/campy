import { resolvePublicOrigin } from "@/lib/public-origin";

/**
 * Host for post-confirm redirects from `/auth/callback`.
 *
 * Prefer the host that served this request (session cookies were just set
 * there). Do **not** force `NEXT_PUBLIC_SITE_URL` here — that can bounce a
 * preview callback onto production and drop the new session.
 */
export function resolveAuthCallbackRedirectOrigin(input: {
  forwardedProto?: string | null;
  forwardedHost?: string | null;
  requestOrigin: string;
}): string {
  const forwarded =
    input.forwardedHost && input.forwardedProto
      ? `${input.forwardedProto.split(",")[0]!.trim()}://${input.forwardedHost.split(",")[0]!.trim()}`
      : null;
  return (
    resolvePublicOrigin([forwarded, input.requestOrigin]) ?? input.requestOrigin
  );
}
