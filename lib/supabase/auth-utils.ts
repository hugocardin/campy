import { AuthError } from "@supabase/supabase-js";
import { AuthErrorCode, AuthErrorCodeType } from "../errors";

export function mapAuthError(error: AuthError): AuthErrorCodeType {
  const code = error.code;
  const message = error.message?.toLowerCase() || "";

  // ── Common Supabase Auth error patterns ────────────────────────
  if (
    code === "invalid_credentials" ||
    message.includes("invalid login credentials")
  ) {
    return AuthErrorCode.AUTH_INVALID_CREDENTIALS;
  }

  if (
    code === "user_already_registered" ||
    message.includes("already registered")
  ) {
    return AuthErrorCode.AUTH_EMAIL_ALREADY_EXISTS;
  }

  if (
    code === "same_password" ||
    message.includes("different from the old password") ||
    message.includes("should be different from the old password")
  ) {
    return AuthErrorCode.AUTH_SAME_PASSWORD;
  }

  if (
    code === "weak_password" ||
    (message.includes("password") && message.includes("weak"))
  ) {
    return AuthErrorCode.AUTH_WEAK_PASSWORD;
  }

  // Before the email-confirm "verify" match: GoTrue CAPTCHA copy mentions
  // verification and would otherwise look like an unconfirmed email.
  if (
    code === "captcha_failed" ||
    message.includes("captcha") ||
    message.includes("captcha_token")
  ) {
    return AuthErrorCode.AUTH_CAPTCHA_FAILED;
  }

  if (message.includes("confirmed") || message.includes("verify")) {
    return AuthErrorCode.AUTH_EMAIL_NOT_CONFIRMED;
  }

  if (
    code === "too_many_requests" ||
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    message.includes("rate limit") ||
    message.includes("only request this after")
  ) {
    return AuthErrorCode.AUTH_TOO_MANY_REQUESTS;
  }

  if (
    code === "session_not_found" ||
    code === "session_expired" ||
    code === "refresh_token_not_found" ||
    code === "bad_jwt" ||
    message.includes("session not found") ||
    message.includes("session expired") ||
    message.includes("auth session missing")
  ) {
    return AuthErrorCode.AUTH_RESET_SESSION_REQUIRED;
  }

  if (
    code === "user_banned" ||
    message.includes("banned") ||
    message.includes("user is banned")
  ) {
    return AuthErrorCode.AUTH_ACCOUNT_DELETED;
  }

  if (message.includes("email")) {
    return AuthErrorCode.AUTH_INVALID_EMAIL;
  }

  // Network / timeout / offline
  if (
    message.includes("network") ||
    message.includes("timeout") ||
    message.includes("fetch")
  ) {
    return AuthErrorCode.AUTH_NETWORK_ERROR;
  }

  // Catch-all
  console.warn("Unhandled auth error:", { code, message: error.message });

  return AuthErrorCode.AUTH_UNKNOWN_AUTH_ERROR;
}
