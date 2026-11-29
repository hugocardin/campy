import type { ActionResult } from "@/lib/errors";
import { DbErrorCode } from "@/lib/errors";

/** Allow-listed auth `?reason=` value for soft-deleted account redirects. */
export const AUTH_REASON_ACCOUNT_DELETED = "account-deleted" as const;

/**
 * True when a failed action maps to a soft-deleted account (U0001 →
 * `DB_ACCOUNT_DELETED`). Pure — safe for unit tests without server imports.
 */
export function isAccountDeletedResult(
  result: ActionResult<unknown>,
): boolean {
  return (
    result.success === false &&
    result.errorCode === DbErrorCode.DB_ACCOUNT_DELETED
  );
}
