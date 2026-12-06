import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { handleI18nRouting } from "@/i18n/middleware";
import { routing } from "@/i18n/routing";

/**
 * Drives the shared next-intl middleware from `i18n/middleware.ts` (same
 * instance as `proxy.ts`): Negotiator → @formatjs/intl-localematcher →
 * routing locales / cookie precedence.
 */
function localeFromRequestHeaders(
  headers: Record<string, string> = {},
): string {
  const request = new NextRequest("http://localhost/", { headers });
  const response = handleI18nRouting(request);
  const location = response.headers.get("location");
  assert.ok(
    location,
    `expected a locale redirect for headers: ${JSON.stringify(headers)}`,
  );
  assert.equal(
    response.status,
    307,
    `expected 307 for headers: ${JSON.stringify(headers)}`,
  );

  const prefix = new URL(location).pathname.replace(/^\//, "").split("/")[0]!;
  assert.ok(
    (routing.locales as readonly string[]).includes(prefix),
    `redirect Location ${JSON.stringify(location)} is not a configured locale prefix`,
  );
  return prefix;
}

describe("Accept-Language → locale negotiation", () => {
  const acceptLanguageCases = [
    // Hand-checked on #133
    ["fr-CA,fr;q=0.9", "fr-CA"],
    ["fr-FR", "fr-CA"],
    ["en-GB", "en-CA"],
    ["xx-YY", "en-CA"],
    // Negotiator q-value ordering (higher q wins over first-listed)
    ["en-US;q=0.5,fr;q=0.9", "fr-CA"],
  ] as const;

  for (const [header, expected] of acceptLanguageCases) {
    it(`${header} → ${expected}`, () => {
      assert.equal(
        localeFromRequestHeaders({ "accept-language": header }),
        expected,
      );
    });
  }

  it("missing Accept-Language → en-CA", () => {
    assert.equal(localeFromRequestHeaders({}), "en-CA");
  });

  it("empty Accept-Language → en-CA", () => {
    assert.equal(localeFromRequestHeaders({ "accept-language": "" }), "en-CA");
  });

  it("NEXT_LOCALE cookie wins over Accept-Language", () => {
    assert.equal(
      localeFromRequestHeaders({
        "accept-language": "fr-CA",
        cookie: "NEXT_LOCALE=en-CA",
      }),
      "en-CA",
    );
  });
});
