"use client";

import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";

import { authAction, oauthSignInAction } from "@/app/actions/auth";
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
import Image from "next/image";
import {
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_EMAIL_LINK_EXPIRED,
  AUTH_REASON_OAUTH_FAILED,
  type AuthNoticeReason,
} from "@/lib/auth-reason";
import {
  isSafeOAuthAuthorizeUrl,
  OAUTH_PROVIDERS,
  type OAuthProvider,
} from "@/lib/auth-oauth";
import { translateErrorCode, withErrorReference } from "@/lib/errors";
import { Link } from "@/i18n/navigation";
import { routes } from "@/lib/routes";
import { AUTH_MODES, AuthMode } from "@/lib/types/auth";

type AuthFormProps = {
  redirectTo: string;
  /** Allow-listed `/auth?reason=` notice (account deleted / email confirm). */
  noticeReason?: AuthNoticeReason;
  /** Public Turnstile site key; null when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is unset. */
  turnstileSiteKey: string | null;
};

export default function AuthForm({
  redirectTo,
  noticeReason,
  turnstileSiteKey,
}: AuthFormProps) {
  const t_auth = useTranslations("auth");
  const tc = useTranslations("common");
  const t_errors = useTranslations("errors");
  const locale = useLocale();

  const [mode, setMode] = useState<AuthMode>(AUTH_MODES.SIGNIN);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorCodeRef = useRef<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [pendingOAuthProvider, setPendingOAuthProvider] =
    useState<OAuthProvider | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetNonce, setCaptchaResetNonce] = useState(0);
  const authBusy = isPending || pendingOAuthProvider !== null;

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
    if (authBusy) return;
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
      const result = await authAction(
        mode,
        email,
        password,
        redirectTo,
        captchaToken ?? undefined,
      );

      if (!result.success) {
        showAuthError(result.errorCode, result.details);
        resetCaptcha();
        return;
      }

      setEmail("");
      setPassword("");
      resetCaptcha();

      if (mode === AUTH_MODES.SIGNUP) {
        setMessage(t_auth("signupSuccess"));
      }
    });
  };

  const handleOAuth = (provider: OAuthProvider) => {
    if (authBusy) return;
    clearAuthError();
    setMessage(null);
    setPendingOAuthProvider(provider);
    void oauthSignInAction(provider, redirectTo)
      .then((result) => {
        if (!result.success) {
          setPendingOAuthProvider(null);
          showAuthError(result.errorCode, result.details);
          return;
        }
        if (!isSafeOAuthAuthorizeUrl(result.data.url)) {
          setPendingOAuthProvider(null);
          showAuthError("AUTH_UNKNOWN_AUTH_ERROR");
          return;
        }
        window.location.assign(result.data.url);
      })
      .catch(() => {
        setPendingOAuthProvider(null);
        showAuthError("AUTH_UNKNOWN_AUTH_ERROR");
      });
  };

  const toggleMode = () => {
    setMode((prev) =>
      prev === AUTH_MODES.SIGNIN ? AUTH_MODES.SIGNUP : AUTH_MODES.SIGNIN,
    );
    clearAuthError();
    setMessage(null);
    resetCaptcha();
  };

  const isSignin = mode === AUTH_MODES.SIGNIN;

  const title = isSignin ? t_auth("signInTitle") : t_auth("signUpTitle");
  const submitText = isSignin ? t_auth("signIn") : t_auth("signUp");
  const switchText = isSignin ? t_auth("noAccount") : t_auth("haveAccount");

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
            {t_auth("welcome")}
          </CardTitle>
          <CardDescription>{t_auth("subtitle")}</CardDescription>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="text-center text-lg font-medium">{title}</div>

            {/* Email */}
            <div className="space-y-2">
              <Label htmlFor="email">{t_auth("form.emailLabel")}</Label>
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t_auth("form.emailPlaceholder")}
                required
                autoComplete="email"
                disabled={authBusy}
              />
            </div>

            {/* Password */}
            <div className="space-y-2">
              <Label htmlFor="password">{t_auth("form.passwordLabel")}</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t_auth("form.passwordPlaceholder")}
                  required
                  minLength={8}
                  autoComplete={isSignin ? "current-password" : "new-password"}
                  disabled={authBusy}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  disabled={authBusy}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {!isSignin && (
                <p className="text-sm text-muted-foreground">
                  {t_auth("form.captchaLabel")}
                </p>
              )}
              {turnstileSiteKey ? (
                <TurnstileWidget
                  siteKey={turnstileSiteKey}
                  language={locale}
                  resetNonce={captchaResetNonce}
                  appearance={isSignin ? "interaction-only" : "always"}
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

            {noticeReason === AUTH_REASON_ACCOUNT_DELETED && !error && (
              <p className="text-sm text-destructive whitespace-pre-line">
                {t_errors("DB_ACCOUNT_DELETED")}
              </p>
            )}
            {noticeReason === AUTH_REASON_EMAIL_LINK_EXPIRED && !error && (
              <p className="text-sm text-destructive whitespace-pre-line">
                {t_auth("notices.emailLinkExpired")}
              </p>
            )}
            {noticeReason === AUTH_REASON_EMAIL_CONFIRM_FAILED && !error && (
              <p className="text-sm text-warning whitespace-pre-line">
                {t_auth("notices.emailConfirmFailed")}
              </p>
            )}
            {noticeReason === AUTH_REASON_OAUTH_FAILED && !error && (
              <p className="text-sm text-destructive whitespace-pre-line">
                {t_auth("notices.oauthFailed")}
              </p>
            )}
            {error && (
              <p className="text-sm text-destructive whitespace-pre-line">{error}</p>
            )}
            {message && (
              <p className="text-sm text-success">
                {message}
              </p>
            )}

            <Button type="submit" disabled={authBusy} className="w-full">
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isPending ? tc("processing") : submitText}
            </Button>

            {isSignin && (
              <div className="text-center text-sm">
                <Link
                  href={routes.authForgotPassword({ redirect: redirectTo })}
                  className="text-primary hover:underline font-medium"
                >
                  {t_auth("forgotPassword")}
                </Link>
              </div>
            )}

            <div className="text-center text-sm">
              <button
                type="button"
                onClick={toggleMode}
                disabled={authBusy}
                className="text-primary hover:underline font-medium disabled:opacity-50"
              >
                {switchText}
              </button>
            </div>
          </form>

          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <span className="w-full border-t" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-card px-2 text-muted-foreground">
                {t_auth("oauth.orContinueWith")}
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {OAUTH_PROVIDERS.map((provider) => (
              <Button
                key={provider}
                type="button"
                variant="outline"
                disabled={authBusy}
                className="w-full"
                onClick={() => handleOAuth(provider)}
              >
                {pendingOAuthProvider === provider && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                {pendingOAuthProvider === provider
                  ? tc("processing")
                  : provider === "google"
                    ? t_auth("oauth.continueGoogle")
                    : t_auth("oauth.continueFacebook")}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
