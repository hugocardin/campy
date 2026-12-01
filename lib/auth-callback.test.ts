import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authCallbackFailureReason,
  buildAuthCallbackFallbackHref,
  buildLocalizedAuthTarget,
  parseEmailConfirmOtpType,
  resolveAuthCallbackLocale,
} from "./auth-callback";
import {
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_EMAIL_LINK_EXPIRED,
} from "./auth-reason";
import { routes } from "./routes";

describe("resolveAuthCallbackLocale", () => {
  it("prefers query locale over cookie and Accept-Language", () => {
    assert.equal(
      resolveAuthCallbackLocale({
        queryLocale: "fr-CA",
        cookieLocale: "en-CA",
        acceptLanguage: "en-CA,en;q=0.9",
      }),
      "fr-CA",
    );
  });

  it("falls back to cookie, then Accept-Language, then default", () => {
    assert.equal(
      resolveAuthCallbackLocale({ cookieLocale: "fr-CA" }),
      "fr-CA",
    );
    assert.equal(
      resolveAuthCallbackLocale({ acceptLanguage: "fr-CA,fr;q=0.9" }),
      "fr-CA",
    );
    assert.equal(resolveAuthCallbackLocale({}), "en-CA");
    assert.equal(
      resolveAuthCallbackLocale({ queryLocale: "de-DE", cookieLocale: "nope" }),
      "en-CA",
    );
  });
});

describe("buildLocalizedAuthTarget", () => {
  it("sanitizes hostile redirects and prefixes locale", () => {
    assert.equal(
      buildLocalizedAuthTarget("fr-CA", "//evil.example"),
      `/fr-CA${routes.profile()}`,
    );
    assert.equal(
      buildLocalizedAuthTarget(
        "en-CA",
        "/campgrounds/a/sites/b/book?checkIn=2026-07-01",
      ),
      "/en-CA/campgrounds/a/sites/b/book?checkIn=2026-07-01",
    );
  });
});

describe("parseEmailConfirmOtpType", () => {
  it("allows signup/email and rejects other OTP types", () => {
    assert.equal(parseEmailConfirmOtpType("signup"), "signup");
    assert.equal(parseEmailConfirmOtpType("email"), "email");
    assert.equal(parseEmailConfirmOtpType("EMAIL"), "email");
    assert.equal(parseEmailConfirmOtpType("recovery"), null);
    assert.equal(parseEmailConfirmOtpType("magiclink"), null);
    assert.equal(parseEmailConfirmOtpType("invite"), null);
    assert.equal(parseEmailConfirmOtpType("email_change"), null);
    assert.equal(parseEmailConfirmOtpType(null), null);
  });
});

describe("authCallbackFailureReason", () => {
  it("maps otp_expired and defaults to email-confirm-failed", () => {
    assert.equal(
      authCallbackFailureReason({ errorCode: "otp_expired" }),
      AUTH_REASON_EMAIL_LINK_EXPIRED,
    );
    assert.equal(
      authCallbackFailureReason({ errorCode: "access_denied" }),
      AUTH_REASON_EMAIL_CONFIRM_FAILED,
    );
    assert.equal(
      authCallbackFailureReason({}),
      AUTH_REASON_EMAIL_CONFIRM_FAILED,
    );
  });
});

describe("buildAuthCallbackFallbackHref", () => {
  it("keeps sanitized redirect + allow-listed reason", () => {
    const href = buildAuthCallbackFallbackHref({
      origin: "https://campy.example",
      locale: "fr-CA",
      redirectCandidate: "/en-CA/campgrounds/a/sites/b/book?checkIn=2026-07-01",
      reason: AUTH_REASON_EMAIL_CONFIRM_FAILED,
    });
    const url = new URL(href);
    assert.equal(url.origin, "https://campy.example");
    assert.equal(url.pathname, `/${"fr-CA"}${routes.auth()}`);
    assert.equal(
      url.searchParams.get("redirect"),
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01",
    );
    assert.equal(
      url.searchParams.get("reason"),
      AUTH_REASON_EMAIL_CONFIRM_FAILED,
    );
  });
});
