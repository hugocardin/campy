import { parseAuthReason } from "@/lib/auth-reason";
import { readTurnstileSiteKey } from "@/lib/auth-captcha";
import { toSafeInternalHref } from "@/lib/safe-internal-href";
import { routes } from "@/lib/routes";
import { generatePageMetadata } from "@/lib/page-metadata";
import ForgotPasswordForm from "./ForgotPasswordForm";

const PAGE_NAMESPACE = "auth.ForgotPasswordPage" as const;

export const generateMetadata = () =>
  generatePageMetadata(PAGE_NAMESPACE, routes.authForgotPassword());

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const search = await searchParams;
  const redirectTo = toSafeInternalHref(
    typeof search.redirect === "string" ? search.redirect : undefined,
  );
  const noticeReason = parseAuthReason(search.reason);

  return (
    <ForgotPasswordForm
      redirectTo={redirectTo}
      noticeReason={noticeReason}
      turnstileSiteKey={readTurnstileSiteKey()}
    />
  );
}
