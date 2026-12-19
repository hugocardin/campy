"use client";

import { createClient } from "@/lib/supabase/client";
import { useEffect, useState } from "react";

type HeaderAccountCache = {
  userId: string;
  roleName: string | null;
  fullName: string | null;
};

/**
 * Fetch the signed-in user's role and display name in one `profiles` query.
 * Pass `userId` from Header auth state so the row refetches after soft-nav
 * sign-in/sign-out (Header stays mounted). Pass `refreshKey` (pathname) so a
 * profile edit that redirects still updates the top-bar name.
 *
 * Cache is reset during render when `userId` changes (not in an effect) so
 * sign-out / A→B / A→null→A never paints a stale role, and we avoid
 * `react-hooks/set-state-in-effect`. Pathname refreshes keep the previous
 * cache until the new row arrives so the account trigger does not flicker.
 */
export function useUserRole(
  userId: string | null | undefined,
  refreshKey?: string,
) {
  const [cache, setCache] = useState<HeaderAccountCache | null>(null);
  const [seenUserId, setSeenUserId] = useState(userId);

  if (userId !== seenUserId) {
    setSeenUserId(userId);
    setCache(null);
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
          setCache({ userId, roleName: null, fullName: null });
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
        setCache({ userId, roleName: null, fullName: null });
      }
    };

    void fetchAccount();

    return () => {
      ignore = true;
    };
  }, [userId, refreshKey]);

  const matches = Boolean(userId) && cache?.userId === userId;
  const roleName = matches ? cache!.roleName : null;
  const fullName = matches ? cache!.fullName : null;
  const isLoading = Boolean(userId) && cache?.userId !== userId;

  return { roleName, fullName, isLoading };
}
