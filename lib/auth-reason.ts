import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";

export {
  AUTH_REASON_ACCOUNT_DELETED,
} from "@/lib/bookings/account-deleted-result";

/** Email confirm callback could not establish a session (PKCE / misconfig). */
export const AUTH_REASON_EMAIL_CONFIRM_FAILED = "email-confirm-failed" as const;

/** GoTrue reported an expired / already-used confirmation link. */
export const AUTH_REASON_EMAIL_LINK_EXPIRED = "email-link-expired" as const;

/** OAuth start or callback could not establish a session. */
export const AUTH_REASON_OAUTH_FAILED = "oauth-failed" as const;

/** Password-reset link expired, reused, or could not start a recovery session. */
export const AUTH_REASON_RESET_LINK_EXPIRED = "reset-link-expired" as const;

export type AuthNoticeReason =
  | typeof AUTH_REASON_ACCOUNT_DELETED
  | typeof AUTH_REASON_EMAIL_CONFIRM_FAILED
  | typeof AUTH_REASON_EMAIL_LINK_EXPIRED
  | typeof AUTH_REASON_OAUTH_FAILED
  | typeof AUTH_REASON_RESET_LINK_EXPIRED;

const AUTH_REASON_SET = new Set<string>([
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_EMAIL_LINK_EXPIRED,
  AUTH_REASON_OAUTH_FAILED,
  AUTH_REASON_RESET_LINK_EXPIRED,
]);

/**
 * Allow-listed `/auth?reason=` values. Unknown values are ignored (no raw query
 * text is ever treated as a message).
 */
export function parseAuthReason(
  value: string | string[] | undefined,
): AuthNoticeReason | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (AUTH_REASON_SET.has(trimmed)) {
    return trimmed as AuthNoticeReason;
  }
  return undefined;
}
