import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { handleI18nRouting } from "@/i18n/middleware";

/**
 * Drives the shared next-intl middleware from `i18n/middleware.ts` (same
 * instance as `proxy.ts`): Negotiator → @formatjs/intl-localematcher →
 * routing locales / cookie precedence / as-needed prefixes.
 */
function negotiate(
  headers: Record<string, string> = {},
  pathname = "/",
): { status: number; locationPath: string | null; locale: string } {
  const request = new NextRequest(`http://localhost${pathname}`, { headers });
  const response = handleI18nRouting(request);
  const location = response.headers.get("location");
  const locationPath = location
    ? new URL(location, "http://localhost").pathname
    : null;
  const localeHeader = response.headers.get("x-next-intl-locale");

  if (response.status === 307) {
    assert.ok(locationPath, `expected Location for ${pathname}`);
    const locale =
      locationPath === "/fr" || locationPath.startsWith("/fr/")
        ? "fr"
        : locationPath === "/es" || locationPath.startsWith("/es/")
          ? "es"
          : "en";
    return { status: 307, locationPath, locale };
  }

  assert.equal(
    response.status,
    200,
    `expected 200 or 307 for ${pathname} ${JSON.stringify(headers)}`,
  );
  const locale =
    localeHeader ||
    (pathname === "/fr" || pathname.startsWith("/fr/")
      ? "fr"
      : pathname === "/es" || pathname.startsWith("/es/")
        ? "es"
        : "en");
  return {
    status: 200,
    locationPath,
    locale,
  };
}

describe("Accept-Language → locale negotiation", () => {
  const acceptLanguageCases = [
    ["fr-CA,fr;q=0.9", "fr", "/fr"],
    ["fr-FR", "fr", "/fr"],
    ["es-MX", "es", "/es"],
    ["es", "es", "/es"],
    ["en-GB", "en", null],
    ["xx-YY", "en", null],
    ["en-US;q=0.5,fr;q=0.9", "fr", "/fr"],
  ] as const;

  for (const [header, expectedLocale, expectedPath] of acceptLanguageCases) {
    it(`${header} → ${expectedLocale}`, () => {
      const result = negotiate({ "accept-language": header });
      assert.equal(result.locale, expectedLocale);
      if (expectedPath) {
        assert.equal(result.status, 307);
        assert.equal(result.locationPath, expectedPath);
      } else {
        assert.equal(result.status, 200);
      }
    });
  }

  it("missing Accept-Language → en at /", () => {
    const result = negotiate({});
    assert.equal(result.locale, "en");
    assert.equal(result.status, 200);
  });

  it("empty Accept-Language → en at /", () => {
    const result = negotiate({ "accept-language": "" });
    assert.equal(result.locale, "en");
    assert.equal(result.status, 200);
  });

  it("NEXT_LOCALE cookie wins over Accept-Language", () => {
    const result = negotiate({
      "accept-language": "fr-CA",
      cookie: "NEXT_LOCALE=en",
    });
    assert.equal(result.locale, "en");
    assert.equal(result.status, 200);
  });

  it("signing in as en from an auto-negotiated locale stays on the unprefixed path", () => {
    const bounced = negotiate(
      { "accept-language": "es-MX", cookie: "NEXT_LOCALE=es" },
      "/profile",
    );
    assert.equal(bounced.status, 307);
    assert.equal(bounced.locationPath, "/es/profile");

    const applied = negotiate(
      { "accept-language": "es-MX", cookie: "NEXT_LOCALE=en" },
      "/profile",
    );
    assert.equal(applied.status, 200);
    assert.equal(applied.locale, "en");
    assert.equal(applied.locationPath, null);
  });

  it("NEXT_LOCALE=fr sends / to /fr", () => {
    const result = negotiate({ cookie: "NEXT_LOCALE=fr" });
    assert.equal(result.status, 307);
    assert.equal(result.locationPath, "/fr");
  });

  it("unprefixed French visit stays on /fr", () => {
    const result = negotiate({ "accept-language": "fr" }, "/fr");
    assert.equal(result.locale, "fr");
    assert.equal(result.status, 200);
  });

  it("NEXT_LOCALE=es sends / to /es", () => {
    const result = negotiate({ cookie: "NEXT_LOCALE=es" });
    assert.equal(result.status, 307);
    assert.equal(result.locationPath, "/es");
  });

  it("Spanish visit stays on /es", () => {
    const result = negotiate({ "accept-language": "es" }, "/es");
    assert.equal(result.locale, "es");
    assert.equal(result.status, 200);
  });
});

describe("first-visit MX locale fallback", () => {
  it(".mx host with no cookie or Accept-Language → /es", () => {
    const request = new NextRequest("http://campy.mx/", {
      headers: { host: "campy.mx" },
    });
    const response = handleI18nRouting(request);
    assert.equal(response.status, 307);
    const location = response.headers.get("location");
    assert.ok(location);
    assert.equal(new URL(location, "http://campy.mx").pathname, "/es");
  });

  it("MX geo with unmatched Accept-Language → /es", () => {
    const result = negotiate({
      host: "localhost",
      "accept-language": "de-DE",
      "x-vercel-ip-country": "MX",
    });
    assert.equal(result.status, 307);
    assert.equal(result.locationPath, "/es");
  });

  it("Accept-Language en wins over MX geo", () => {
    const result = negotiate({
      "accept-language": "en-GB",
      "x-vercel-ip-country": "MX",
    });
    assert.equal(result.locale, "en");
    assert.equal(result.status, 200);
  });
});
