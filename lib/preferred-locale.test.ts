import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routing } from "@/i18n/routing";
import {
  localeSwitchMayCommit,
  mexicoFallbackRedirectPath,
  NEXT_LOCALE_COOKIE_OPTIONS,
  preferredLocaleAfterSignIn,
  preferredLocaleRedirectEligible,
  preferredLocaleSeedValue,
  preferredLocaleSignInRedirectPath,
  resolveInitialLocale,
  resolveRecipientCommunicationLocale,
} from "./preferred-locale";

describe("resolveInitialLocale", () => {
  it("prefers the NEXT_LOCALE cookie over Accept-Language and geo", () => {
    assert.equal(
      resolveInitialLocale({
        cookieLocale: "fr",
        acceptLanguage: "es-MX",
        host: "campy.mx",
        geoCountry: "MX",
      }),
      "fr",
    );
  });

  it("uses Accept-Language against en/fr/es before geo", () => {
    assert.equal(
      resolveInitialLocale({
        acceptLanguage: "en-GB,en;q=0.9",
        host: "campy.mx",
        geoCountry: "MX",
      }),
      "en",
    );
    assert.equal(
      resolveInitialLocale({ acceptLanguage: "fr-CA,fr;q=0.9" }),
      "fr",
    );
    assert.equal(resolveInitialLocale({ acceptLanguage: "es-MX" }), "es");
  });

  it("falls back to es for .mx or MX when cookie and Accept-Language miss", () => {
    assert.equal(
      resolveInitialLocale({ host: "www.campy.mx", acceptLanguage: "de-DE" }),
      "es",
    );
    assert.equal(
      resolveInitialLocale({ host: "localhost:3000", geoCountry: "MX" }),
      "es",
    );
  });

  it("defaults to en", () => {
    assert.equal(resolveInitialLocale({}), "en");
    assert.equal(
      resolveInitialLocale({ host: "campy.ca", geoCountry: "CA" }),
      "en",
    );
  });
});

describe("mexicoFallbackRedirectPath", () => {
  it("sends an unprefixed first visit on .mx to /es", () => {
    assert.equal(
      mexicoFallbackRedirectPath({
        pathname: "/",
        host: "campy.mx",
      }),
      "/es",
    );
  });

  it("does not override a cookie, Accept-Language match, or locale prefix", () => {
    assert.equal(
      mexicoFallbackRedirectPath({
        pathname: "/",
        cookieLocale: "en",
        host: "campy.mx",
      }),
      null,
    );
    assert.equal(
      mexicoFallbackRedirectPath({
        pathname: "/",
        acceptLanguage: "fr",
        host: "campy.mx",
      }),
      null,
    );
    assert.equal(
      mexicoFallbackRedirectPath({
        pathname: "/fr",
        host: "campy.mx",
      }),
      null,
    );
  });
});

describe("preferredLocaleSeedValue", () => {
  it("seeds from the active locale only when unset", () => {
    assert.equal(preferredLocaleSeedValue(null, "fr"), "fr");
    assert.equal(preferredLocaleSeedValue(undefined, "es"), "es");
    assert.equal(preferredLocaleSeedValue("en", "fr"), null);
    assert.equal(preferredLocaleSeedValue(null, "de"), null);
  });
});

describe("preferredLocaleSignInRedirectPath", () => {
  it("applies saved locale on a default-locale entry", () => {
    assert.equal(
      preferredLocaleSignInRedirectPath({
        pathname: "/profile",
        preferredLocale: "fr",
      }),
      "/fr/profile",
    );
    assert.equal(
      preferredLocaleSignInRedirectPath({
        pathname: "/",
        preferredLocale: "es",
      }),
      "/es",
    );
  });

  it("does not loop once the URL already names a locale", () => {
    assert.equal(
      preferredLocaleSignInRedirectPath({
        pathname: "/fr/profile",
        preferredLocale: "fr",
      }),
      null,
    );
    assert.equal(
      preferredLocaleSignInRedirectPath({
        pathname: "/es",
        preferredLocale: "fr",
      }),
      null,
    );
  });

  it("does not override an explicit manual switch in the current session", () => {
    assert.equal(
      preferredLocaleSignInRedirectPath({
        pathname: "/",
        preferredLocale: "fr",
        manualSwitch: true,
      }),
      null,
    );
  });

  it("leaves default-locale English in place", () => {
    assert.equal(
      preferredLocaleSignInRedirectPath({
        pathname: "/profile",
        preferredLocale: "en",
      }),
      null,
    );
  });
});

