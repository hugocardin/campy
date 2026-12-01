"use client";

import { Button } from "@/components/ui/button";
import { buildSignInHref } from "@/lib/auth-redirect";
import { routes } from "@/lib/routes";
import { usePathname } from "@/i18n/navigation";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";

/** Sign In that returns to the current path + search after auth (D6). */
export default function SignInLink() {
  const t_auth = useTranslations("auth");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString();
  const href = buildSignInHref(pathname, search ? `?${search}` : "");

  return (
    <Button variant="default" size="sm" asChild>
      <Link href={href}>
        {t_auth("signIn")} / {t_auth("signUp")}
      </Link>
    </Button>
  );
}

/** SSR-safe fallback while search params resolve — plain /auth, no redirect. */
export function SignInLinkFallback() {
  const t_auth = useTranslations("auth");
  return (
    <Button variant="default" size="sm" asChild>
      <Link href={routes.auth()}>
        {t_auth("signIn")} / {t_auth("signUp")}
      </Link>
    </Button>
  );
}
