"use client";

import {
  headerAccountCacheAfterFetchFailure,
  leftProfileEditPath,
  type HeaderAccountCache,
} from "@/lib/header-account-refresh";
import { createClient } from "@/lib/supabase/client";
import { useEffect, useState } from "react";

/**
 * Fetch the signed-in user's role and display name in one `profiles` query.
 * Pass `userId` from Header auth state so the row refetches after soft-nav
 * sign-in/sign-out (Header stays mounted). Pass `pathname` so leaving
 * `/profile/edit` still updates the top-bar name after a profile save.
 *
 * Cache is reset during render when `userId` changes (not in an effect) so
 * sign-out / A→B / A→null→A never paints a stale role, and we avoid
 * `react-hooks/set-state-in-effect`. A failed refresh keeps the previous
 * row for the same user so a transient error does not wipe name or role.
 */
export function useUserRole(
  userId: string | null | undefined,
  pathname?: string,
) {
  const [cache, setCache] = useState<HeaderAccountCache | null>(null);
  const [seenUserId, setSeenUserId] = useState(userId);
  const [seenPathname, setSeenPathname] = useState(pathname);
  const [editRefreshNonce, setEditRefreshNonce] = useState(0);

  if (userId !== seenUserId) {
    setSeenUserId(userId);
    setCache(null);
  }

  if (pathname !== seenPathname) {
    setSeenPathname(pathname);
    if (leftProfileEditPath(seenPathname, pathname)) {
      setEditRefreshNonce((nonce) => nonce + 1);
    }
  }

  useEffect(() => {
    if (!userId) {
      return;
    }

    let ignore = false;

    const fetchAccount = async () => {
      try {
        const supabase = createClient();
        const { data: profile, error } = await supabase
          .from("profiles")
          .select(`full_name, role_name:user_roles ( code )`)
          .eq("id", userId)
          .maybeSingle();

        if (ignore) return;

        if (error || !profile) {
          console.error("Failed to fetch header account:", error);
          setCache((prev) => headerAccountCacheAfterFetchFailure(prev, userId));
        } else {
          const fullName = (profile.full_name ?? "").trim();
          setCache({
            userId,
            // @ts-expect-error — types are loose because of the join; improve later with generated types
            roleName: profile.role_name?.code ?? null,
            fullName: fullName || null,
          });
        }
      } catch (error) {
        if (ignore) return;
        console.error("Failed to fetch header account:", error);
        setCache((prev) => headerAccountCacheAfterFetchFailure(prev, userId));
      }
    };

    void fetchAccount();

    return () => {
      ignore = true;
    };
  }, [userId, editRefreshNonce]);

  const matches = Boolean(userId) && cache?.userId === userId;
  const roleName = matches ? cache!.roleName : null;
  const fullName = matches ? cache!.fullName : null;
  const isLoading = Boolean(userId) && cache?.userId !== userId;

  return { roleName, fullName, isLoading };
}
