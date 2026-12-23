import { redirect } from "@/i18n/navigation";
import { parseAuthReason } from "@/lib/auth-reason";
import { readTurnstileSiteKey } from "@/lib/auth-captcha";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { createClient } from "@/lib/supabase/server";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import { getLocale } from "next-intl/server";
import AuthForm from "./AuthForm";

const PAGE_NAMESPACE = "auth.AuthPage" as const;

export const generateMetadata = () => generatePageMetadata(PAGE_NAMESPACE, routes.auth());

export default async function AuthPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const search = await searchParams;
  const redirectTo = toSafeInternalHref(
    typeof search.redirect === "string" ? search.redirect : undefined,
  );
  const noticeReason = parseAuthReason(search.reason);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Live sessions always leave auth (ignore crafted/stale ?reason=).
  // Soft-deleted guests land here only after signOutDeletedAccount cleared the session.
  if (user) {
    const locale = await getLocale();
    return redirect({ href: redirectTo, locale });
  }

  return (
    <AuthForm
      redirectTo={redirectTo}
      noticeReason={noticeReason}
      turnstileSiteKey={readTurnstileSiteKey()}
    />
  );
}
