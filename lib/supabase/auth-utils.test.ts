import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuthError } from "@supabase/supabase-js";
import { AuthErrorCode } from "../errors";
import { mapAuthError } from "./auth-utils";

describe("mapAuthError CAPTCHA", () => {
  it("maps GoTrue captcha_failed before the email-confirm verify match", () => {
    const error = new AuthError(
      "captcha protection: request disallowed (invalid-input-response)",
      400,
      "captcha_failed",
    );
    assert.equal(mapAuthError(error), AuthErrorCode.AUTH_CAPTCHA_FAILED);
  });

  it("maps a missing captcha_token message", () => {
    const error = new AuthError(
      "captcha protection: request disallowed (no captcha_token found)",
      400,
    );
    assert.equal(mapAuthError(error), AuthErrorCode.AUTH_CAPTCHA_FAILED);
  });
});

describe("mapAuthError password reset", () => {
  it("maps same_password to a dedicated code", () => {
    const error = new AuthError(
      "New password should be different from the old password.",
      422,
      "same_password",
    );
    assert.equal(mapAuthError(error), AuthErrorCode.AUTH_SAME_PASSWORD);
  });

  it("maps weak_password even when the message omits the word weak", () => {
    const error = new AuthError(
      "Password should contain at least one character of each: abc",
      422,
      "weak_password",
    );
    assert.equal(mapAuthError(error), AuthErrorCode.AUTH_WEAK_PASSWORD);
  });

  it("maps over_email_send_rate_limit from the GoTrue security-purpose copy", () => {
    const error = new AuthError(
      "For security purposes, you can only request this after 51 seconds.",
      429,
      "over_email_send_rate_limit",
    );
    assert.equal(mapAuthError(error), AuthErrorCode.AUTH_TOO_MANY_REQUESTS);
  });

  it("maps missing or expired recovery sessions", () => {
    assert.equal(
      mapAuthError(new AuthError("Session not found", 403, "session_not_found")),
      AuthErrorCode.AUTH_RESET_SESSION_REQUIRED,
    );
    assert.equal(
      mapAuthError(new AuthError("Session expired", 403, "session_expired")),
      AuthErrorCode.AUTH_RESET_SESSION_REQUIRED,
    );
  });
});

