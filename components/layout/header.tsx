"use client";

import { signOutAction } from "@/app/actions/auth";
import { usePathname } from "@/i18n/navigation";
import { createClient } from "@/lib/supabase/client";
import { User } from "@supabase/supabase-js";
import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import SignInLink, { SignInLinkFallback } from "@/components/layout/SignInLink";
import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import { useUserRole } from "@/lib/hooks/use-user-role";
import { isParkOpsRole } from "@/lib/park-ops-role";
import { routes } from "@/lib/routes";
import { isSupportAdminRole } from "@/lib/support-admin-role";
import { unstable_rethrow } from "next/navigation";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { toast } from "sonner";
import LocaleSwitcher from "../LocaleSwitcher";
import ThemeToggle from "../ThemeToggle";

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

  const { roleName, isLoading: roleLoading } = useUserRole(user?.id);

  if (loading) {
    return (
      <header className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60">
        <div className="flex h-16 items-center justify-between">
          <Link href={routes.home()} className="flex items-center gap-3">
            <div className="relative h-10 w-40">
              <Image
                src="/logo.png"
                alt={tc("logoAlt")}
                fill
                className="object-contain"
                priority
              />
            </div>
          </Link>

          <div className="flex items-center gap-6">
            <ThemeToggle />
            <Skeleton className="h-9 w-28 rounded-full" />
          </div>
        </div>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60">
      <div className="flex h-16 items-center justify-between">
        {/* Logo */}
        <Link href={routes.home()} className="flex items-center gap-3">
          <div className="relative h-10 w-40 md:w-48">
            <Image
              src="/logo.png"
              alt={tc("logoAlt")}
              fill
              className="object-contain"
              priority
            />
          </div>
          <span className="text-xl font-bold text-primary hidden md:block">
            {tc("brand")}
          </span>
        </Link>

        {/* Right side: Theme + Auth */}
        <div className="flex items-center gap-4 md:gap-6">
          <ThemeToggle />

          <LocaleSwitcher />

          {user ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  className="relative h-10 w-10 rounded-full"
                >
                  <Avatar className="h-10 w-10">
                    <AvatarFallback className="bg-primary/10 text-primary">
                      {user.email?.[0]?.toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                </Button>
              </DropdownMenuTrigger>

              <DropdownMenuContent className="w-56" align="end">
                <DropdownMenuLabel>
                  <div className="flex flex-col space-y-1">
                    <p className="text-xs leading-none text-muted-foreground">
                      {user.email}
                    </p>
                  </div>
                </DropdownMenuLabel>

                <DropdownMenuSeparator />

                <DropdownMenuItem asChild>
                  <Link href={routes.profile()}>{tc("header.profile")}</Link>
                </DropdownMenuItem>

                <DropdownMenuItem asChild>
                  <Link href={routes.profileBookings()}>
                    {tc("header.myBookings")}
                  </Link>
                </DropdownMenuItem>

                {!roleLoading && roleName === USER_ROLE_PLATEFORMADMIN && (
                  <DropdownMenuItem asChild>
                    <Link href={routes.platformAdmin.root()}>
                      {tc("header.plateformAdminDashboard")}
                    </Link>
                  </DropdownMenuItem>
                )}

                {!roleLoading && isParkOpsRole(roleName) && (
                  <DropdownMenuItem asChild>
                    <Link href={routes.platformAdmin.campgrounds()}>
                      {tc("header.manageParks")}
                    </Link>
                  </DropdownMenuItem>
                )}

                {!roleLoading && isSupportAdminRole(roleName) && (
                  <DropdownMenuItem asChild>
                    <Link href={routes.platformAdmin.flaggedReviews()}>
                      {tc("header.flaggedReviews")}
                    </Link>
                  </DropdownMenuItem>
                )}

                <DropdownMenuSeparator />

                <DropdownMenuItem
                  className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                  disabled={isSigningOut}
                  onClick={handleSignOut}
                >
                  {t_auth("signOut")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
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
