import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authRedirectTarget,
  buildAuthCallbackRedirectTo,
  buildSignInHref,
  buildSignUpEmailRedirectTo,
} from "./auth-redirect";
import { routes } from "./routes";
import { toSafeInternalHref } from "./safe-internal-href";

describe("authRedirectTarget", () => {
  it("appends search so filters/dates survive auth", () => {
    assert.equal(
      authRedirectTarget("/campgrounds/a/sites/b/book", ""),
      "/campgrounds/a/sites/b/book",
    );
    assert.equal(
      authRedirectTarget(
        "/campgrounds/a/sites/b/book",
        "?checkIn=2026-07-01&lastNight=2026-07-03",
      ),
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03",
    );
    assert.equal(
      authRedirectTarget("/profile", "tab=bookings"),
      "/profile?tab=bookings",
    );
  });
});

describe("buildSignInHref", () => {
  it("wraps the current path + search in ?redirect=", () => {
    assert.equal(
      buildSignInHref("/", "?q=banff&province=BC"),
      routes.auth({ redirect: "/?q=banff&province=BC" }),
    );
  });

  it("keeps pending auth search when already on /auth", () => {
    const pending =
      "/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03";
    assert.equal(
      buildSignInHref("/auth", `?redirect=${encodeURIComponent(pending)}`),
      `/auth?redirect=${encodeURIComponent(pending)}`,
    );
  });
});

describe("auth redirect round-trip", () => {
  it("preserves book stay nights through encode → get → sanitize", () => {
    const book = routes.campgroundSiteBook(
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      { checkIn: "2026-07-01", lastNight: "2026-07-03" },
    );
    const queryIndex = book.indexOf("?");
    const path = book.slice(0, queryIndex);
    const search = book.slice(queryIndex);
    // Middleware sees the public pathname + search (unprefixed for English).
    const target = authRedirectTarget(path, search);

    const login = new URL("https://campy.example/auth");
    login.searchParams.set("redirect", target);
    const authHref = routes.auth({ redirect: target });
    assert.equal(authHref, `/auth?redirect=${encodeURIComponent(target)}`);

    const fromMiddleware = login.searchParams.get("redirect");
    const fromRoutes = new URL(
      `https://campy.example${authHref}`,
    ).searchParams.get("redirect");
    assert.equal(fromMiddleware, target);
    assert.equal(fromRoutes, target);

    const safe = toSafeInternalHref(fromMiddleware);
    assert.equal(safe, book);
    assert.match(safe, /checkIn=2026-07-01/);
    assert.match(safe, /lastNight=2026-07-03/);
  });

  it("rejects hostile redirect values through the same chain", () => {
    for (const hostile of [
      "/en//evil.com?x=1",
      "/fr//evil.com?x=1",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/?checkIn=2026-07-01",
    ]) {
      const login = new URL("https://campy.example/fr/auth");
      login.searchParams.set("redirect", hostile);
      assert.equal(
        toSafeInternalHref(login.searchParams.get("redirect")),
        routes.profile(),
      );
    }
  });
});

describe("buildSignUpEmailRedirectTo", () => {
  it("points at /auth/callback with sanitized redirect + locale (D6.1)", () => {
    const book = routes.campgroundSiteBook(
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      { checkIn: "2026-07-01", lastNight: "2026-07-03" },
    );
    const emailRedirect = buildSignUpEmailRedirectTo({
      safeRedirect: toSafeInternalHref(`/fr${book}`),
      locale: "fr",
      siteUrlCandidates: ["https://campy.example/"],
    });
    assert.ok(emailRedirect);
    const parsed = new URL(emailRedirect!);
    assert.equal(parsed.origin, "https://campy.example");
    assert.equal(parsed.pathname, routes.authCallback());
    assert.equal(parsed.searchParams.get("redirect"), book);
    assert.equal(parsed.searchParams.get("locale"), "fr");
  });

  it("falls back to profile for hostile redirect values", () => {
    const emailRedirect = buildSignUpEmailRedirectTo({
      safeRedirect: toSafeInternalHref("//evil.example"),
      locale: "en",
      siteUrlCandidates: ["https://campy.example"],
    });
    assert.ok(emailRedirect);
    const parsed = new URL(emailRedirect!);
    assert.equal(parsed.pathname, routes.authCallback());
    assert.equal(parsed.searchParams.get("redirect"), routes.profile());
  });

  it("keeps /profile/bookings as the post-auth redirect", () => {
    const emailRedirect = buildSignUpEmailRedirectTo({
      safeRedirect: toSafeInternalHref(routes.profileBookings()),
      locale: "en",
      siteUrlCandidates: ["https://campy.example"],
    });
    assert.ok(emailRedirect);
    const parsed = new URL(emailRedirect!);
    assert.equal(parsed.searchParams.get("redirect"), routes.profileBookings());
  });
});

describe("buildAuthCallbackRedirectTo", () => {
  it("adds flow=oauth for Google/Facebook return URLs", () => {
    const oauthRedirect = buildAuthCallbackRedirectTo({
      safeRedirect: toSafeInternalHref("/fr/profile/bookings"),
      locale: "fr",
      flow: "oauth",
      siteUrlCandidates: ["https://campy.example"],
    });
    assert.ok(oauthRedirect);
    const parsed = new URL(oauthRedirect!);
    assert.equal(parsed.pathname, routes.authCallback());
    assert.equal(parsed.searchParams.get("redirect"), routes.profileBookings());
    assert.equal(parsed.searchParams.get("locale"), "fr");
    assert.equal(parsed.searchParams.get("flow"), "oauth");
  });

  it("adds flow=recovery for password-reset return URLs", () => {
    const recoveryRedirect = buildAuthCallbackRedirectTo({
      safeRedirect: toSafeInternalHref("/profile/bookings"),
      locale: "en",
      flow: "recovery",
      siteUrlCandidates: ["https://campy.example"],
    });
    assert.ok(recoveryRedirect);
    const parsed = new URL(recoveryRedirect!);
    assert.equal(parsed.pathname, routes.authCallback());
    assert.equal(parsed.searchParams.get("redirect"), routes.profileBookings());
    assert.equal(parsed.searchParams.get("flow"), "recovery");
  });
});

describe("buildSignUpEmailRedirectTo unusable origin", () => {
  it("never throws on unusable candidates", () => {
    assert.doesNotThrow(() => {
      buildSignUpEmailRedirectTo({
        safeRedirect: "/profile",
        locale: "en",
        siteUrlCandidates: ["ftp://nope", "notaurl", "", null],
      });
    });
  });
});

