"use client";

import { createClient } from "@/lib/supabase/client";
import { useEffect, useState } from "react";

/**
 * Display name for the top-bar account trigger. Same userId-reset pattern as
 * `useUserRole` so sign-out / account switch never paints a stale name.
 */
export function useHeaderProfile(userId: string | null | undefined) {
  const [cache, setCache] = useState<{
    userId: string;
    fullName: string | null;
  } | null>(null);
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

    const fetchProfile = async () => {
      const supabase = createClient();
      const { data: profile, error } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", userId)
        .maybeSingle();

      if (ignore) return;

      if (error || !profile) {
        setCache({ userId, fullName: null });
      } else {
        const fullName = (profile.full_name ?? "").trim();
        setCache({ userId, fullName: fullName || null });
      }
    };

    void fetchProfile();

    return () => {
      ignore = true;
    };
  }, [userId]);

  const fullName =
    userId && cache?.userId === userId ? cache.fullName : null;

  return { fullName };
}
