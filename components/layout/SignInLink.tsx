"use client";

import { Button } from "@/components/ui/button";
import { Link, usePathname } from "@/i18n/navigation";
import { buildSignInHref } from "@/lib/auth-redirect";
import { routes } from "@/lib/routes";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

/** Sign In that returns to the current path + search after auth (D6). */
export default function SignInLink() {
  const t_auth = useTranslations("auth");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const href = buildSignInHref(pathname, search ? `?${search}` : "");

  return (
    <Button
      variant="default"
      size="sm"
      className="px-1.5 text-[11px] sm:px-3 sm:text-xs"
      asChild
    >
      <Link
        href={href}
        aria-label={`${t_auth("signIn")} / ${t_auth("signUp")}`}
      >
        <span>
          {t_auth("signIn")}
          <span className="hidden sm:inline"> / {t_auth("signUp")}</span>
        </span>
      </Link>
    </Button>
  );
}

/** SSR-safe fallback while search params resolve — plain /auth, no redirect. */
export function SignInLinkFallback() {
  const t_auth = useTranslations("auth");
  return (
    <Button
      variant="default"
      size="sm"
      className="px-1.5 text-[11px] sm:px-3 sm:text-xs"
      asChild
    >
      <Link
        href={routes.auth()}
        aria-label={`${t_auth("signIn")} / ${t_auth("signUp")}`}
      >
        <span>
          {t_auth("signIn")}
          <span className="hidden sm:inline"> / {t_auth("signUp")}</span>
        </span>
      </Link>
    </Button>
  );
}
