import { readTurnstileSiteKey } from "@/lib/auth-captcha";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { createClient } from "@/lib/supabase/server";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import ResetPasswordForm from "./ResetPasswordForm";

const PAGE_NAMESPACE = "auth.ResetPasswordPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.authResetPassword());

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const search = await searchParams;
  const redirectTo = toSafeInternalHref(
    typeof search.redirect === "string" ? search.redirect : undefined,
  );

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return (
    <ResetPasswordForm
      redirectTo={redirectTo}
      hasSession={Boolean(user)}
      turnstileSiteKey={readTurnstileSiteKey()}
    />
  );
}
