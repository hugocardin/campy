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
  AUTH_REASON_ACCOUNT_DELETED,
  AUTH_REASON_EMAIL_CONFIRM_FAILED,
  AUTH_REASON_EMAIL_LINK_EXPIRED,
  AUTH_REASON_OAUTH_FAILED,
} from "./auth-reason";
import { routes } from "./routes";

describe("resolveAuthCallbackLocale", () => {
  it("prefers query locale over cookie and Accept-Language", () => {
    assert.equal(
      resolveAuthCallbackLocale({
        queryLocale: "fr",
        cookieLocale: "en",
        acceptLanguage: "en-GB,en;q=0.9",
      }),
      "fr",
    );
  });

  it("falls back to cookie, then Accept-Language, then default", () => {
    assert.equal(
      resolveAuthCallbackLocale({ cookieLocale: "fr" }),
      "fr",
    );
    assert.equal(
      resolveAuthCallbackLocale({ acceptLanguage: "fr-CA,fr;q=0.9" }),
      "fr",
    );
    assert.equal(resolveAuthCallbackLocale({}), "en");
    assert.equal(
      resolveAuthCallbackLocale({ queryLocale: "de-DE", cookieLocale: "nope" }),
      "en",
    );
  });
});

describe("buildLocalizedAuthTarget", () => {
  it("sanitizes hostile redirects and applies as-needed prefixes", () => {
    assert.equal(
      buildLocalizedAuthTarget("fr", "//evil.example"),
      `/fr${routes.profile()}`,
    );
    assert.equal(
      buildLocalizedAuthTarget(
        "en",
        "/campgrounds/a/sites/b/book?checkIn=2026-07-01",
      ),
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01",
    );
    assert.equal(
      buildLocalizedAuthTarget("fr", "/profile/bookings"),
      `/fr${routes.profileBookings()}`,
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

  it("maps banned users and OAuth callback failures", () => {
    assert.equal(
      authCallbackFailureReason({ errorCode: "user_banned" }),
      AUTH_REASON_ACCOUNT_DELETED,
    );
    assert.equal(
      authCallbackFailureReason({ error: "access_denied", flow: "oauth" }),
      AUTH_REASON_OAUTH_FAILED,
    );
    assert.equal(
      authCallbackFailureReason({ flow: "oauth" }),
      AUTH_REASON_OAUTH_FAILED,
    );
  });
});

describe("buildAuthCallbackFallbackHref", () => {
  it("keeps sanitized redirect + allow-listed reason", () => {
    const href = buildAuthCallbackFallbackHref({
      origin: "https://campy.example",
      locale: "fr",
      redirectCandidate: "/campgrounds/a/sites/b/book?checkIn=2026-07-01",
      reason: AUTH_REASON_EMAIL_CONFIRM_FAILED,
    });
    const url = new URL(href);
    assert.equal(url.origin, "https://campy.example");
    assert.equal(url.pathname, `/fr${routes.auth()}`);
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
