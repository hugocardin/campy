import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AuthError } from "@supabase/supabase-js";
import { AuthErrorCode } from "../errors";
import {
  mapAuthError,
  mapPasswordUpdateError,
  readGoTrueErrorCode,
  readGoTrueErrorMessage,
} from "./auth-utils";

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

  it("maps a GoTrue body with numeric status and string same_password code", () => {
    const payload = {
      code: 422,
      error_code: "same_password",
      msg: "New password should be different from the old password.",
    };
    assert.equal(readGoTrueErrorCode(payload), "same_password");
    const error = new AuthError(
      readGoTrueErrorMessage(payload, 422),
      422,
      readGoTrueErrorCode(payload),
    );
    assert.equal(
      mapPasswordUpdateError(error),
      AuthErrorCode.AUTH_SAME_PASSWORD,
    );
  });

  it("does not treat a numeric GoTrue status as the machine error code", () => {
    assert.equal(
      readGoTrueErrorCode({ code: 422, error_code: "weak_password" }),
      "weak_password",
    );
  });
});

describe("mapPasswordUpdateError session handling", () => {
  it("maps missing or expired recovery sessions on the password-update path", () => {
    assert.equal(
      mapPasswordUpdateError(
        new AuthError("Session not found", 403, "session_not_found"),
      ),
      AuthErrorCode.AUTH_RESET_SESSION_REQUIRED,
    );
    assert.equal(
      mapPasswordUpdateError(
        new AuthError("Session expired", 403, "session_expired"),
      ),
      AuthErrorCode.AUTH_RESET_SESSION_REQUIRED,
    );
  });

  it("does not map generic session codes through shared mapAuthError", () => {
    assert.notEqual(
      mapAuthError(new AuthError("Session not found", 403, "session_not_found")),
      AuthErrorCode.AUTH_RESET_SESSION_REQUIRED,
    );
    assert.notEqual(
      mapAuthError(new AuthError("Auth session missing!", 401, "session_not_found")),
      AuthErrorCode.AUTH_RESET_SESSION_REQUIRED,
    );
  });
});
