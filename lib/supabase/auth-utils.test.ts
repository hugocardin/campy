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
