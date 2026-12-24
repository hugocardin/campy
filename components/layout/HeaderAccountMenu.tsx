"use client";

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
import { Link, usePathname } from "@/i18n/navigation";
import { USER_ROLE_PLATEFORMADMIN } from "@/lib/constants";
import { getInitials } from "@/lib/person-initials";
import { isParkOpsRole } from "@/lib/park-ops-role";
import { routes } from "@/lib/routes";
import { createClient } from "@/lib/supabase/client";
import { isSupportAdminRole } from "@/lib/support-admin-role";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

type HeaderAccountMenuProps = {
  email: string | undefined;
  fullName: string | null;
  displayName: string;
  roleName: string | null;
  roleLoading: boolean;
  isSigningOut: boolean;
  onSignOut: () => void;
};

/** Signed-in account dropdown for the compact top bar. */
export default function HeaderAccountMenu({
  email,
  fullName,
  displayName,
  roleName,
  roleLoading,
  isSigningOut,
  onSignOut,
}: HeaderAccountMenuProps) {
  const tc = useTranslations("common");
  const tAuth = useTranslations("auth");
  const pathname = usePathname();
  const initials = getInitials(fullName, email);
  const [unreadMessages, setUnreadMessages] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();

    function refreshUnread() {
      void supabase
        .rpc("count_unread_my_message_threads")
        .then(({ data, error }) => {
          if (cancelled || error || typeof data !== "number") return;
          setUnreadMessages(data);
        });
    }

    refreshUnread();
    window.addEventListener("campy:messages-read", refreshUnread);
    return () => {
      cancelled = true;
      window.removeEventListener("campy:messages-read", refreshUnread);
    };
  }, [pathname]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="h-8 gap-1.5 rounded-full px-1.5 sm:pr-2"
          aria-label={
            unreadMessages > 0
              ? `${tc("header.accountMenu")}, ${tc("header.messagesUnread", { count: unreadMessages })}`
              : tc("header.accountMenu")
          }
        >
          <Avatar className="h-6 w-6">
            <AvatarFallback className="bg-primary text-[10px] font-semibold text-primary-foreground">
              {initials}
            </AvatarFallback>
          </Avatar>
          {displayName ? (
            <span className="hidden max-w-28 truncate text-sm font-medium sm:inline">
              {displayName}
            </span>
          ) : null}
          {unreadMessages > 0 ? (
            <span
              className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
            >
              <span aria-hidden="true">{unreadMessages}</span>
            </span>
          ) : null}
          <ChevronDown className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-56" align="end">
        <DropdownMenuLabel>
          <div className="flex min-w-0 flex-col space-y-1">
            {fullName ? (
              <p className="truncate text-sm font-medium leading-none">
                {fullName}
              </p>
            ) : null}
            {email ? (
              <p
                className={
                  fullName
                    ? "truncate text-xs leading-none text-muted-foreground"
                    : "truncate text-sm font-medium leading-none"
                }
              >
                {email}
              </p>
            ) : null}
          </div>
        </DropdownMenuLabel>

        <DropdownMenuSeparator />

        <DropdownMenuItem asChild>
          <Link href={routes.profile()}>{tc("header.profile")}</Link>
        </DropdownMenuItem>

        <DropdownMenuItem asChild>
          <Link href={routes.profileBookings()}>{tc("header.myBookings")}</Link>
        </DropdownMenuItem>

        <DropdownMenuItem asChild>
          <Link href={routes.profileMessages()} className="flex items-center justify-between gap-2">
            <span>{tc("header.messages")}</span>
            {unreadMessages > 0 ? (
              <span
                className="inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground"
              >
                <span aria-hidden="true">{unreadMessages}</span>
                <span className="sr-only">
                  {tc("header.messagesUnread", { count: unreadMessages })}
                </span>
              </span>
            ) : null}
          </Link>
        </DropdownMenuItem>

        <DropdownMenuItem asChild>
          <Link href={routes.profileBookmarks()}>
            {tc("header.savedCampgrounds")}
          </Link>
        </DropdownMenuItem>

        <DropdownMenuItem asChild>
          <Link href={routes.assistant()}>{tc("header.bookingAssistant")}</Link>
        </DropdownMenuItem>

        {!roleLoading && isParkOpsRole(roleName) && (
          <DropdownMenuItem asChild>
            <Link href={routes.platformAdmin.campgrounds()}>
              {tc("header.parkOpsDashboard")}
            </Link>
          </DropdownMenuItem>
        )}

        {!roleLoading && roleName === USER_ROLE_PLATEFORMADMIN && (
          <DropdownMenuItem asChild>
            <Link href={routes.platformAdmin.root()}>
              {tc("header.plateformAdminDashboard")}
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
          onClick={onSignOut}
        >
          {tAuth("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
