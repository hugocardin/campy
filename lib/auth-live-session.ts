import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * True when the signed-in user has `profiles.deleted_at` set.
 * Missing rows and read errors are treated as not deleted so a transient
 * profile miss does not lock a live guest out of sign-in; write RPCs still
 * refuse soft-deleted callers via `_campy_caller_is_live()`.
 */
export async function signedInProfileIsSoftDeleted(
  supabase: SupabaseClient,
): Promise<boolean> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return false;

  const { data, error } = await supabase
    .from("profiles")
    .select("deleted_at")
    .eq("id", user.id)
    .maybeSingle();

  if (error) {
    console.error("[auth] profiles.deleted_at lookup failed", {
      message: error.message,
      code: error.code,
    });
    return false;
  }

  return data?.deleted_at != null;
}

/** Clear a soft-deleted session on this device. */
export async function signOutSoftDeletedSession(
  supabase: SupabaseClient,
): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) {
    console.error("[auth] signOut after soft-delete failed", {
      message: error.message,
      status: error.status,
    });
  }
}
