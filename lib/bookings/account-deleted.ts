import "server-only";

import { redirect } from "@/i18n/navigation";
import type { ActionResult } from "@/lib/errors";
import { isAccountDeletedResult } from "@/lib/bookings/account-deleted-result";
import { revalidateLocalizedPath } from "@/lib/revalidate-localized-path";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";
import { getLocale } from "next-intl/server";

export {
  AUTH_REASON_ACCOUNT_DELETED,
  isAccountDeletedResult,
} from "@/lib/bookings/account-deleted-result";

async function clearSupabaseAuthCookies(): Promise<void> {
  const store = await cookies();
  for (const cookie of store.getAll()) {
    if (cookie.name.startsWith("sb-")) {
      store.delete(cookie.name);
    }
  }
}

/**
 * Sign out the current session and redirect to `/auth?reason=account-deleted`.
 * Call when a booking (or other write) action returns `DB_ACCOUNT_DELETED`
 * so a stale JWT cannot keep driving a live-looking UI (#82).
 *
 * Uses `redirect()` which throws `NEXT_REDIRECT` — do not wrap callers in a
 * `try/catch` that swallows redirects.
 */
export async function signOutDeletedAccount(): Promise<never> {
  const supabase = await createClient();
  // auth-js usually resolves `{ error }`; wrap rejects so cookie fallback still runs.
  const { error } = await supabase.auth
    .signOut({ scope: "local" })
    .catch((e: unknown) => ({
      error: e instanceof Error ? e : new Error(String(e)),
    }));
  if (error) {
    console.error("[account-deleted] signOut failed; clearing sb-* cookies", {
      message: error.message,
      status: "status" in error ? error.status : undefined,
    });
    await clearSupabaseAuthCookies();
  }

  revalidateLocalizedPath("/", "layout");

  const locale = await getLocale();
  return redirect({
    href: routes.authAccountDeleted(),
    locale,
  });
}

/**
 * If `result` is `DB_ACCOUNT_DELETED`, sign out + redirect (never returns).
 * Otherwise return `result` unchanged for the caller to handle.
 *
 * Wire this at the end of Phase D booking server actions (create / cancel / …).
 * Import from this `server-only` module — do not re-export from a `"use server"`
 * file (that would expose a public POST endpoint).
 */
export async function redirectIfAccountDeleted<T>(
  result: ActionResult<T>,
): Promise<ActionResult<T>> {
  if (isAccountDeletedResult(result)) {
    return signOutDeletedAccount();
  }
  return result;
}
