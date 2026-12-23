"use client";

import { Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Image from "next/image";
import { useRef, useState, useTransition } from "react";

import { requestPasswordResetAction } from "@/app/actions/auth";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Link } from "@/i18n/navigation";
import {
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_RESET_LINK_EXPIRED,
  type AuthNoticeReason,
} from "@/lib/auth-reason";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { routes } from "@/lib/routes";

type ForgotPasswordFormProps = {
  redirectTo: string;
  noticeReason?: AuthNoticeReason;
  turnstileSiteKey: string | null;
};

export default function ForgotPasswordForm({
  redirectTo,
  noticeReason,
  turnstileSiteKey,
}: ForgotPasswordFormProps) {
  const t_auth = useTranslations("auth");
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const locale = useLocale();

  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorCodeRef = useRef<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetNonce, setCaptchaResetNonce] = useState(0);

  const clearAuthError = () => {
    errorCodeRef.current = null;
    setError(null);
  };

  const showAuthError = (
    code: string | undefined,
    details?: Parameters<typeof translateErrorCode>[3],
  ) => {
    errorCodeRef.current = code ?? null;
    setError(
      withErrorReference(
        translateErrorCode(code, t_errors, tc("error"), details),
        details,
        (errorId) => tc("errorReference", { errorId }),
      ),
    );
  };

  const resetCaptcha = () => {
    setCaptchaToken(null);
    setCaptchaResetNonce((n) => n + 1);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPending) return;
    clearAuthError();
    setMessage(null);

    if (!turnstileSiteKey) {
      showAuthError("AUTH_CAPTCHA_NOT_CONFIGURED");
      return;
    }
    if (!captchaToken) {
      showAuthError("AUTH_CAPTCHA_REQUIRED");
      return;
    }

    startTransition(async () => {
      const result = await requestPasswordResetAction(
        email,
        redirectTo,
        captchaToken ?? undefined,
      );

      if (!result.success) {
        showAuthError(result.errorCode, result.details);
        resetCaptcha();
        return;
      }

      setMessage(t_auth("ForgotPasswordPage.success"));
      resetCaptcha();
    });
  };

  return (
    <div className="flex flex-1 items-center justify-center bg-background px-4 py-12 sm:px-6 lg:px-8">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-4 text-center">
          <div className="flex justify-center">
            <Image
              src="/logo.png"
              alt={tc("logoAlt")}
              width={140}
              height={48}
              priority
              className="h-12 w-auto"
            />
          </div>
          <CardTitle className="text-3xl font-bold tracking-tight">
            {t_auth("ForgotPasswordPage.title")}
          </CardTitle>
          <CardDescription>
            {t_auth("ForgotPasswordPage.description")}
          </CardDescription>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="reset-email">{t_auth("form.emailLabel")}</Label>
              <Input
                id="reset-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t_auth("form.emailPlaceholder")}
                required
                autoComplete="email"
                disabled={isPending}
              />
            </div>

            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                {t_auth("form.captchaResetLabel")}
              </p>
              {turnstileSiteKey ? (
                <TurnstileWidget
                  siteKey={turnstileSiteKey}
                  language={locale}
                  resetNonce={captchaResetNonce}
                  appearance="always"
                  onToken={(token) => {
                    setCaptchaToken(token);
                    const code = errorCodeRef.current;
                    if (
                      token &&
                      (code === "AUTH_CAPTCHA_REQUIRED" ||
                        code === "AUTH_CAPTCHA_FAILED")
                    ) {
                      clearAuthError();
                    }
                  }}
                  onError={() => showAuthError("AUTH_CAPTCHA_FAILED")}
                />
              ) : (
                <p className="text-sm text-destructive">
                  {t_errors("AUTH_CAPTCHA_NOT_CONFIGURED")}
                </p>
              )}
            </div>

            {noticeReason === AUTH_REASON_ACCOUNT_DELETED && !error && !message && (
              <p className="text-sm text-destructive whitespace-pre-line">
                {t_errors("DB_ACCOUNT_DELETED")}
              </p>
            )}
            {noticeReason === AUTH_REASON_RESET_LINK_EXPIRED && !error && !message && (
              <p className="text-sm text-destructive whitespace-pre-line">
                {t_auth("notices.resetLinkExpired")}
              </p>
            )}
            {error && (
              <p className="text-sm text-destructive whitespace-pre-line">{error}</p>
            )}
            {message && <p className="text-sm text-success">{message}</p>}

            <Button type="submit" disabled={isPending} className="w-full">
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isPending ? tc("processing") : t_auth("ForgotPasswordPage.submit")}
            </Button>

            <div className="text-center text-sm">
              <Link
                href={routes.auth({ redirect: redirectTo })}
                className="text-primary hover:underline font-medium"
              >
                {t_auth("backToSignIn")}
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
