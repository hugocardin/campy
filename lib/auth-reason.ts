import { AUTH_REASON_ACCOUNT_DELETED } from "@/lib/bookings/account-deleted-result";

/**
 * Allow-listed `/auth?reason=` values. Unknown values are ignored (no raw query
 * text is ever treated as a message).
 */
export function parseAuthReason(
  value: string | string[] | undefined,
): typeof AUTH_REASON_ACCOUNT_DELETED | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === AUTH_REASON_ACCOUNT_DELETED) {
    return AUTH_REASON_ACCOUNT_DELETED;
  }
  return undefined;
}
