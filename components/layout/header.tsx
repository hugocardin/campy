"use client";

import { signOutAction } from "@/app/actions/auth";
import { usePathname } from "@/i18n/navigation";
import { createClient } from "@/lib/supabase/client";
import { User } from "@supabase/supabase-js";
import { useEffect, useRef, useState, useTransition } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import HeaderAccountMenu from "@/components/layout/HeaderAccountMenu";
import NotificationBell from "@/components/notifications/NotificationBell";
import HeaderBrand from "@/components/layout/HeaderBrand";
import SignInLink, { SignInLinkFallback } from "@/components/layout/SignInLink";
import { headerDisplayName } from "@/lib/header-display-name";
import { useUserRole } from "@/lib/hooks/use-user-role";
import { unstable_rethrow } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { toast } from "sonner";
import CurrencySwitcher from "./CurrencySwitcher";
import LocaleSwitcher from "../LocaleSwitcher";
import ThemeToggle from "../ThemeToggle";

const TOP_BAR_CLASS =
  "sticky top-0 z-50 w-full border-b border-border bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60";

const TOP_BAR_ROW_CLASS =
  "flex h-12 items-center justify-between gap-1.5 px-2 sm:gap-3 sm:px-4";

export default function Header() {
  const tc = useTranslations("common");
  const t_auth = useTranslations("auth");
  const pathname = usePathname();

  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSigningOut, startSignOut] = useTransition();
  const supabase = createClient();
  // Monotonic id so a late getSession / auth event cannot overwrite a newer one.
  const authSyncId = useRef(0);

  const applyUser = (next: User | null, syncId: number) => {
    if (syncId !== authSyncId.current) return;
    setUser(next);
    setLoading(false);
  };

  useEffect(() => {
    // Display-only source of truth: session + auth events (no network getUser).
    // INITIAL_SESSION fires on subscribe and covers the first paint.
    const { data: authListener } = supabase.auth.onAuthStateChange(
      (_, session) => {
        applyUser(session?.user ?? null, ++authSyncId.current);
      },
    );

    return () => {
      authSyncId.current += 1;
      authListener.subscription.unsubscribe();
    };
  }, [supabase]);

  useEffect(() => {
    // After server-action auth soft-navigates, sync from local session cookies
    // without re-subscribing the auth listener or hitting Auth over the network.
    const syncId = ++authSyncId.current;

    void supabase.auth
      .getSession()
      .then(({ data }) => {
        applyUser(data.session?.user ?? null, syncId);
      })
      .catch(() => {
        // Storage/cookie parse failures: treat as signed out for this sync.
        applyUser(null, syncId);
      });
  }, [supabase, pathname]);

  const handleSignOut = () => {
    startSignOut(async () => {
      // Revoke while cookies still exist, then always clear local session.
      // redirect()/notFound throw — unstable_rethrow lets the router handle them.
      // Never return/throw from finally: that cancels a pending NEXT_REDIRECT
      // (ESLint no-unsafe-finally).
      let revokeFailed = false;
      try {
        await signOutAction();
      } catch (error) {
        unstable_rethrow(error);
        revokeFailed = true;
      } finally {
        let localCleared = false;
        try {
          const { error } = await supabase.auth.signOut({ scope: "local" });
          if (error) {
            console.error("Local sign-out failed:", error);
          } else {
            localCleared = true;
            authSyncId.current += 1;
            setUser(null);
            setLoading(false);
          }
        } catch (localError) {
          console.error("Local sign-out threw:", localError);
        }

        // One toast max: local-clear failure is the more accurate message when
        // both fail (partial-revoke copy claims this device is signed out).
        if (!localCleared) {
          toast.error(t_auth("errors.signOutLocalClearFailed"));
        } else if (revokeFailed) {
          toast.error(t_auth("errors.signOutPartialRevoke"));
        }
      }
    });
  };

  const {
    roleName,
    fullName,
    isLoading: accountLoading,
  } = useUserRole(user?.id, pathname);
  const displayName = accountLoading
    ? ""
    : headerDisplayName(fullName, user?.email);

  if (loading) {
    return (
      <header className={TOP_BAR_CLASS}>
        <div className={TOP_BAR_ROW_CLASS}>
          <HeaderBrand brand={tc("brand")} />
          <div className="flex items-center gap-1 sm:gap-2">
            <ThemeToggle />
            <CurrencySwitcher />
            <LocaleSwitcher />
            <Skeleton className="h-8 w-8 rounded-full sm:w-24" />
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className={TOP_BAR_CLASS}>
      <div className={TOP_BAR_ROW_CLASS}>
        <HeaderBrand brand={tc("brand")} />

        <div className="flex items-center gap-1 sm:gap-2">
          <ThemeToggle />
          <CurrencySwitcher />
          <LocaleSwitcher />

          {user && accountLoading ? (
            <Skeleton className="h-8 w-8 rounded-full sm:w-24" />
          ) : user ? (
            <>
              <NotificationBell />
              <HeaderAccountMenu
                email={user.email}
                fullName={fullName}
                displayName={displayName}
                roleName={roleName}
                roleLoading={accountLoading}
                isSigningOut={isSigningOut}
                onSignOut={handleSignOut}
              />
            </>
          ) : (
            <Suspense fallback={<SignInLinkFallback />}>
              <SignInLink />
            </Suspense>
          )}
        </div>
      </div>
    </header>
  );
}