describe("preferredLocaleAfterSignIn", () => {
  it("applies a saved locale that differs from an auto-negotiated locale", () => {
    assert.equal(
      preferredLocaleAfterSignIn({
        currentLocale: "es",
        preferredLocale: "fr",
      }),
      "fr",
    );
  });

  it("applies saved English when signing in from an auto-negotiated locale", () => {
    assert.equal(
      preferredLocaleAfterSignIn({
        currentLocale: "es",
        preferredLocale: "en",
      }),
      "en",
    );
    assert.equal(
      preferredLocaleAfterSignIn({
        currentLocale: "fr",
        preferredLocale: "en",
      }),
      "en",
    );
  });

  it("keeps the current locale after a manual switch", () => {
    assert.equal(
      preferredLocaleAfterSignIn({
        currentLocale: "es",
        preferredLocale: "fr",
        manualSwitch: true,
      }),
      "es",
    );
  });

  it("keeps the current locale when no preference is saved", () => {
    assert.equal(
      preferredLocaleAfterSignIn({ currentLocale: "fr" }),
      "fr",
    );
  });
});

describe("preferredLocaleRedirectEligible", () => {
  it("allows a signed-in GET on an unprefixed path", () => {
    assert.equal(
      preferredLocaleRedirectEligible({
        method: "GET",
        hasNextAction: false,
        pathname: "/profile",
        manualSwitch: false,
        staticAsset: false,
      }),
      true,
    );
  });

  it("skips non-GET, server actions, prefixes, manual switches, and assets", () => {
    const base = {
      method: "GET",
      hasNextAction: false,
      pathname: "/profile",
      manualSwitch: false,
      staticAsset: false,
    };
    assert.equal(
      preferredLocaleRedirectEligible({ ...base, method: "POST" }),
      false,
    );
    assert.equal(
      preferredLocaleRedirectEligible({ ...base, hasNextAction: true }),
      false,
    );
    assert.equal(
      preferredLocaleRedirectEligible({ ...base, pathname: "/fr/profile" }),
      false,
    );
    assert.equal(
      preferredLocaleRedirectEligible({ ...base, manualSwitch: true }),
      false,
    );
    assert.equal(
      preferredLocaleRedirectEligible({
        ...base,
        pathname: "/logo.png",
        staticAsset: true,
      }),
      false,
    );
  });
});

describe("NEXT_LOCALE_COOKIE_OPTIONS", () => {
  it("persists the locale cookie for a year", () => {
    assert.equal(NEXT_LOCALE_COOKIE_OPTIONS.maxAge, 60 * 60 * 24 * 365);
    assert.equal(NEXT_LOCALE_COOKIE_OPTIONS.path, "/");
    assert.equal(
      typeof routing.localeCookie === "object"
        ? routing.localeCookie.maxAge
        : undefined,
      60 * 60 * 24 * 365,
    );
  });
});

describe("resolveRecipientCommunicationLocale", () => {
  it("prefers profile locale, then confirmation locale, then en", () => {
    assert.equal(
      resolveRecipientCommunicationLocale({
        preferredLocale: "fr",
        confirmationLocale: "es",
      }),
      "fr",
    );
    assert.equal(
      resolveRecipientCommunicationLocale({
        confirmationLocale: "es",
      }),
      "es",
    );
    assert.equal(resolveRecipientCommunicationLocale({}), "en");
  });
});

describe("localeSwitchMayCommit", () => {
  it("blocks cookie and navigation changes when a signed-in save fails", () => {
    assert.equal(
      localeSwitchMayCommit({
        signedIn: true,
        saveFailed: true,
        missingColumn: false,
      }),
      false,
    );
    assert.equal(
      localeSwitchMayCommit({
        signedIn: true,
        saveFailed: false,
        missingColumn: false,
      }),
      true,
    );
    assert.equal(
      localeSwitchMayCommit({
        signedIn: false,
        saveFailed: false,
        missingColumn: false,
      }),
      true,
    );
  });
});
