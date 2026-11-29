"use server";

import type { ActionResult } from "@/lib/errors";
import { redirectIfAccountDeleted } from "@/lib/bookings/account-deleted";

/**
 * Phase D booking server actions live here.
 *
 * When create/cancel (etc.) land, wrap every PostgREST/RPC result with
 * {@link redirectIfAccountDeleted} so `U0001` → `DB_ACCOUNT_DELETED` signs the
 * user out and redirects to `/auth` instead of leaving a live-looking UI (#82).
 *
 * Example:
 * ```ts
 * const result = await mapPostgrestError(...); // or handleDbSingle / RPC wrapper
 * return redirectIfAccountDeleted(result);
 * ```
 */
export async function finalizeBookingActionResult<T>(
  result: ActionResult<T>,
): Promise<ActionResult<T>> {
  return redirectIfAccountDeleted(result);
}
