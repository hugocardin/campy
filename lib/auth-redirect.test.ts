import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  authRedirectTarget,
  buildSignInHref,
  buildSignUpEmailRedirectTo,
} from "./auth-redirect";
import { routes } from "./routes";
import { toSafeInternalHref } from "./safe-internal-href";

describe("authRedirectTarget", () => {
  it("appends search so filters/dates survive auth", () => {
    assert.equal(
      authRedirectTarget("/en-CA/campgrounds/a/sites/b/book", ""),
      "/en-CA/campgrounds/a/sites/b/book",
    );
    assert.equal(
      authRedirectTarget(
        "/en-CA/campgrounds/a/sites/b/book",
        "?checkIn=2026-07-01&lastNight=2026-07-03",
      ),
      "/en-CA/campgrounds/a/sites/b/book?checkIn=2026-07-01&lastNight=2026-07-03",
    );
    assert.equal(
      authRedirectTarget("/en-CA/profile", "tab=bookings"),
      "/en-CA/profile?tab=bookings",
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
    // Middleware sees a locale-prefixed pathname + search.
    const target = authRedirectTarget(`/en-CA${path}`, search);

    const login = new URL("https://campy.example/en-CA/auth");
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
      "/en-CA//evil.com?x=1",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example/?checkIn=2026-07-01",
    ]) {
      const login = new URL("https://campy.example/en-CA/auth");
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
      safeRedirect: toSafeInternalHref(`/en-CA${book}`),
      locale: "fr-CA",
      siteUrlCandidates: ["https://campy.example/"],
    });
    assert.ok(emailRedirect);
    const parsed = new URL(emailRedirect!);
    assert.equal(parsed.origin, "https://campy.example");
    assert.equal(parsed.pathname, routes.authCallback());
    assert.equal(parsed.searchParams.get("redirect"), book);
    assert.equal(parsed.searchParams.get("locale"), "fr-CA");
  });

  it("falls back to profile for hostile redirect values", () => {
    const emailRedirect = buildSignUpEmailRedirectTo({
      safeRedirect: toSafeInternalHref("//evil.example"),
      locale: "en-CA",
      siteUrlCandidates: ["https://campy.example"],
    });
    assert.ok(emailRedirect);
    const parsed = new URL(emailRedirect!);
    assert.equal(parsed.pathname, routes.authCallback());
    assert.equal(parsed.searchParams.get("redirect"), routes.profile());
  });

  it("never throws on bad candidates (falls back to SITE_URL or null)", () => {
    assert.doesNotThrow(() => {
      buildSignUpEmailRedirectTo({
        safeRedirect: "/profile",
        locale: "en-CA",
        siteUrlCandidates: ["ftp://nope", "notaurl", "", null],
      });
    });
  });
});

