import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

export type SignedInProfileLiveStatus = "live" | "deleted" | "error";

/**
 * Live-profile gate after a session is issued.
 * Lookup errors fail closed so a transient read cannot skip the soft-delete check.
 */
export async function signedInProfileLiveStatus(
  supabase: SupabaseClient,
): Promise<SignedInProfileLiveStatus> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError || !user) {
    if (userError) {
      console.error("[auth] getUser failed before live-profile check", {
        message: userError.message,
        status: userError.status,
      });
    }
    return "error";
  }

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
    return "error";
  }

  return data?.deleted_at != null ? "deleted" : "live";
}

/** Clear a session on this device after a deleted or failed live-profile check. */
export async function signOutSoftDeletedSession(
  supabase: SupabaseClient,
): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) {
    console.error("[auth] signOut after live-profile check failed", {
      message: error.message,
      status: error.status,
    });
  }
}
