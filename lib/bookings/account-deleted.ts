import "server-only";

import { redirect } from "@/i18n/navigation";
import type { ActionResult } from "@/lib/errors";
import { isAccountDeletedResult } from "@/lib/bookings/account-deleted-result";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { getLocale } from "next-intl/server";

export { isAccountDeletedResult } from "@/lib/bookings/account-deleted-result";

/**
 * Sign out the current session and redirect to `/auth`.
 * Call when a booking (or other write) action returns `DB_ACCOUNT_DELETED`
 * so a stale JWT cannot keep driving a live-looking UI (#82).
 */
export async function signOutDeletedAccount(): Promise<never> {
  const supabase = await createClient();
  // Best-effort local revoke; still redirect even if revoke fails.
  await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);

  revalidateLocalizedPath("/", "layout");

  const locale = await getLocale();
  return redirect({ href: routes.auth(), locale });
}

/**
 * If `result` is `DB_ACCOUNT_DELETED`, sign out + redirect (never returns).
 * Otherwise return `result` unchanged for the caller to handle.
 *
 * Wire this at the end of Phase D booking server actions (create / cancel / …).
 */
export async function redirectIfAccountDeleted<T>(
  result: ActionResult<T>,
): Promise<ActionResult<T>> {
  if (isAccountDeletedResult(result)) {
    return signOutDeletedAccount();
  }
  return result;
}
