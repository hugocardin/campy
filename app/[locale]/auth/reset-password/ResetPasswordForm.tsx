"use client";

import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Image from "next/image";
import { useRef, useState, useTransition } from "react";

import { updatePasswordAction } from "@/app/actions/auth";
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
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { routes } from "@/lib/routes";

type ResetPasswordFormProps = {
  redirectTo: string;
  hasSession: boolean;
  turnstileSiteKey: string | null;
};

export default function ResetPasswordForm({
  redirectTo,
  hasSession,
  turnstileSiteKey,
}: ResetPasswordFormProps) {
  const t_auth = useTranslations("auth");
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const locale = useLocale();

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorCodeRef = useRef<string | null>(null);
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

    if (!hasSession) {
      showAuthError("AUTH_RESET_SESSION_REQUIRED");
      return;
    }
    if (password !== confirmPassword) {
      showAuthError("AUTH_PASSWORD_MISMATCH");
      return;
    }
    if (!turnstileSiteKey) {
      showAuthError("AUTH_CAPTCHA_NOT_CONFIGURED");
      return;
    }
    if (!captchaToken) {
      showAuthError("AUTH_CAPTCHA_REQUIRED");
      return;
    }

    startTransition(async () => {
      const result = await updatePasswordAction(
        password,
        confirmPassword,
        redirectTo,
        captchaToken ?? undefined,
      );

      if (!result.success) {
        showAuthError(result.errorCode, result.details);
        resetCaptcha();
      }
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
            {t_auth("ResetPasswordPage.title")}
          </CardTitle>
          <CardDescription>
            {t_auth("ResetPasswordPage.description")}
          </CardDescription>
        </CardHeader>

        <CardContent>
          {!hasSession ? (
            <div className="space-y-6">
              <p className="text-sm text-destructive whitespace-pre-line">
                {t_auth("notices.resetSessionMissing")}
              </p>
              <div className="text-center text-sm">
                <Link
                  href={routes.authForgotPassword({ redirect: redirectTo })}
                  className="text-primary hover:underline font-medium"
                >
                  {t_auth("forgotPassword")}
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-2">
                <Label htmlFor="new-password">
                  {t_auth("form.newPasswordLabel")}
                </Label>
                <div className="relative">
                  <Input
                    id="new-password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t_auth("form.passwordPlaceholder")}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    disabled={isPending}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    disabled={isPending}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="confirm-password">
                  {t_auth("form.confirmPasswordLabel")}
                </Label>
                <Input
                  id="confirm-password"
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t_auth("form.passwordPlaceholder")}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  disabled={isPending}
                />
              </div>

              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  {t_auth("form.captchaNewPasswordLabel")}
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

              {error && (
                <p className="text-sm text-destructive whitespace-pre-line">
                  {error}
                </p>
              )}

              <Button type="submit" disabled={isPending} className="w-full">
                {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {isPending
                  ? tc("processing")
                  : t_auth("ResetPasswordPage.submit")}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
